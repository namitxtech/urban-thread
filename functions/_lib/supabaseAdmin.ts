import type { Env } from './env';

/**
 * Minimal Supabase REST client using the SERVICE-ROLE key. This key bypasses
 * RLS, which is exactly why it lives only in Pages Functions env vars and is
 * never sent to the browser. All order writes go through the locked-down
 * RPCs in supabase/schema.sql (execute revoked from anon/authenticated).
 */
async function rpc<T>(env: Env, fn: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  const data = (await res.json().catch(() => null)) as
    | T
    | { message?: string }
    | null;
  if (!res.ok) {
    const message =
      (data as { message?: string } | null)?.message || `Supabase RPC ${fn} failed`;
    throw new Error(message);
  }
  return data as T;
}

export interface CreatedOrder {
  id: string;
  order_number: string;
  total_paise: number;
  subtotal_paise: number;
  discount_paise: number;
  shipping_paise: number;
  promo_applied?: boolean;
  payment_method: string;
  payment_status: string;
  status: string;
}

export function createOrderRpc(
  env: Env,
  customer: Record<string, string>,
  items: { variant_id: string; quantity: number }[],
  paymentMethod: 'cod' | 'razorpay',
  promoCode: string,
  customerUserId: string | null = null,
): Promise<CreatedOrder> {
  return rpc<CreatedOrder>(env, 'create_order', {
    p_customer: customer,
    p_items: items,
    p_payment_method: paymentMethod,
    p_promo_code: promoCode,
    p_customer_user_id: customerUserId,
  });
}

export interface SpinResult {
  label: string;
  segment_index: number;
  code: string | null;
  percent: number;
  free_shipping: boolean;
  redeemed: boolean;
  already_spun: boolean;
}

/** One spin per account, enforced in the DB (spin_results primary key). */
export function spinWheelRpc(env: Env, userId: string): Promise<SpinResult> {
  return rpc<SpinResult>(env, 'spin_wheel', { p_user_id: userId });
}

export interface PromoValidation {
  valid: boolean;
  redeemed?: boolean;
  percent?: number;
  free_shipping?: boolean;
}

/** Preview a single-use code's value without redeeming it. */
export function validatePromoRpc(env: Env, code: string): Promise<PromoValidation> {
  return rpc<PromoValidation>(env, 'validate_promo', { p_code: code });
}

export function cancelOrderRpc(env: Env, orderId: string) {
  return rpc(env, 'cancel_order', { p_order_id: orderId });
}

export function markOrderPaidRpc(
  env: Env,
  razorpayOrderId: string,
  razorpayPaymentId: string,
) {
  return rpc<{ order_number: string }>(env, 'mark_order_paid', {
    p_razorpay_order_id: razorpayOrderId,
    p_razorpay_payment_id: razorpayPaymentId,
  });
}

export function markPaymentFailedRpc(env: Env, razorpayOrderId: string) {
  return rpc(env, 'mark_payment_failed', {
    p_razorpay_order_id: razorpayOrderId,
  });
}

/** Attach the Razorpay order id to our DB order (service-role REST patch). */
export async function attachRazorpayOrderId(
  env: Env,
  orderId: string,
  razorpayOrderId: string,
): Promise<void> {
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`,
    {
      method: 'PATCH',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'content-type': 'application/json',
        prefer: 'return=minimal',
      },
      body: JSON.stringify({ razorpay_order_id: razorpayOrderId }),
    },
  );
  if (!res.ok) {
    throw new Error('Could not attach Razorpay order id to the order');
  }
}

/** Link a freshly created order to the signed-in customer (best effort:
 *  if the customer-login migration has not been run yet, the column does
 *  not exist and this throws — the caller ignores it so checkout never
 *  breaks). */
export async function attachCustomerUserId(
  env: Env,
  orderId: string,
  customerUserId: string,
): Promise<void> {
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`,
    {
      method: 'PATCH',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'content-type': 'application/json',
        prefer: 'return=minimal',
      },
      body: JSON.stringify({ customer_user_id: customerUserId }),
    },
  );
  if (!res.ok) {
    throw new Error('Could not link order to customer account');
  }
}
