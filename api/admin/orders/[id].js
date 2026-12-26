/**
 * Admin Single Order detail and manual fulfilment management endpoint.
 * GET / PATCH / PUT /api/admin/orders/[id]
 */
import { HttpError, parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import {
  getAdminOrderDetail,
  overrideAdminOrderStatus,
  updateAdminOrder
} from '../../../lib/server/order-service.js';

function extractOrderId(req) {
  if (req.query?.id) return String(req.query.id).trim();
  const url = new URL(req.url || '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export function createAdminOrderByIdHandler(deps = null) {
  return withAdmin(
    ['GET', 'PATCH', 'PUT'],
    async (req, res, { adminUser, db, FieldValue }) => {
      const orderId = extractOrderId(req);
      if (!orderId || orderId === 'orders') {
        throw new HttpError(400, 'MISSING_ORDER_ID', 'Order ID is required.');
      }

      if (req.method === 'GET') {
        const detail = await getAdminOrderDetail({ db, orderId });
        sendJson(res, 200, { ok: true, ...detail });
        return;
      }

      const body = await parseJsonBody(req);
      if (req.method === 'PUT') {
        const order = await overrideAdminOrderStatus({ db, FieldValue, adminUser, orderId, body });
        sendJson(res, 200, { ok: true, order });
        return;
      }

      const order = await updateAdminOrder({ db, FieldValue, adminUser, orderId, body });
      sendJson(res, 200, { ok: true, order });
    },
    deps
  );
}

export default createAdminOrderByIdHandler();
