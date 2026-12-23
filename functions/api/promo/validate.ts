import { fail, json, requireEnv, type PagesFunction } from '../../_lib/env';
import { validatePromoRpc } from '../../_lib/supabaseAdmin';

/**
 * POST /api/promo/validate { code } — preview a promo code's value at
 * checkout without redeeming it. Single-use spin codes are long random
 * strings, so this cannot be used to guess one. Redemption itself happens
 * atomically inside create_order.
 */
export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const missing = requireEnv(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  if (missing) return fail(missing, 500);

  let code = '';
  try {
    const body = (await request.json()) as { code?: unknown };
    code = String(body.code || '').trim().slice(0, 40);
  } catch {
    return fail('Invalid JSON body');
  }
  if (!code) return json({ valid: false });

  try {
    return json(await validatePromoRpc(env, code));
  } catch {
    return fail('Could not check that code. Please try again.', 500);
  }
};
