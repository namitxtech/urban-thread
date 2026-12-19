import { fail, json, requireEnv, type PagesFunction } from '../../_lib/env';
import {
  markOrderPaidRpc,
  markPaymentFailedRpc,
} from '../../_lib/supabaseAdmin';
import { verifyWebhookSignature } from '../../_lib/razorpay';

/**
 * POST /api/razorpay/webhook — Razorpay server-to-server events.
 * Configure in Razorpay Dashboard → Settings → Webhooks with events:
 * payment.captured, payment.failed, order.paid.
 * Signature is verified over the RAW body with RAZORPAY_WEBHOOK_SECRET.
 * Handlers are idempotent, so Razorpay retries are safe.
 */
export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const missing = requireEnv(env, [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'RAZORPAY_WEBHOOK_SECRET',
  ]);
  if (missing) return fail(missing, 500);

  const rawBody = await request.text();
  const signature = request.headers.get('x-razorpay-signature') ?? '';
  const valid = await verifyWebhookSignature(env, rawBody, signature);
  if (!valid) return fail('Invalid webhook signature', 400);

  let event: {
    event?: string;
    payload?: {
      payment?: { entity?: { id?: string; order_id?: string; status?: string } };
      order?: { entity?: { id?: string } };
    };
  };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return fail('Invalid JSON body');
  }

  const payment = event.payload?.payment?.entity;
  const razorpayOrderId = payment?.order_id ?? event.payload?.order?.entity?.id;
  if (!razorpayOrderId) return json({ ok: true, ignored: 'no order id' });

  try {
    switch (event.event) {
      case 'payment.captured':
      case 'order.paid':
        await markOrderPaidRpc(env, razorpayOrderId, payment?.id ?? '');
        break;
      case 'payment.failed':
        await markPaymentFailedRpc(env, razorpayOrderId);
        break;
      default:
        return json({ ok: true, ignored: event.event ?? 'unknown' });
    }
  } catch (err) {
    // Return 500 so Razorpay retries; handlers are idempotent.
    return fail(
      err instanceof Error ? err.message : 'Webhook handling failed',
      500,
    );
  }
  return json({ ok: true });
};
