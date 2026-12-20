import { json, type Env } from '../functions/_lib/env';
import { onRequestPost as orders } from '../functions/api/orders';
import { onRequestPost as razorpayCreate } from '../functions/api/razorpay/create-order';
import { onRequestPost as razorpayVerify } from '../functions/api/razorpay/verify';
import { onRequestPost as razorpayWebhook } from '../functions/api/razorpay/webhook';

interface WorkerEnv extends Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

const routes: Record<string, typeof orders> = {
  '/api/orders': orders,
  '/api/razorpay/create-order': razorpayCreate,
  '/api/razorpay/verify': razorpayVerify,
  '/api/razorpay/webhook': razorpayWebhook,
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
    const handler = routes[url.pathname];
    if (handler) {
      if (request.method !== 'POST') {
        return new Response(JSON.stringify({ error: 'Method not allowed' }), {
          status: 405,
          headers: { 'content-type': 'application/json' },
        });
      }
      return handler({ request, env, params: {}, waitUntil: ctx.waitUntil });
    }
    return env.ASSETS.fetch(request);
  },
};
