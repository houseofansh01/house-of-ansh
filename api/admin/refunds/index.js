/**
 * Admin Refund creation endpoint (full/partial/pending records only; no live gateway dispatch).
 * POST /api/admin/refunds
 */
import { parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { createAdminRefundRecord } from '../../../lib/server/payments/refund-service.js';

export function createAdminRefundsHandler(deps = null) {
  return withAdmin(
    ['POST'],
    async (req, res, { adminUser, db, FieldValue }) => {
      const body = await parseJsonBody(req);
      const result = await createAdminRefundRecord({ db, FieldValue, adminUser, body });
      sendJson(res, result.deduplicated ? 200 : 201, { ok: true, ...result });
    },
    deps
  );
}

export default createAdminRefundsHandler();
