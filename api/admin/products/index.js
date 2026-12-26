/**
 * Admin Products collection endpoint.
 * GET / POST /api/admin/products
 */
import { HttpError, parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { writeAuditLog } from '../../../lib/server/order-service.js';
import { cleanText } from '../../../lib/server/validators.js';

export function createAdminProductsHandler(deps = null) {
  return withAdmin(
    ['GET', 'POST'],
    async (req, res, { adminUser, db, FieldValue }) => {
      if (req.method === 'GET') {
        const snap = await db.collection('products').get();
        const products = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        sendJson(res, 200, { ok: true, products });
        return;
      }

      const body = await parseJsonBody(req);
      const name = cleanText(body.name, 200);
      const price = Number(body.price);
      const categories = Array.isArray(body.categories) ? body.categories.map(c => cleanText(c, 60)).filter(Boolean) : [];
      if (!name) throw new HttpError(400, 'INVALID_NAME', 'Product name is required.');
      if (!Number.isFinite(price) || price <= 0) throw new HttpError(400, 'INVALID_PRICE', 'Valid positive INR price required.');
      if (!categories.length) throw new HttpError(400, 'INVALID_CATEGORIES', 'Select at least one collection.');

      const images = Array.isArray(body.images) ? body.images.map(u => cleanText(u, 500)).filter(Boolean) : [];
      const productTypes = Array.isArray(body.productTypes) ? body.productTypes.map(t => cleanText(t, 60)).filter(Boolean) : [];
      const occasions = Array.isArray(body.occasions) ? body.occasions.map(o => cleanText(o, 60)).filter(Boolean) : [];
      const availability = ['in-stock', 'made-to-order', 'out-of-stock'].includes(body.availability)
        ? body.availability
        : 'in-stock';

      const docData = {
        name,
        price: Math.round(price),
        weight: cleanText(body.weight, 40),
        availability,
        categories,
        category: categories[0] || '',
        productTypes,
        productType: productTypes[0] || '',
        occasions,
        description: cleanText(body.description, 4000),
        images,
        imageUrl: images[0] || '',
        createdAt: FieldValue.serverTimestamp()
      };

      const ref = await db.collection('products').add(docData);
      await writeAuditLog({
        db,
        FieldValue,
        adminUser,
        action: 'PRODUCT_CREATED',
        targetType: 'products',
        targetId: ref.id,
        summary: { name, price: docData.price, availability }
      });

      sendJson(res, 201, { ok: true, id: ref.id, product: { id: ref.id, ...docData } });
    },
    deps
  );
}

export default createAdminProductsHandler();
