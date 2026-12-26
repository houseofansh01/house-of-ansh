/**
 * Server-authoritative authenticated customer order creation.
 * Blocks public order creation when no payment provider is configured (SEC-14),
 * while remaining ready for gateway integration and controlled testing.
 * POST /api/orders/create
 */
import { HttpError, parseJsonBody, sendJson, withAuth } from '../../lib/server/auth-middleware.js';
import { createServerOrder } from '../../lib/server/order-service.js';
import { getPaymentProviderStatus } from '../../lib/server/payments/payment-provider.js';

export function createOrdersCreateHandler(deps = null) {
  return withAuth(
    ['POST'],
    async (req, res, { user, db, FieldValue }) => {
      const providerStatus = getPaymentProviderStatus(deps?.paymentProvider || null);
      if (!providerStatus.configured && deps?.allowUnconfiguredOrderForTest !== true) {
        throw new HttpError(
          503,
          'PAYMENT_PROVIDER_NOT_CONFIGURED',
          providerStatus.message
        );
      }

      const body = await parseJsonBody(req);
      const headerKey = req.headers?.['x-idempotency-key'];
      const payload = headerKey && !body.idempotencyKey ? { ...body, idempotencyKey: headerKey } : body;
      const result = await createServerOrder({ db, FieldValue, user, body: payload });
      sendJson(res, result.deduplicated ? 200 : 201, {
        ok: true,
        deduplicated: result.deduplicated,
        order: result.order
      });
    },
    deps
  );
}

export default createOrdersCreateHandler();
