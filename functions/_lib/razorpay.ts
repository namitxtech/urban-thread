import type { Env } from './env';

/** Razorpay server helpers. Key secret + webhook secret stay server-side. */

export async function createRazorpayOrder(
  env: Env,
  amountPaise: number,
  receipt: string,
): Promise<{ id: string; amount: number; currency: string }> {
  const auth = btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`);
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      authorization: `Basic ${auth}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt,
      payment_capture: 1,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    amount?: number;
    currency?: string;
    error?: { description?: string };
  };
  if (!res.ok || !data.id) {
    throw new Error(data.error?.description || 'Razorpay order creation failed');
  }
  if (data.amount !== amountPaise || (data.currency && data.currency !== 'INR')) {
    throw new Error('Razorpay order amount mismatch. Please try again.');
  }
  return { id: data.id, amount: data.amount ?? amountPaise, currency: data.currency ?? 'INR' };
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(message),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Verify checkout handler signature: HMAC_SHA256(order_id|payment_id). */
export async function verifyCheckoutSignature(
  env: Env,
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
): Promise<boolean> {
  const expected = await hmacSha256Hex(
    env.RAZORPAY_KEY_SECRET,
    `${razorpayOrderId}|${razorpayPaymentId}`,
  );
  return timingSafeEqual(expected, signature);
}

/** Verify webhook signature over the RAW request body. */
export async function verifyWebhookSignature(
  env: Env,
  rawBody: string,
  signature: string,
): Promise<boolean> {
  const expected = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET, rawBody);
  return timingSafeEqual(expected, signature);
}
