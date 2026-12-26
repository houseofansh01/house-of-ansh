/**
 * Gateway-independent authenticated customer payment creation endpoint.
 * Computes amount from Firestore server-side order data and returns explicit
 * provider status (`NOT_CONFIGURED`) until a live gateway adapter is connected.
 * POST /api/payments/create
 */
import { parseJsonBody, sendJson, withAuth } from '../../lib/server/auth-middleware.js';
import { createCustomerPayment } from '../../lib/server/payments/payment-service.js';

export function createPaymentsCreateHandler(deps = null) {
  return withAuth(
    ['POST'],
    async (req, res, { user, db, FieldValue }) => {
      const body = await parseJsonBody(req);
      const headerKey = req.headers?.['x-idempotency-key'];
      const payload = headerKey && !body.idempotencyKey ? { ...body, idempotencyKey: headerKey } : body;
      const result = await createCustomerPayment({
        db,
        FieldValue,
        user,
        body: payload,
        providerOverride: deps?.paymentProvider || null
      });
      sendJson(res, result.deduplicated ? 200 : 201, {
        ok: true,
        ...result
      });
    },
    deps
  );
}

export default createPaymentsCreateHandler();
