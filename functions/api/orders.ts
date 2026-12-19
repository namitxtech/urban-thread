import type { PagesFunction } from '../_lib/env';
import { handleCreateOrder } from '../_lib/orderHandler';

/** POST /api/orders — create a COD or Razorpay order (server-validated). */
export const onRequestPost: PagesFunction = ({ request, env }) =>
  handleCreateOrder(request, env);
