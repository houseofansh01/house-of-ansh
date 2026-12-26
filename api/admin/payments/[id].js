/**
 * Admin Single Payment detail + associated order & refund records endpoint.
 * Never allows manually marking online payments successful.
 * GET /api/admin/payments/[id]
 */
import { HttpError, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { getAdminPaymentDetail } from '../../../lib/server/payments/payment-service.js';

function extractPaymentId(req) {
  if (req.query?.id) return String(req.query.id).trim();
  const url = new URL(req.url || '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export function createAdminPaymentByIdHandler(deps = null) {
  return withAdmin(
    ['GET'],
    async (req, res, { db }) => {
      const paymentId = extractPaymentId(req);
      if (!paymentId || paymentId === 'payments') {
        throw new HttpError(400, 'MISSING_PAYMENT_ID', 'Payment ID is required.');
      }
      const detail = await getAdminPaymentDetail({ db, paymentId });
      sendJson(res, 200, { ok: true, ...detail });
    },
    deps
  );
}

export default createAdminPaymentByIdHandler();
