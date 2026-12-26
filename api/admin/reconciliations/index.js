/**
 * Admin Late Payment Reconciliations listing, search, status/date filtering, and pagination.
 * GET /api/admin/reconciliations
 */
import { sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { listAdminReconciliations } from '../../../lib/server/payments/reconciliation-service.js';

export function createAdminReconciliationsHandler(deps = null) {
  return withAdmin(
    ['GET'],
    async (req, res, { db }) => {
      const url = new URL(req.url || '/api/admin/reconciliations', 'http://localhost');
      const queryParams = Object.fromEntries(url.searchParams.entries());
      const result = await listAdminReconciliations({ db, queryParams });
      sendJson(res, 200, { ok: true, ...result });
    },
    deps
  );
}

export default createAdminReconciliationsHandler();
