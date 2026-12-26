/**
 * Customer payment verification endpoint interface.
 * Rejects unverified browser success assertions and returns explicit
 * 503 PAYMENT_PROVIDER_NOT_CONFIGURED until a verified gateway adapter exists.
 * POST /api/payments/verify
 */
import { parseJsonBody, sendJson, withAuth } from '../../lib/server/auth-middleware.js';
import { verifyCustomerPayment } from '../../lib/server/payments/payment-verification.js';

export function createPaymentsVerifyHandler(deps = null) {
  return withAuth(
    ['POST'],
    async (req, res, { user, db, FieldValue }) => {
      const body = await parseJsonBody(req);
      const result = await verifyCustomerPayment({
        db,
        FieldValue,
        user,
        body,
        providerOverride: deps?.paymentProvider || null
      });
      sendJson(res, 200, { ok: true, ...result });
    },
    deps
  );
}

export default createPaymentsVerifyHandler();
