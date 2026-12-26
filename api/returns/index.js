/**
 * Customer return/exchange requests endpoint.
 * Reads both `returnRequests` and historical `returns` safely (preserving all history),
 * and writes new requests exclusively to `returnRequests` tied to owning `uid` + `orderId`.
 * GET / POST /api/returns
 */
import { parseJsonBody, sendJson, withAuth } from '../../lib/server/auth-middleware.js';
import { submitCustomerReturn } from '../../lib/server/order-service.js';

export function createCustomerReturnsHandler(deps = null) {
  return withAuth(
    ['GET', 'POST'],
    async (req, res, { user, db, FieldValue }) => {
      if (req.method === 'GET') {
        const [reqSnap, legacySnap] = await Promise.all([
          db.collection('returnRequests').where('uid', '==', user.uid).get(),
          db.collection('returns').where('uid', '==', user.uid).get()
        ]);
        const byId = new Map();
        reqSnap.forEach(d => byId.set(`returnRequests:${d.id}`, { id: d.id, sourceCollection: 'returnRequests', ...d.data() }));
        legacySnap.forEach(d => byId.set(`returns:${d.id}`, { id: d.id, sourceCollection: 'returns', ...d.data() }));

        if (user.email && user.email_verified === true) {
          const legacyEmailSnap = await db.collection('returnRequests').where('email', '==', user.email.toLowerCase()).get();
          legacyEmailSnap.forEach(d => {
            const data = d.data();
            if (!data.uid || data.uid === user.uid) {
              byId.set(`returnRequests:${d.id}`, { id: d.id, sourceCollection: 'returnRequests', ...data });
            }
          });
        }

        const items = Array.from(byId.values()).sort((a, b) => {
          const am = a.createdAt?.seconds ? a.createdAt.seconds * 1000 : Date.parse(a.createdAtIso || a.createdAt || 0) || 0;
          const bm = b.createdAt?.seconds ? b.createdAt.seconds * 1000 : Date.parse(b.createdAtIso || b.createdAt || 0) || 0;
          return bm - am;
        });

        sendJson(res, 200, { ok: true, returns: items });
        return;
      }

      const body = await parseJsonBody(req);
      const created = await submitCustomerReturn({ db, FieldValue, user, body });
      sendJson(res, 201, { ok: true, returnRequest: created });
    },
    deps
  );
}

export default createCustomerReturnsHandler();
