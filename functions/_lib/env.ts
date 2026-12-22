/** Server-only environment (Cloudflare → Settings → Variables and Secrets).
 *  SUPABASE_ANON_KEY is browser-safe (RLS controls it); every other value
 *  here is server-only and must never ship to the browser. */
export interface Env {
  SUPABASE_URL: string;
  /** Browser-safe anon key, served to the storefront via GET /api/config. */
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  RAZORPAY_KEY_ID: string;
  RAZORPAY_KEY_SECRET: string;
  RAZORPAY_WEBHOOK_SECRET: string;
}

export interface PagesContext<E = Env> {
  request: Request;
  env: E;
  params: Record<string, string>;
  waitUntil: (promise: Promise<unknown>) => void;
}

export type PagesFunction<E = Env> = (
  context: PagesContext<E>,
) => Promise<Response> | Response;

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    },
  });
}

export function fail(message: string, status = 400): Response {
  return json({ error: message }, status);
}

export function requireEnv(env: Env, keys: (keyof Env)[]): string | null {
  for (const key of keys) {
    if (!env[key]) return 'Server is not fully configured. Please try again later.';
  }
  return null;
}
