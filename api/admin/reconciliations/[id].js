/**
 * Admin Single Late Payment Reconciliation inspection, notes, refund linking,
 * and audited manual resolution endpoint.
 * Never reactivates a cancelled order.
 * GET / PATCH / POST /api/admin/reconciliations/[id]
 */
import { HttpError, parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { createAdminRefundRecord } from '../../../lib/server/payments/refund-service.js';
import {
  addReconciliationAdminNote,
  getAdminReconciliationDetail,
  resolveReconciliationManually
} from '../../../lib/server/payments/reconciliation-service.js';

function extractReconciliationId(req) {
  if (req.query?.id) return String(req.query.id).trim();
  const url = new URL(req.url || '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export function createAdminReconciliationByIdHandler(deps = null) {
  return withAdmin(
    ['GET', 'PATCH', 'POST'],
    async (req, res, { adminUser, db, FieldValue }) => {
      const reconciliationId = extractReconciliationId(req);
      if (!reconciliationId || reconciliationId === 'reconciliations') {
        throw new HttpError(400, 'MISSING_RECONCILIATION_ID', 'Reconciliation ID is required.');
      }

      if (req.method === 'GET') {
        const url = new URL(req.url || '/', 'http://localhost');
        const recordReview = url.searchParams.get('markReviewed') === '1';
        const detail = await getAdminReconciliationDetail({
          db,
          FieldValue,
          adminUser,
          reconciliationId,
          recordReview
        });
        sendJson(res, 200, { ok: true, ...detail });
        return;
      }

      const body = await parseJsonBody(req);
      const action = String(body?.action || '').trim().toUpperCase();

      if (action === 'ADD_NOTE') {
        const reconciliation = await addReconciliationAdminNote({
          db,
          FieldValue,
          adminUser,
          reconciliationId,
          body
        });
        sendJson(res, 200, { ok: true, reconciliation });
        return;
      }

      if (action === 'MANUAL_REVIEW_RESOLUTION') {
        const reconciliation = await resolveReconciliationManually({
          db,
          FieldValue,
          adminUser,
          reconciliationId,
          body
        });
        sendJson(res, 200, { ok: true, reconciliation });
        return;
      }

      if (action === 'REFUND') {
        const detail = await getAdminReconciliationDetail({ db, reconciliationId });
        const result = await createAdminRefundRecord({
          db,
          FieldValue,
          adminUser,
          body: {
            ...body,
            paymentId: detail.reconciliation.paymentId,
            reconciliationId: detail.reconciliation.reconciliationId
          }
        });
        sendJson(res, result.deduplicated ? 200 : 201, {
          ok: true,
          deduplicated: result.deduplicated,
          refund: result.refund,
          reconciliationId: detail.reconciliation.reconciliationId
        });
        return;
      }

      throw new HttpError(
        400,
        'INVALID_RECONCILIATION_ACTION',
        'Action must be ADD_NOTE, REFUND, or MANUAL_REVIEW_RESOLUTION.'
      );
    },
    deps
  );
}

export default createAdminReconciliationByIdHandler();
