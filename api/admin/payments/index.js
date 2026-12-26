/**
 * Admin Payments listing, search, status/date filtering, and pagination endpoint.
 * GET /api/admin/payments
 */
import { sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { getPaymentProviderStatus } from '../../../lib/server/payments/payment-provider.js';
import { listAdminPayments } from '../../../lib/server/payments/payment-service.js';

export function createAdminPaymentsHandler(deps = null) {
  return withAdmin(
    ['GET'],
    async (req, res, { db }) => {
      const url = new URL(req.url || '/api/admin/payments', 'http://localhost');
      const queryParams = Object.fromEntries(url.searchParams.entries());
      const result = await listAdminPayments({ db, queryParams });
      const providerStatus = getPaymentProviderStatus(deps?.paymentProvider || null);
      sendJson(res, 200, { ok: true, providerStatus, ...result });
    },
    deps
  );
}

export default createAdminPaymentsHandler();
