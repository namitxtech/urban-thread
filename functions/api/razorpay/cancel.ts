import { fail, json, requireEnv, type PagesFunction } from '../../_lib/env';
import { markPaymentFailedRpc } from '../../_lib/supabaseAdmin';

/**
 * POST /api/razorpay/cancel — customer dismissed/failed checkout.
 * Cancels the unpaid pending order and restocks (idempotent; a paid
 * order is never cancelled — cancel_order raises and we ignore it).
 * The Razorpay order id is an unguessable token for this purpose.
 */
export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const missing = requireEnv(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  if (missing) return fail(missing, 500);
  let body: Record<string, unknown>;
  try { body = (await request.json()) as Record<string, unknown>; }
  catch { return fail('Invalid JSON body'); }
  const razorpayOrderId = String(body.razorpay_order_id ?? '');
  if (!/^order_[A-Za-z0-9]+$/.test(razorpayOrderId)) return fail('Invalid order id');
  try { await markPaymentFailedRpc(env, razorpayOrderId); } catch { /* idempotent */ }
  return json({ ok: true });
};
