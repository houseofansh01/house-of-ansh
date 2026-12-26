/**
 * Admin Refund status reconciliation endpoint (COMPLETED / FAILED).
 * PATCH /api/admin/refunds/[id]
 */
import { HttpError, parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { updateAdminRefundStatus } from '../../../lib/server/payments/refund-service.js';

function extractRefundId(req) {
  if (req.query?.id) return String(req.query.id).trim();
  const url = new URL(req.url || '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export function createAdminRefundByIdHandler(deps = null) {
  return withAdmin(
    ['PATCH'],
    async (req, res, { adminUser, db, FieldValue }) => {
      const refundId = extractRefundId(req);
      if (!refundId || refundId === 'refunds') {
        throw new HttpError(400, 'MISSING_REFUND_ID', 'Refund ID is required.');
      }
      const body = await parseJsonBody(req);
      const refund = await updateAdminRefundStatus({ db, FieldValue, adminUser, refundId, body });
      sendJson(res, 200, { ok: true, refund });
    },
    deps
  );
}

export default createAdminRefundByIdHandler();
