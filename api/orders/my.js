/**
 * Authenticated customer order history endpoint.
 * GET /api/orders/my[?id=<orderIdOrDisplayId>]
 */
import { sendJson, withAuth } from '../../lib/server/auth-middleware.js';
import { listCustomerOrders } from '../../lib/server/order-service.js';

export function createMyOrdersHandler(deps = null) {
  return withAuth(
    ['GET'],
    async (req, res, { user, db }) => {
      const url = new URL(req.url || '/api/orders/my', 'http://localhost');
      const orderIdFilter = url.searchParams.get('id') || '';
      const orders = await listCustomerOrders({ db, user, orderIdFilter });
      sendJson(res, 200, { ok: true, orders });
    },
    deps
  );
}

export default createMyOrdersHandler();
