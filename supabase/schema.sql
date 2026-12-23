-- ═══════════════════════════════════════════════════════════════════════════
-- VOID DISTRICT — Supabase schema
-- Run this whole file once in Supabase Dashboard → SQL Editor → New query.
-- It is idempotent where practical: safe to re-run after edits.
--
-- AFTER running it, create your admin login (see README §3), then run ONE
-- extra statement with your email to allowlist yourself as admin:
--   insert into public.admin_users (user_id, email)
--   select id, email from auth.users where email = 'you@example.com'
--   on conflict (user_id) do nothing;
-- ═══════════════════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;

-- ── Tables ──────────────────────────────────────────────────────────────────

create table if not exists public.products (
  id                uuid primary key default gen_random_uuid(),
  slug              text not null unique,
  name              text not null check (char_length(name) between 1 and 160),
  description       text not null default '',
  category          text not null default 'Drop 01',
  price_paise       integer not null check (price_paise > 0),
  compare_at_paise  integer check (compare_at_paise is null or compare_at_paise >= price_paise),
  image_url         text not null default '',
  images            text[] not null default '{}',
  colorways         text[] not null default '{}',
  badge             text not null default '',
  is_active         boolean not null default true,
  sort_order        integer not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.product_variants (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references public.products(id) on delete cascade,
  size        text not null check (char_length(size) between 1 and 24),
  sku         text unique,
  stock       integer not null default 0 check (stock >= 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (product_id, size)
);

create sequence if not exists public.order_number_seq start with 1001;

create table if not exists public.orders (
  id                  uuid primary key default gen_random_uuid(),
  order_number        text not null unique
                        default ('VD-' || nextval('public.order_number_seq')::text),
  customer_name       text not null check (char_length(customer_name) between 1 and 120),
  customer_phone      text not null check (char_length(customer_phone) between 7 and 20),
  customer_email      text not null default '',
  address_line        text not null check (char_length(address_line) between 1 and 300),
  city                text not null check (char_length(city) between 1 and 80),
  state               text not null default '',
  pincode             text not null check (char_length(pincode) between 3 and 12),
  payment_method      text not null check (payment_method in ('cod', 'razorpay')),
  payment_status      text not null default 'pending'
                        check (payment_status in ('pending', 'paid', 'failed', 'cod_pending', 'refunded')),
  status              text not null default 'pending'
                        check (status in ('pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled')),
  subtotal_paise      integer not null check (subtotal_paise >= 0),
  discount_paise      integer not null default 0 check (discount_paise >= 0),
  shipping_paise      integer not null default 0 check (shipping_paise >= 0),
  total_paise         integer not null check (total_paise >= 0),
  promo_code          text not null default '',
  razorpay_order_id   text unique,
  razorpay_payment_id text,
  stock_released      boolean not null default false,
  notes               text not null default '',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists public.order_items (
  id                uuid primary key default gen_random_uuid(),
  order_id          uuid not null references public.orders(id) on delete cascade,
  product_id        uuid references public.products(id) on delete set null,
  variant_id        uuid references public.product_variants(id) on delete set null,
  product_name      text not null,
  size              text not null default '',
  unit_price_paise  integer not null check (unit_price_paise > 0),
  quantity          integer not null check (quantity between 1 and 20),
  created_at        timestamptz not null default now()
);

create table if not exists public.store_settings (
  id                            integer primary key check (id = 1),
  store_name                    text not null default 'VOID DISTRICT',
  hero_title                    text not null default 'STREETWEAR FROM THE FUTURE',
  hero_subtitle                 text not null default 'Limited drops. Neon energy. No restocks.',
  accent_color                  text not null default '#c8ff00',
  ticker_text                   text not null default 'DROP 01 LIVE ✦ FREE SHIPPING OVER ₹1,999 ✦ COD AVAILABLE ✦ USE VOID10 FOR 10% OFF ✦',
  countdown_ends_at             timestamptz,
  promo_code                    text not null default 'VOID10',
  promo_percent                 integer not null default 10 check (promo_percent between 0 and 90),
  free_shipping_threshold_paise integer not null default 199900 check (free_shipping_threshold_paise >= 0),
  shipping_fee_paise            integer not null default 9900 check (shipping_fee_paise >= 0),
  updated_at                    timestamptz not null default now()
);

create table if not exists public.admin_users (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  email       text not null default '',
  created_at  timestamptz not null default now()
);

insert into public.store_settings (id) values (1) on conflict (id) do nothing;

-- ── Indexes ─────────────────────────────────────────────────────────────────
create index if not exists products_active_sort_idx
  on public.products (is_active, sort_order, created_at desc);
create index if not exists products_category_idx on public.products (category);
create index if not exists variants_product_idx on public.product_variants (product_id);
create index if not exists orders_created_idx on public.orders (created_at desc);
create index if not exists orders_status_idx on public.orders (status, payment_status);
create index if not exists order_items_order_idx on public.order_items (order_id);

-- ── updated_at trigger ──────────────────────────────────────────────────────
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists products_updated_at on public.products;
create trigger products_updated_at before update on public.products
  for each row execute function public.set_updated_at();
drop trigger if exists variants_updated_at on public.product_variants;
create trigger variants_updated_at before update on public.product_variants
  for each row execute function public.set_updated_at();
drop trigger if exists orders_updated_at on public.orders;
create trigger orders_updated_at before update on public.orders
  for each row execute function public.set_updated_at();
drop trigger if exists settings_updated_at on public.store_settings;
create trigger settings_updated_at before update on public.store_settings
  for each row execute function public.set_updated_at();

-- ── Admin check (security definer so RLS policies can use it) ───────────────
create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.admin_users where user_id = auth.uid()
  );
$$;

-- ── Row Level Security ──────────────────────────────────────────────────────
alter table public.products         enable row level security;
alter table public.product_variants enable row level security;
alter table public.orders           enable row level security;
alter table public.order_items      enable row level security;
alter table public.store_settings   enable row level security;
alter table public.admin_users      enable row level security;

-- Products: anyone can read active products; only admins write / see drafts.
drop policy if exists "products public read" on public.products;
create policy "products public read" on public.products
  for select using (is_active or public.is_admin());
drop policy if exists "products admin insert" on public.products;
create policy "products admin insert" on public.products
  for insert with check (public.is_admin());
drop policy if exists "products admin update" on public.products;
create policy "products admin update" on public.products
  for update using (public.is_admin()) with check (public.is_admin());
drop policy if exists "products admin delete" on public.products;
create policy "products admin delete" on public.products
  for delete using (public.is_admin());

-- Variants (sizes + stock): public read for active products; admin writes.
drop policy if exists "variants public read" on public.product_variants;
create policy "variants public read" on public.product_variants
  for select using (
    public.is_admin()
    or exists (select 1 from public.products p
               where p.id = product_id and p.is_active)
  );
drop policy if exists "variants admin insert" on public.product_variants;
create policy "variants admin insert" on public.product_variants
  for insert with check (public.is_admin());
drop policy if exists "variants admin update" on public.product_variants;
create policy "variants admin update" on public.product_variants
  for update using (public.is_admin()) with check (public.is_admin());
drop policy if exists "variants admin delete" on public.product_variants;
create policy "variants admin delete" on public.product_variants
  for delete using (public.is_admin());

-- Store settings: public read; admin write.
drop policy if exists "settings public read" on public.store_settings;
create policy "settings public read" on public.store_settings
  for select using (true);
drop policy if exists "settings admin update" on public.store_settings;
create policy "settings admin update" on public.store_settings
  for update using (public.is_admin()) with check (public.is_admin());
drop policy if exists "settings admin insert" on public.store_settings;
create policy "settings admin insert" on public.store_settings
  for insert with check (public.is_admin());

-- Orders: NO public access at all. Orders are created server-side by the
-- Cloudflare Pages Functions using the service-role key (which bypasses RLS)
-- after revalidating price + stock. Customers can never read others' orders.
-- Only allowlisted admins can read/update orders from the dashboard.
drop policy if exists "orders admin read" on public.orders;
create policy "orders admin read" on public.orders
  for select using (public.is_admin());
drop policy if exists "orders admin update" on public.orders;
create policy "orders admin update" on public.orders
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "order items admin read" on public.order_items;
create policy "order items admin read" on public.order_items
  for select using (public.is_admin());

-- Admin allowlist: a signed-in user may check only their own row (the
-- dashboard uses this to decide whether to show admin tools). No API writes;
-- manage it from the SQL Editor / service role only.
drop policy if exists "admin users self read" on public.admin_users;
create policy "admin users self read" on public.admin_users
  for select using (user_id = auth.uid() or public.is_admin());

-- ── Storage: product-images bucket (public read, admin write) ──────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-images', 'product-images', true, 10485760,
  array['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "product images public read" on storage.objects;
create policy "product images public read" on storage.objects
  for select using (bucket_id = 'product-images');
drop policy if exists "product images admin insert" on storage.objects;
create policy "product images admin insert" on storage.objects
  for insert with check (bucket_id = 'product-images' and public.is_admin());
drop policy if exists "product images admin update" on storage.objects;
create policy "product images admin update" on storage.objects
  for update using (bucket_id = 'product-images' and public.is_admin())
  with check (bucket_id = 'product-images' and public.is_admin());
drop policy if exists "product images admin delete" on storage.objects;
create policy "product images admin delete" on storage.objects
  for delete using (bucket_id = 'product-images' and public.is_admin());

-- ═══════════════════════════════════════════════════════════════════════════
-- Order RPCs — called ONLY by Cloudflare Pages Functions with the
-- service-role key. Execute is revoked from anon/authenticated below.
-- ═══════════════════════════════════════════════════════════════════════════

-- Atomically validate + reserve stock, price everything from the DB (never
-- trust client-sent prices), apply promo/shipping from store_settings, and
-- insert the order + items. Row locks (FOR UPDATE, ordered by variant id to
-- avoid deadlocks) make overselling impossible under concurrency.
create or replace function public.create_order(
  p_customer       jsonb,
  p_items          jsonb,   -- [{"variant_id": uuid, "quantity": int}, ...]
  p_payment_method text,
  p_promo_code     text default ''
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

  if upper(coalesce(p_promo_code, '')) = upper(v_settings.promo_code)
     and v_settings.promo_code <> '' then
    v_discount := floor(v_subtotal * v_settings.promo_percent / 100.0)::integer;
  end if;

  if (v_subtotal - v_discount) < v_settings.free_shipping_threshold_paise then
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
    case when v_discount > 0 then upper(p_promo_code) else '' end
  )
  returning * into v_order;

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
    'status', v_order.status
  );
end;
$$;

-- Cancel an unpaid order and return its stock exactly once (idempotent).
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

-- Mark a Razorpay order paid (idempotent; safe for verify + webhook races).
create or replace function public.mark_order_paid(
  p_razorpay_order_id text,
  p_razorpay_payment_id text
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_order public.orders%rowtype;
begin
  update public.orders
  set payment_status = 'paid',
      status = case when status in ('pending', 'confirmed')
                    then 'confirmed' else status end,
      razorpay_payment_id = p_razorpay_payment_id
  where razorpay_order_id = p_razorpay_order_id
  returning * into v_order;
  if not found then
    raise exception 'order_not_found';
  end if;
  return jsonb_build_object('id', v_order.id,
                            'order_number', v_order.order_number,
                            'payment_status', v_order.payment_status,
                            'status', v_order.status);
end;
$$;

-- Razorpay payment failed / abandoned: fail + cancel + restock (idempotent).
create or replace function public.mark_payment_failed(p_razorpay_order_id text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid;
begin
  select id into v_id from public.orders
  where razorpay_order_id = p_razorpay_order_id;
  if v_id is null then
    return jsonb_build_object('ignored', true);
  end if;
  return public.cancel_order(v_id);
exception when others then
  -- e.g. already paid: never cancel a paid order from a late webhook.
  return jsonb_build_object('ignored', true, 'reason', sqlerrm);
end;
$$;

-- Lock the RPCs down to the service role only.
revoke all on function public.create_order(jsonb, jsonb, text, text)
  from public, anon, authenticated;
revoke all on function public.cancel_order(uuid)
  from public, anon, authenticated;
revoke all on function public.mark_order_paid(text, text)
  from public, anon, authenticated;
revoke all on function public.mark_payment_failed(text)
  from public, anon, authenticated;
grant execute on function public.create_order(jsonb, jsonb, text, text)
  to service_role;
grant execute on function public.cancel_order(uuid) to service_role;
grant execute on function public.mark_order_paid(text, text) to service_role;
grant execute on function public.mark_payment_failed(text) to service_role;

-- Done. Next: run supabase/seed.sql for the starter catalogue (optional),
-- create your Auth admin user, and allowlist it (see header comment).

-- Table privileges (RLS policies above still control row access).
grant select on public.products, public.product_variants, public.store_settings to anon, authenticated;
grant insert, update, delete on public.products, public.product_variants to authenticated;
grant insert, update on public.store_settings to authenticated;
grant select, update on public.orders to authenticated;
grant select on public.order_items to authenticated;
grant select on public.admin_users to authenticated;

-- ── Customer login (same as supabase/migrations/20261220_customer_login.sql) ──

alter table public.orders add column if not exists customer_user_id uuid references auth.users(id) on delete set null;
create index if not exists orders_customer_user_idx
  on public.orders (customer_user_id, created_at desc);
create index if not exists orders_customer_email_idx
  on public.orders (lower(customer_email));

-- 2 ── Profiles ────────────────────────────────────────────────────────────
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text not null default '',
  full_name  text not null default '',
  phone      text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists profiles_updated_at on public.profiles;
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- Auto-create a profile row whenever someone signs up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, coalesce(new.email, ''),
          coalesce(new.raw_user_meta_data->>'full_name', ''))
  on conflict (id) do update
    set email = excluded.email,
        full_name = case when public.profiles.full_name = ''
                         then excluded.full_name
                         else public.profiles.full_name end;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill profiles for users who already exist (incl. the admin).
insert into public.profiles (id, email, full_name, created_at)
select id, coalesce(email, ''),
       coalesce(raw_user_meta_data->>'full_name', ''), created_at
from auth.users
on conflict (id) do nothing;

-- 3 ── Row Level Security ──────────────────────────────────────────────────
alter table public.profiles enable row level security;

drop policy if exists "profiles self read" on public.profiles;
create policy "profiles self read" on public.profiles
  for select using (id = auth.uid() or public.is_admin());
drop policy if exists "profiles self insert" on public.profiles;
create policy "profiles self insert" on public.profiles
  for insert with check (id = auth.uid());
drop policy if exists "profiles self update" on public.profiles;
create policy "profiles self update" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- Customers read only their own orders (admins keep full access via the
-- existing "orders admin read" policy — permissive policies OR together).
drop policy if exists "orders customer read" on public.orders;
create policy "orders customer read" on public.orders
  for select using (customer_user_id = auth.uid());

drop policy if exists "order items customer read" on public.order_items;
create policy "order items customer read" on public.order_items
  for select using (
    exists (select 1 from public.orders o
            where o.id = order_id and o.customer_user_id = auth.uid())
  );

-- 4 ── Claim past guest orders with the same confirmed email ──────────────
create or replace function public.claim_my_orders()
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_email text;
  v_count integer;
begin
  if auth.uid() is null then
    return 0;
  end if;
  -- Only claim when the account email is confirmed, so an unverified
  -- signup with someone else's email cannot take over their orders.
  select email into v_email
  from auth.users
  where id = auth.uid() and email_confirmed_at is not null;
  if v_email is null or v_email = '' then
    return 0;
  end if;
  update public.orders
  set customer_user_id = auth.uid()
  where customer_user_id is null
    and lower(customer_email) = lower(v_email);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.claim_my_orders() from public, anon;
grant execute on function public.claim_my_orders() to authenticated;

-- Table privileges (RLS policies above still control row access).
grant select, insert, update on public.profiles to authenticated;
-- orders/order_items select for authenticated already granted in schema.sql;
-- repeat here so this migration also works standalone.
grant select on public.orders, public.order_items to authenticated;

-- 5 ── Spin-the-wheel promo codes ─────────────────────────────────────────
-- Shared campaign codes the wheel can award. Anyone who knows a code can
-- use it; per-user single-use codes would need a server-side spin endpoint
-- (see report). Disable a code by setting is_active = false.
create table if not exists public.promo_codes (
  code          text primary key,
  percent       integer not null default 0 check (percent between 0 and 90),
  free_shipping boolean not null default false,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);
alter table public.promo_codes enable row level security;
-- No public policies: only the service role (order RPC) reads this table.
insert into public.promo_codes (code, percent, free_shipping) values
  ('SPIN5', 5, false),
  ('SPIN10', 10, false),
  ('SPIN15', 15, false),
  ('FREEDEL', 0, true)
on conflict (code) do update
  set percent = excluded.percent, free_shipping = excluded.free_shipping;

-- create_order: same as schema.sql, plus promo_codes lookup above.
create or replace function public.create_order(
  p_customer       jsonb,
  p_items          jsonb,   -- [{"variant_id": uuid, "quantity": int}, ...]
  p_payment_method text,
  p_promo_code     text default ''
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

  -- Spin-the-wheel / campaign codes (public.promo_codes) take precedence
  -- over the single store_settings promo code.
  select percent, free_shipping into v_promo_percent, v_free_shipping
  from public.promo_codes
  where upper(code) = upper(coalesce(p_promo_code, '')) and is_active;
  if found then
    v_discount := floor(v_subtotal * coalesce(v_promo_percent, 0) / 100.0)::integer;
  elsif upper(coalesce(p_promo_code, '')) = upper(v_settings.promo_code)
     and v_settings.promo_code <> '' then
    v_discount := floor(v_subtotal * v_settings.promo_percent / 100.0)::integer;
  end if;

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
    case when v_discount > 0 or coalesce(v_free_shipping, false) then upper(p_promo_code) else '' end
  )
  returning * into v_order;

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
    'status', v_order.status
  );
end;
$$;

-- ── Storefront offers (20261220_storefront_offers.sql) ─────────────────────
-- 1 ── Signup-popup leads ──────────────────────────────────────────────────
create table if not exists public.leads (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 120),
  phone      text not null check (phone ~ '^[6-9][0-9]{9}$'),
  source     text not null default 'signup_popup',
  created_at timestamptz not null default now()
);
create index if not exists leads_created_idx on public.leads (created_at desc);
alter table public.leads enable row level security;

drop policy if exists "leads public insert" on public.leads;
create policy "leads public insert" on public.leads
  for insert with check (
    char_length(name) between 1 and 120
    and phone ~ '^[6-9][0-9]{9}$'
  );
drop policy if exists "leads admin read" on public.leads;
create policy "leads admin read" on public.leads
  for select using (public.is_admin());

grant insert on public.leads to anon, authenticated;
grant select on public.leads to authenticated;

-- 2 ── Tier offers in create_order ─────────────────────────────────────────
-- create_order: same as customer-login migration, plus auto tier offers.
create or replace function public.create_order(
  p_customer       jsonb,
  p_items          jsonb,   -- [{"variant_id": uuid, "quantity": int}, ...]
  p_payment_method text,
  p_promo_code     text default ''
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

  -- Spin-the-wheel / campaign codes (public.promo_codes) take precedence
  -- over the single store_settings promo code.
  select percent, free_shipping into v_promo_percent, v_free_shipping
  from public.promo_codes
  where upper(code) = upper(coalesce(p_promo_code, '')) and is_active;
  if found then
    v_discount := floor(v_subtotal * coalesce(v_promo_percent, 0) / 100.0)::integer;
  elsif upper(coalesce(p_promo_code, '')) = upper(v_settings.promo_code)
     and v_settings.promo_code <> '' then
    v_discount := floor(v_subtotal * v_settings.promo_percent / 100.0)::integer;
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
    case when v_discount > 0 or coalesce(v_free_shipping, false) then upper(p_promo_code) else '' end
  )
  returning * into v_order;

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
    'status', v_order.status
  );
end;
$$;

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
