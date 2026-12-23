import { fail, json, requireEnv, type PagesFunction } from '../_lib/env';
import { spinWheelRpc } from '../_lib/supabaseAdmin';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/spin — server-side spin the wheel.
 * Verifies the caller's Supabase access token (never trusts a user id from
 * the body), then the spin_wheel RPC enforces one spin per account and
 * issues a unique single-use code. Repeat calls return the stored result.
 */
export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const missing = requireEnv(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY']);
  if (missing) return fail(missing, 500);

  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return fail('Log in to spin the wheel.', 401);
  }
  let userId = '';
  try {
    const userRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: env.SUPABASE_ANON_KEY, authorization: authHeader },
    });
    if (!userRes.ok) return fail('Log in to spin the wheel.', 401);
    const user = (await userRes.json()) as { id?: string };
    userId = String(user.id || '');
  } catch {
    return fail('Log in to spin the wheel.', 401);
  }
  if (!UUID_RE.test(userId)) return fail('Log in to spin the wheel.', 401);

  try {
    const result = await spinWheelRpc(env, userId);
    return json(result);
  } catch {
    return fail('Could not spin right now. Please try again.', 500);
  }
};
