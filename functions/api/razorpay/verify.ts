import { fail, json, requireEnv, type PagesFunction } from '../../_lib/env';
import { markOrderPaidRpc } from '../../_lib/supabaseAdmin';
import { verifyCheckoutSignature } from '../../_lib/razorpay';

/**
 * POST /api/razorpay/verify — verify the checkout signature server-side and
 * only then mark the order paid. The webhook is the backstop if the browser
 * closes before this call completes.
 */
export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const missing = requireEnv(env, [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'RAZORPAY_KEY_SECRET',
  ]);
  if (missing) return fail(missing, 500);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('Invalid JSON body');
  }
  const razorpayOrderId = String(body.razorpay_order_id ?? '');
  const razorpayPaymentId = String(body.razorpay_payment_id ?? '');
  const signature = String(body.razorpay_signature ?? '');
  if (!razorpayOrderId || !razorpayPaymentId || !signature) {
    return fail('Missing Razorpay payment fields');
  }

  const valid = await verifyCheckoutSignature(
    env,
    razorpayOrderId,
    razorpayPaymentId,
    signature,
  );
  if (!valid) return fail('Payment signature verification failed', 400);

  try {
    const order = await markOrderPaidRpc(env, razorpayOrderId, razorpayPaymentId);
    return json({
      ok: true,
      order_number: order.order_number,
      payment_status: 'paid',
    });
  } catch {
    return fail('Payment verified but order update failed. Contact support with your payment id.', 500);
  }
};
