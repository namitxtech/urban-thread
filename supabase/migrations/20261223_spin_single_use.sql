-- ── Server-side single-use spin codes (20261223_spin_single_use.sql) ─────
-- Replaces the shared SPIN5/SPIN10/SPIN15/FREEDEL codes (visible in the
-- storefront JS, reusable by anyone) with:
--   * one spin per account, enforced by the spin_results primary key;
--   * a unique single-use code per winner, generated server-side;
--   * atomic redemption inside create_order (row lock + same transaction);
--   * code restoration when the order is cancelled / payment fails.
-- The shared codes are disabled at the end of the table setup below.

create table if not exists public.spin_results (
  user_id       uuid primary key,
  label         text not null,
  segment_index integer not null check (segment_index between 0 and 4),
  code          text unique,
  percent       integer not null default 0 check (percent between 0 and 90),
  free_shipping boolean not null default false,
  redeemed_at   timestamptz,
  order_id      uuid references public.orders(id) on delete set null,
  created_at    timestamptz not null default now()
);
alter table public.spin_results enable row level security;
-- No public policies: only the service role (spin/order RPCs) touches this.

-- Kill the shared codes so knowing them no longer gives a discount.
update public.promo_codes set is_active = false
where upper(code) in ('SPIN5', 'SPIN10', 'SPIN15', 'FREEDEL');

