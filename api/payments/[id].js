/**
 * Customer single payment inspection endpoint (ownership enforced).
 * GET /api/payments/[id]
 */
import { HttpError, sendJson, withAuth } from '../../lib/server/auth-middleware.js';
import { getCustomerPayment } from '../../lib/server/payments/payment-service.js';

function extractPaymentId(req) {
  if (req.query?.id) return String(req.query.id).trim();
  const url = new URL(req.url || '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export function createPaymentByIdHandler(deps = null) {
  return withAuth(
    ['GET'],
    async (req, res, { user, db }) => {
      const paymentId = extractPaymentId(req);
      if (!paymentId || paymentId === 'payments') {
        throw new HttpError(400, 'MISSING_PAYMENT_ID', 'Payment ID is required.');
      }
      const payment = await getCustomerPayment({ db, user, paymentId });
      sendJson(res, 200, { ok: true, payment });
    },
    deps
  );
}

export default createPaymentByIdHandler();
