/**
 * Admin Return & Exchange Requests endpoint.
 * Safely reads BOTH `returnRequests` and historical `returns` collections without
 * deleting or modifying historical data, and logs status updates to `adminAuditLogs`.
 * GET / PATCH /api/admin/returns
 */
import { HttpError, parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { writeAuditLog } from '../../../lib/server/order-service.js';
import { cleanText } from '../../../lib/server/validators.js';

const VALID_RETURN_STATUSES = ['pending', 'in_review', 'approved', 'rejected', 'completed', 'open', 'closed'];

export function createAdminReturnsHandler(deps = null) {
  return withAdmin(
    ['GET', 'PATCH'],
    async (req, res, { adminUser, db, FieldValue }) => {
      if (req.method === 'GET') {
        const [reqSnap, legSnap] = await Promise.all([
          db.collection('returnRequests').get(),
          db.collection('returns').get()
        ]);

        const combined = [
          ...reqSnap.docs.map(d => ({ id: d.id, sourceCollection: 'returnRequests', ...d.data() })),
          ...legSnap.docs.map(d => ({
            id: d.id,
            sourceCollection: 'returns',
            orderDisplayId: d.data().orderNumber || '',
            item: d.data().itemName || '',
            notes: d.data().details || '',
            type: 'return',
            ...d.data()
          }))
        ].sort((a, b) => {
          const am = a.createdAt?.seconds ? a.createdAt.seconds * 1000 : Date.parse(a.createdAtIso || a.createdAt || 0) || 0;
          const bm = b.createdAt?.seconds ? b.createdAt.seconds * 1000 : Date.parse(b.createdAtIso || b.createdAt || 0) || 0;
          return bm - am;
        });

        sendJson(res, 200, { ok: true, returns: combined });
        return;
      }

      const body = await parseJsonBody(req);
      const id = cleanText(body.id, 120);
      const col = body.sourceCollection === 'returns' ? 'returns' : 'returnRequests';
      const status = cleanText(body.status, 40);
      const adminReply = body.adminReply !== undefined ? cleanText(body.adminReply, 800) : undefined;

      if (!id) throw new HttpError(400, 'MISSING_ID', 'Return request ID is required.');
      if (!VALID_RETURN_STATUSES.includes(status)) {
        throw new HttpError(400, 'INVALID_RETURN_STATUS', 'Unsupported return request status.');
      }

      const ref = db.collection(col).doc(id);
      const snap = await ref.get();
      if (!snap.exists) throw new HttpError(404, 'RETURN_NOT_FOUND', 'Return request not found.');

      const patch = { status, updatedAt: FieldValue.serverTimestamp() };
      if (adminReply !== undefined) patch.adminReply = adminReply;
      await ref.update(patch);

      await writeAuditLog({
        db,
        FieldValue,
        adminUser,
        action: 'RETURN_STATUS_UPDATED',
        targetType: col,
        targetId: id,
        summary: { status }
      });

      sendJson(res, 200, { ok: true, id, sourceCollection: col, status });
    },
    deps
  );
}

export default createAdminReturnsHandler();