-- spin_wheel: first call spins (weighted, same odds as the old wheel) and
-- stores the result; later calls return the stored result unchanged, so
-- one account can never spin twice. Service-role only; the API endpoint
-- verifies the caller's Supabase token before passing their user id.
create or replace function public.spin_wheel(p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_existing public.spin_results%rowtype;
  v_roll     double precision := random() * 100;
  v_label    text;
  v_segment  integer;
  v_percent  integer := 0;
  v_free     boolean := false;
  v_code     text := null;
  v_row      public.spin_results%rowtype;
begin
  if p_user_id is null then
    raise exception 'login_required';
  end if;
  select * into v_existing from public.spin_results where user_id = p_user_id;
  if found then
    return jsonb_build_object(
      'label', v_existing.label, 'segment_index', v_existing.segment_index,
      'code', v_existing.code, 'percent', v_existing.percent,
      'free_shipping', v_existing.free_shipping,
      'redeemed', v_existing.redeemed_at is not null,
      'already_spun', true);
  end if;

  -- Weights: Free Delivery 10, 10% 20, Better Luck 35, 15% 10, 5% 25.
  if v_roll < 10 then
    v_label := 'Free Delivery'; v_segment := 0; v_free := true;
  elsif v_roll < 30 then
    v_label := '10% OFF'; v_segment := 1; v_percent := 10;
  elsif v_roll < 65 then
    v_label := 'Better Luck Next Time'; v_segment := 2;
  elsif v_roll < 75 then
    v_label := '15% OFF'; v_segment := 3; v_percent := 15;
  else
    v_label := '5% OFF'; v_segment := 4; v_percent := 5;
  end if;

  if v_segment <> 2 then
    v_code := 'UT' || upper(substr(md5(gen_random_uuid()::text), 1, 10));
  end if;

  insert into public.spin_results
    (user_id, label, segment_index, code, percent, free_shipping)
  values (p_user_id, v_label, v_segment, v_code, v_percent, v_free)
  on conflict (user_id) do nothing
  returning * into v_row;
  if v_row.user_id is null then
    -- Lost a concurrent-spin race: return the winner's stored result.
    select * into v_row from public.spin_results where user_id = p_user_id;
    return jsonb_build_object(
      'label', v_row.label, 'segment_index', v_row.segment_index,
      'code', v_row.code, 'percent', v_row.percent,
      'free_shipping', v_row.free_shipping,
      'redeemed', v_row.redeemed_at is not null,
      'already_spun', true);
  end if;
  return jsonb_build_object(
    'label', v_row.label, 'segment_index', v_row.segment_index,
    'code', v_row.code, 'percent', v_row.percent,
    'free_shipping', v_row.free_shipping,
    'redeemed', false, 'already_spun', false);
end;
$$;

-- validate_promo: lets checkout preview a single-use code's value without
-- redeeming it. Codes are 12 chars with 10 hex digits, so guessing one is
-- not practical. Service-role only.
create or replace function public.validate_promo(p_code text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_spin public.spin_results%rowtype;
  v_percent integer;
  v_free boolean;
begin
  if coalesce(trim(p_code), '') = '' then
    return jsonb_build_object('valid', false);
  end if;
  select * into v_spin from public.spin_results
  where upper(code) = upper(trim(p_code));
  if found then
    return jsonb_build_object(
      'valid', v_spin.redeemed_at is null,
      'redeemed', v_spin.redeemed_at is not null,
      'percent', v_spin.percent, 'free_shipping', v_spin.free_shipping);
  end if;
  select percent, free_shipping into v_percent, v_free
  from public.promo_codes
  where upper(code) = upper(trim(p_code)) and is_active;
  if found then
    return jsonb_build_object('valid', true, 'redeemed', false,
      'percent', coalesce(v_percent, 0),
      'free_shipping', coalesce(v_free, false));
  end if;
  return jsonb_build_object('valid', false, 'redeemed', false);
end;
$$;

-- create_order: same as the storefront-offers version, plus single-use
-- spin-code redemption and optional account linking.
create or replace function public.create_order(
  p_customer       jsonb,
  p_items          jsonb,   -- [{"variant_id": uuid, "quantity": int}, ...]
  p_payment_method text,
  p_promo_code     text default '',
  p_customer_user_id uuid default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_settings   public.store_settings%rowtype;
  v_item       jsonb;
  v_variant    public.product_variants%rowtype;
  v_product    public.products%rowtype;
  v_qty        integer;
  v_subtotal   integer := 0;
  v_discount   integer := 0;
  v_shipping   integer := 0;
  v_total      integer;
  v_order      public.orders%rowtype;
  v_lines      jsonb := '[]'::jsonb;
  v_promo_percent integer;
  v_free_shipping boolean := false;
  v_tier_discount integer := 0;
  v_spin          public.spin_results%rowtype;
  v_spin_found    boolean := false;
  v_promo_applied boolean := false;
begin
  if p_payment_method not in ('cod', 'razorpay') then
    raise exception 'invalid_payment_method';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 30 then
    raise exception 'invalid_items';
  end if;
  if coalesce(p_customer->>'name', '') = ''
     or coalesce(p_customer->>'phone', '') = ''
     or coalesce(p_customer->>'address_line', '') = ''
     or coalesce(p_customer->>'city', '') = ''
     or coalesce(p_customer->>'pincode', '') = '' then
    raise exception 'missing_customer_fields';
  end if;

  select * into v_settings from public.store_settings where id = 1;

  -- Lock every requested variant row first, in a stable order.
  perform 1
  from public.product_variants v
  where v.id in (select (e->>'variant_id')::uuid
                 from jsonb_array_elements(p_items) e)
  order by v.id
  for update;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_qty := coalesce((v_item->>'quantity')::integer, 0);
    if v_qty < 1 or v_qty > 20 then
      raise exception 'invalid_quantity';
    end if;

    select * into v_variant from public.product_variants
    where id = (v_item->>'variant_id')::uuid;
    if not found then
      raise exception 'variant_not_found';
    end if;

    select * into v_product from public.products
    where id = v_variant.product_id and is_active;
    if not found then
      raise exception 'product_unavailable';
    end if;

    if v_variant.stock < v_qty then
      raise exception 'insufficient_stock:%', v_product.name;
    end if;

    update public.product_variants
    set stock = stock - v_qty
    where id = v_variant.id;

    v_subtotal := v_subtotal + v_product.price_paise * v_qty;
    v_lines := v_lines || jsonb_build_object(
      'product_id', v_product.id,
      'variant_id', v_variant.id,
      'product_name', v_product.name,
      'size', v_variant.size,
      'unit_price_paise', v_product.price_paise,
      'quantity', v_qty
    );
  end loop;

  -- Promo precedence: single-use spin code (locked row, redeemed below in
  -- this same transaction), then any still-active campaign code, then the
  -- single store_settings promo code. The shared spin codes
  -- (SPIN5/SPIN10/SPIN15/FREEDEL) are disabled by this migration, so they
  -- no longer match here.
  if coalesce(trim(p_promo_code), '') <> '' then
    select * into v_spin
    from public.spin_results
    where upper(code) = upper(trim(p_promo_code))
    for update;
    if found then
      v_spin_found := true;
      if v_spin.redeemed_at is not null then
        raise exception 'promo_already_used';
      end if;
      v_promo_percent := v_spin.percent;
      v_free_shipping := v_spin.free_shipping;
      v_discount := floor(v_subtotal * coalesce(v_promo_percent, 0) / 100.0)::integer;
      v_promo_applied := true;
    end if;
  end if;
  if not v_spin_found then
    select percent, free_shipping into v_promo_percent, v_free_shipping
    from public.promo_codes
    where upper(code) = upper(coalesce(p_promo_code, '')) and is_active;
    if found then
      v_discount := floor(v_subtotal * coalesce(v_promo_percent, 0) / 100.0)::integer;
      v_promo_applied := true;
    elsif upper(coalesce(p_promo_code, '')) = upper(v_settings.promo_code)
       and v_settings.promo_code <> '' then
      v_discount := floor(v_subtotal * v_settings.promo_percent / 100.0)::integer;
      v_promo_applied := v_discount > 0;
    end if;
  end if;

  -- Tier offers, auto-applied on subtotal (mirrors TIER_OFFERS in site/app.js):
  -- flat Rs150 off above Rs2599, Rs300 above Rs3599, Rs550 above Rs4599.
  v_tier_discount := case
    when v_subtotal >= 459900 then 55000
    when v_subtotal >= 359900 then 30000
    when v_subtotal >= 259900 then 15000
    else 0 end;
  v_discount := least(v_discount + v_tier_discount, v_subtotal);

  if not coalesce(v_free_shipping, false)
     and (v_subtotal - v_discount) < v_settings.free_shipping_threshold_paise then
    v_shipping := v_settings.shipping_fee_paise;
  end if;

  v_total := v_subtotal - v_discount + v_shipping;

  insert into public.orders (
    customer_name, customer_phone, customer_email, address_line, city,
    state, pincode, payment_method, payment_status, status,
    subtotal_paise, discount_paise, shipping_paise, total_paise, promo_code
  ) values (
    p_customer->>'name', p_customer->>'phone',
    coalesce(p_customer->>'email', ''), p_customer->>'address_line',
    p_customer->>'city', coalesce(p_customer->>'state', ''),
    p_customer->>'pincode', p_payment_method,
    case when p_payment_method = 'cod' then 'cod_pending' else 'pending' end,
    case when p_payment_method = 'cod' then 'confirmed' else 'pending' end,
    v_subtotal, v_discount, v_shipping, v_total,
    case when v_promo_applied then upper(trim(p_promo_code)) else '' end
  )
  returning * into v_order;

  -- Redeem the spin code atomically with the order (row already locked).
  if v_spin_found then
    update public.spin_results
    set redeemed_at = now(), order_id = v_order.id
    where user_id = v_spin.user_id;
  end if;
  if p_customer_user_id is not null
     and exists (select 1 from auth.users where id = p_customer_user_id) then
    update public.orders set customer_user_id = p_customer_user_id
    where id = v_order.id;
  end if;

  insert into public.order_items
    (order_id, product_id, variant_id, product_name, size,
     unit_price_paise, quantity)
  select v_order.id, (l->>'product_id')::uuid, (l->>'variant_id')::uuid,
         l->>'product_name', l->>'size',
         (l->>'unit_price_paise')::integer, (l->>'quantity')::integer
  from jsonb_array_elements(v_lines) l;

  return jsonb_build_object(
    'id', v_order.id,
    'order_number', v_order.order_number,
    'total_paise', v_order.total_paise,
    'subtotal_paise', v_order.subtotal_paise,
    'discount_paise', v_order.discount_paise,
    'shipping_paise', v_order.shipping_paise,
    'payment_method', v_order.payment_method,
    'payment_status', v_order.payment_status,
    'status', v_order.status,
    'promo_applied', v_promo_applied
  );
end;
$$;

-- cancel_order: same as before, plus restoring a redeemed spin code so a
-- cancelled / payment-failed order does not burn the customer's prize.
create or replace function public.cancel_order(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order_not_found';
  end if;
  if v_order.payment_status = 'paid' then
    raise exception 'cannot_cancel_paid_order';
  end if;
  if not v_order.stock_released then
    update public.product_variants v
    set stock = v.stock + oi.quantity
    from public.order_items oi
    where oi.order_id = v_order.id and oi.variant_id = v.id;
  end if;
  update public.spin_results
  set redeemed_at = null, order_id = null
  where order_id = v_order.id;
  update public.orders
  set status = 'cancelled', stock_released = true,
      payment_status = case when payment_status = 'pending'
                            then 'failed' else payment_status end
  where id = v_order.id
  returning * into v_order;
  return jsonb_build_object('id', v_order.id,
                            'order_number', v_order.order_number,
                            'status', v_order.status);
end;
$$;

-- Lock the new/changed RPCs down to the service role only. The old
-- 4-argument create_order is dropped so PostgREST cannot pick it.
drop function if exists public.create_order(jsonb, jsonb, text, text);
revoke all on function public.create_order(jsonb, jsonb, text, text, uuid)
  from public, anon, authenticated;
revoke all on function public.spin_wheel(uuid)
  from public, anon, authenticated;
revoke all on function public.validate_promo(text)
  from public, anon, authenticated;
revoke all on function public.cancel_order(uuid)
  from public, anon, authenticated;
grant execute on function public.create_order(jsonb, jsonb, text, text, uuid)
  to service_role;
grant execute on function public.spin_wheel(uuid) to service_role;
grant execute on function public.validate_promo(text) to service_role;
grant execute on function public.cancel_order(uuid) to service_role;
