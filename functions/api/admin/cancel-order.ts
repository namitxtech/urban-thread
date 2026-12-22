import { fail, json, requireEnv, type PagesFunction } from '../../_lib/env';
import { cancelOrderRpc } from '../../_lib/supabaseAdmin';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/admin/cancel-order { order_id }
 * Admin-only: verifies the caller's Supabase token, checks the admin_users
 * allowlist with the service role, then runs the cancel_order RPC so stock
 * is returned exactly once (the RPC itself is service-role only).
 */
export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const missing = requireEnv(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY']);
  if (missing) return fail(missing, 500);

  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return fail('Admin login required.', 401);
  }
  let userId = '';
  try {
    const userRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: env.SUPABASE_ANON_KEY, authorization: authHeader },
    });
    if (!userRes.ok) return fail('Admin login required.', 401);
    const user = (await userRes.json()) as { id?: string };
    userId = String(user.id || '');
  } catch {
    return fail('Admin login required.', 401);
  }
  if (!UUID_RE.test(userId)) return fail('Admin login required.', 401);

  const adminRes = await fetch(
    `${env.SUPABASE_URL}/rest/v1/admin_users?select=user_id&user_id=eq.${userId}`,
    {
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      },
    },
  );
  const admins = adminRes.ok ? ((await adminRes.json().catch(() => [])) as unknown[]) : [];
  if (!Array.isArray(admins) || admins.length === 0) {
    return fail('This account is not an admin.', 403);
  }

  let orderId = '';
  try {
    const body = (await request.json()) as { order_id?: unknown };
    orderId = String(body.order_id || '');
  } catch {
    return fail('Invalid JSON body');
  }
  if (!UUID_RE.test(orderId)) return fail('Invalid order.');

  try {
    const result = await cancelOrderRpc(env, orderId);
    return json({ ok: true, result });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('cannot_cancel_paid_order')) {
      return fail('A paid order cannot be cancelled here.', 409);
    }
    if (message.includes('order_not_found')) return fail('Order not found.', 404);
    return fail('Could not cancel the order. Please try again.', 500);
  }
};
