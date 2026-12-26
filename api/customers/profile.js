/**
 * Authenticated customer profile endpoint (reads/updates safe profile fields only
 * and merges unlinked legacy `signup.html` docs by verified email while preserving UID).
 * GET / PUT /api/customers/profile
 */
import { HttpError, parseJsonBody, sendJson, withAuth } from '../../lib/server/auth-middleware.js';
import { cleanText } from '../../lib/server/validators.js';

export function createCustomerProfileHandler(deps = null) {
  return withAuth(
    ['GET', 'PUT'],
    async (req, res, { user, db, FieldValue }) => {
      const custRef = db.collection('customers').doc(user.uid);

      if (req.method === 'GET') {
        const snap = await custRef.get();
        let profile = snap.exists ? snap.data() : null;

        // Safe legacy customer merge ONLY when Firebase Auth email is verified (SEC-01)
        if (!profile && user.email && user.email_verified === true) {
          const emailLower = user.email.toLowerCase();
          const legacySnap = await db.collection('customers').where('email', '==', emailLower).get();
          const match = legacySnap.docs.find(d => d.id !== user.uid);
          if (match) {
            const legacy = match.data();
            const safeMerged = {
              name: legacy.name || user.name || '',
              email: emailLower,
              phone: legacy.phone || '',
              addr1: legacy.addr1 || (legacy.address?.line || (typeof legacy.address === 'string' ? legacy.address : '')),
              city: legacy.city || legacy.address?.city || '',
              state: legacy.state || legacy.address?.state || '',
              pin: legacy.pin || legacy.address?.postal || '',
              address: typeof legacy.address === 'string'
                ? legacy.address
                : [legacy.address?.line, legacy.address?.city, legacy.address?.state, legacy.address?.postal]
                    .filter(Boolean)
                    .join(', '),
              migratedFromDocId: match.id,
              updatedAt: FieldValue.serverTimestamp()
            };
            await custRef.set(safeMerged, { merge: true });
            profile = safeMerged;
          }
        }

        const safe = profile
          ? {
              uid: user.uid,
              name: profile.name || '',
              email: profile.email || user.email || '',
              phone: profile.phone || '',
              addr1: profile.addr1 || profile.address?.line || '',
              city: profile.city || profile.address?.city || '',
              state: profile.state || profile.address?.state || '',
              pin: profile.pin || profile.address?.postal || '',
              address: profile.address || '',
              orderCount: Number(profile.orderCount || 0),
              createdAt: profile.createdAt || null
            }
          : null;

        sendJson(res, 200, { ok: true, profile: safe });
        return;
      }

      const body = await parseJsonBody(req);
      // Never accept privileged or credential fields from client
      const forbidden = ['admin', 'firebaseSecret', 'pinHash', 'passwordHash', 'orderCount', 'totalSpent'];
      for (const key of forbidden) {
        if (key in body) {
          throw new HttpError(403, 'FORBIDDEN_FIELD', `Field "${key}" cannot be modified by customer.`);
        }
      }

      const name = cleanText(body.name, 120);
      const phone = cleanText(body.phone, 20);
      const addr1 = cleanText(body.addr1 || body.address?.line, 250);
      const city = cleanText(body.city || body.address?.city, 100);
      const state = cleanText(body.state || body.address?.state, 100);
      const pin = cleanText(body.pin || body.address?.postal, 10);

      const patch = {
        email: (user.email || cleanText(body.email, 160)).toLowerCase(),
        updatedAt: FieldValue.serverTimestamp()
      };
      if (name) patch.name = name;
      if (phone) patch.phone = phone;
      if (addr1 || city || state || pin) {
        patch.addr1 = addr1;
        patch.city = city;
        patch.state = state;
        patch.pin = pin;
        patch.address = { line: addr1, city, state, postal: pin };
      }

      await custRef.set(patch, { merge: true });
      sendJson(res, 200, { ok: true, profile: { uid: user.uid, ...patch } });
    },
    deps
  );
}

export default createCustomerProfileHandler();
