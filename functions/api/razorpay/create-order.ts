import type { PagesFunction } from '../../_lib/env';
import { handleCreateOrder } from '../../_lib/orderHandler';

/**
 * POST /api/razorpay/create-order — Razorpay-only alias of /api/orders.
 * Creates the DB order (stock reserved, total computed server-side) and the
 * Razorpay order, returning the Razorpay order id + public key id for
 * checkout.js. The key secret stays on the server.
 */
export const onRequestPost: PagesFunction = ({ request, env }) =>
  handleCreateOrder(request, env, 'razorpay');
