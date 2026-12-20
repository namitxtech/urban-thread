import { fail, json, requireEnv, type Env } from './env';
import {
  attachCustomerUserId,
  attachRazorpayOrderId,
  cancelOrderRpc,
  createOrderRpc,
} from './supabaseAdmin';
import { createRazorpayOrder } from './razorpay';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface OrderPayload {
  customer?: Record<string, unknown>;
  items?: { variant_id?: unknown; quantity?: unknown }[];
  payment_method?: unknown;
  promo_code?: unknown;
}

function friendlyRpcError(message: string): string {
  if (message.includes('insufficient_stock')) {
    const name = message.split(':')[1]?.trim();
    return name
      ? `Sorry — ${name} just sold out in that size. Please review your bag.`
      : 'Sorry — an item in your bag just sold out. Please review your bag.';
  }
  if (message.includes('product_unavailable') || message.includes('variant_not_found')) {
    return 'An item in your bag is no longer available. Please review your bag.';
  }
  if (message.includes('missing_customer_fields')) {
    return 'Please fill in name, phone, address, city and PIN code.';
  }
  return 'Could not place your order. Please try again.';
}

/**
 * Shared server-side order creation for COD and Razorpay.
 * - Validates the payload shape.
 * - Calls the create_order RPC, which re-prices from the DB, revalidates
 *   stock under row locks, applies promo/shipping from store_settings, and
 *   decrements inventory atomically. Client-sent prices are ignored.
 * - For Razorpay, creates the Razorpay order for the server-computed total
 *   and attaches its id; if that fails, the DB order is cancelled + restocked.
 */
export async function handleCreateOrder(
  request: Request,
  env: Env,
  forceMethod?: 'cod' | 'razorpay',
): Promise<Response> {
  const missing = requireEnv(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  if (missing) return fail(missing, 500);

  let payload: OrderPayload;
  try {
    payload = (await request.json()) as OrderPayload;
  } catch {
    return fail('Invalid JSON body');
  }

  const method = forceMethod ?? payload.payment_method;
  if (method !== 'cod' && method !== 'razorpay') {
    return fail('payment_method must be "cod" or "razorpay"');
  }
  if (method === 'razorpay') {
    const missingRzp = requireEnv(env, ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET']);
    if (missingRzp) return fail(missingRzp, 500);
  }

  const c = payload.customer ?? {};
  const customer: Record<string, string> = {
    name: String(c.name ?? '').trim().slice(0, 120),
    phone: String(c.phone ?? '').replace(/\D/g, '').slice(-10),
    email: String(c.email ?? '').trim().slice(0, 160),
    address_line: String(c.address_line ?? '').trim().slice(0, 300),
    city: String(c.city ?? '').trim().slice(0, 80),
    state: String(c.state ?? '').trim().slice(0, 80),
    pincode: String(c.pincode ?? '').trim().slice(0, 12),
  };
  if (!customer.name || !customer.address_line || !customer.city) {
    return fail('Please fill in name, address and city.');
  }
  if (!/^[6-9]\d{9}$/.test(customer.phone)) {
    return fail('Enter a valid 10-digit Indian mobile number.');
  }
  if (!/^\d{6}$/.test(customer.pincode)) {
    return fail('Enter a valid 6-digit PIN code.');
  }

  if (!Array.isArray(payload.items) || payload.items.length === 0 || payload.items.length > 30) {
    return fail('Your bag is empty.');
  }
  const items: { variant_id: string; quantity: number }[] = [];
  for (const item of payload.items) {
    const variantId = String(item.variant_id ?? '');
    const quantity = Number(item.quantity);
    if (!UUID_RE.test(variantId)) return fail('Invalid item in bag.');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      return fail('Invalid quantity in bag.');
    }
    items.push({ variant_id: variantId, quantity });
  }
  // Merge duplicate variant lines so stock checks see the true total.
  const merged = new Map<string, number>();
  for (const i of items) merged.set(i.variant_id, (merged.get(i.variant_id) ?? 0) + i.quantity);
  const mergedItems = [...merged.entries()].map(([variant_id, quantity]) => ({
    variant_id,
    quantity,
  }));

  // If the customer is signed in, the storefront sends their Supabase
  // access token. Verify it with Supabase Auth (never trust a user id or
  // email from the request body) so the order can be linked to the
  // account and show up under "My orders". An invalid/expired token just
  // falls back to a normal guest order — checkout must never break.
  let customerUserId: string | null = null;
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.toLowerCase().startsWith('bearer ') && env.SUPABASE_ANON_KEY) {
    try {
      const userRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
        headers: {
          apikey: env.SUPABASE_ANON_KEY,
          authorization: authHeader,
        },
      });
      if (userRes.ok) {
        const user = (await userRes.json()) as { id?: string; email?: string };
        if (user.id && UUID_RE.test(user.id)) {
          customerUserId = user.id;
          if (user.email) customer.email = user.email.slice(0, 160);
        }
      }
    } catch {
      /* guest checkout fallback */
    }
  }

  let order;
  try {
    order = await createOrderRpc(
      env,
      customer,
      mergedItems,
      method,
      String(payload.promo_code ?? '').slice(0, 40),
    );
  } catch (err) {
    return fail(friendlyRpcError(err instanceof Error ? err.message : ''), 409);
  }

  if (customerUserId) {
    try {
      await attachCustomerUserId(env, order.id, customerUserId);
    } catch {
      /* migration not run yet — order still placed, just unlinked */
    }
  }

  if (method === 'cod') {
    return json({
      order_id: order.id,
      order_number: order.order_number,
      total_paise: order.total_paise,
      payment_method: 'cod',
      payment_status: order.payment_status,
      status: order.status,
    });
  }

  try {
    const rzpOrder = await createRazorpayOrder(env, order.total_paise, order.order_number);
    await attachRazorpayOrderId(env, order.id, rzpOrder.id);
    return json({
      order_id: order.id,
      order_number: order.order_number,
      total_paise: order.total_paise,
      payment_method: 'razorpay',
      razorpay_order_id: rzpOrder.id,
      // Key ID is public by design (it identifies the merchant in checkout);
      // the key SECRET never leaves the server.
      razorpay_key_id: env.RAZORPAY_KEY_ID,
    });
  } catch (err) {
    // Roll back the reserved stock so a failed payment setup never strands
    // inventory or leaves a phantom unpaid order.
    try {
      await cancelOrderRpc(env, order.id);
    } catch {
      /* best effort; webhook/admin can reconcile */
    }
    return fail(
      err instanceof Error ? err.message : 'Could not start Razorpay payment.',
      502,
    );
  }
}
