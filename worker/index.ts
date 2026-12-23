import { json, type Env } from '../functions/_lib/env';
import { onRequestPost as orders } from '../functions/api/orders';
import { onRequestPost as razorpayCreate } from '../functions/api/razorpay/create-order';
import { onRequestPost as razorpayVerify } from '../functions/api/razorpay/verify';
import { onRequestPost as razorpayWebhook } from '../functions/api/razorpay/webhook';
import { onRequestPost as adminCancelOrder } from '../functions/api/admin/cancel-order';
import { onRequestPost as spin } from '../functions/api/spin';
import { onRequestPost as promoValidate } from '../functions/api/promo/validate';

interface WorkerEnv extends Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

const routes: Record<string, typeof orders> = {
  '/api/orders': orders,
  '/api/razorpay/create-order': razorpayCreate,
  '/api/razorpay/verify': razorpayVerify,
  '/api/razorpay/webhook': razorpayWebhook,
  '/api/admin/cancel-order': adminCancelOrder,
  '/api/spin': spin,
  '/api/promo/validate': promoValidate,
};

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: { waitUntil: (p: Promise<unknown>) => void }): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/config') {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      // Anon key is browser-safe by design; RLS controls what it can do.
      // Razorpay: expose only whether it is configured, never the values.
      return json({
        supabaseUrl: env.SUPABASE_URL || '',
        supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
        razorpayEnabled: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
      });
    }
    if (url.pathname.startsWith('/api/') && !routes[url.pathname]) {
      return json({ error: 'Not found' }, 404);
    }
    const handler = routes[url.pathname];
    if (handler) {
      if (request.method !== 'POST') {
        return json({ error: 'Method not allowed' }, 405);
      }
      return handler({ request, env, params: {}, waitUntil: ctx.waitUntil });
    }
    const assetRes = await env.ASSETS.fetch(request);
    const headers = new Headers(assetRes.headers);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'strict-origin-when-cross-origin');
    headers.set('x-frame-options', 'SAMEORIGIN');
    return new Response(assetRes.body, { status: assetRes.status, headers });
  },
};
