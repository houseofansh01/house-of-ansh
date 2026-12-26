/**
 * Admin Orders collection endpoint: paginated dashboard queries + manual offline creation.
 * GET / POST /api/admin/orders
 */
import { parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { createAdminOfflineOrder, listAdminOrders } from '../../../lib/server/order-service.js';

export function createAdminOrdersHandler(deps = null) {
  return withAdmin(
    ['GET', 'POST'],
    async (req, res, { adminUser, db, FieldValue }) => {
      if (req.method === 'GET') {
        const url = new URL(req.url || '/api/admin/orders', 'http://localhost');
        const queryParams = Object.fromEntries(url.searchParams.entries());
        const result = await listAdminOrders({ db, FieldValue, queryParams });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      const body = await parseJsonBody(req);
      const order = await createAdminOfflineOrder({ db, FieldValue, adminUser, body });
      sendJson(res, 201, { ok: true, order });
    },
    deps
  );
}

export default createAdminOrdersHandler();
