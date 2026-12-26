/**
 * Admin Customers directory & manual offline customer creation (never returns secret fields).
 * GET / POST /api/admin/customers
 */
import { HttpError, parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { writeAuditLog } from '../../../lib/server/order-service.js';
import { cleanText } from '../../../lib/server/validators.js';

export function createAdminCustomersHandler(deps = null) {
  return withAdmin(
    ['GET', 'POST'],
    async (req, res, { adminUser, db, FieldValue }) => {
      if (req.method === 'GET') {
        const snap = await db.collection('customers').get();
        const customers = snap.docs.map(d => {
          const c = d.data();
          return {
            id: d.id,
            name: c.name || '',
            email: c.email || '',
            phone: c.phone || '',
            address: c.address || '',
            orderCount: Number(c.orderCount || 0),
            source: c.source || 'online',
            notes: c.notes || '',
            createdAt: c.createdAt || null
          };
        });
        sendJson(res, 200, { ok: true, customers });
        return;
      }

      const body = await parseJsonBody(req);
      const name = cleanText(body.name, 120);
      const email = cleanText(body.email, 160).toLowerCase();
      if (!name) throw new HttpError(400, 'MISSING_NAME', 'Customer name is required.');

      if (email) {
        const existing = await db.collection('customers').where('email', '==', email).get();
        if (!existing.empty) {
          throw new HttpError(409, 'CUSTOMER_EXISTS', 'A customer with this email already exists.');
        }
      }

      const docData = {
        name,
        email,
        phone: cleanText(body.phone, 20),
        address: cleanText(body.address, 400),
        notes: cleanText(body.notes, 600),
        orderCount: 0,
        source: 'manual',
        createdAt: FieldValue.serverTimestamp()
      };

      const ref = await db.collection('customers').add(docData);
      await writeAuditLog({
        db,
        FieldValue,
        adminUser,
        action: 'MANUAL_CUSTOMER_CREATED',
        targetType: 'customers',
        targetId: ref.id,
        summary: { name, email }
      });

      sendJson(res, 201, { ok: true, customer: { id: ref.id, ...docData } });
    },
    deps
  );
}

export default createAdminCustomersHandler();
