/**
 * Admin Single Product update / delete endpoint.
 * PATCH / DELETE /api/admin/products/[id]
 */
import { HttpError, parseJsonBody, sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import { writeAuditLog } from '../../../lib/server/order-service.js';
import { cleanText } from '../../../lib/server/validators.js';

function extractProductId(req) {
  if (req.query?.id) return String(req.query.id).trim();
  const url = new URL(req.url || '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export function createAdminProductByIdHandler(deps = null) {
  return withAdmin(
    ['PATCH', 'DELETE'],
    async (req, res, { adminUser, db, FieldValue }) => {
      const productId = extractProductId(req);
      if (!productId || productId === 'products') {
        throw new HttpError(400, 'MISSING_PRODUCT_ID', 'Product ID is required.');
      }

      const ref = db.collection('products').doc(productId);
      const snap = await ref.get();
      if (!snap.exists) {
        throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
      }

      if (req.method === 'DELETE') {
        await ref.delete();
        await writeAuditLog({
          db,
          FieldValue,
          adminUser,
          action: 'PRODUCT_DELETED',
          targetType: 'products',
          targetId: productId,
          summary: { name: snap.data().name || '' }
        });
        sendJson(res, 200, { ok: true, id: productId, deleted: true });
        return;
      }

      const body = await parseJsonBody(req);
      const patch = { updatedAt: FieldValue.serverTimestamp() };

      if (body.name !== undefined) {
        const name = cleanText(body.name, 200);
        if (!name) throw new HttpError(400, 'INVALID_NAME', 'Product name cannot be empty.');
        patch.name = name;
      }
      if (body.price !== undefined) {
        const price = Number(body.price);
        if (!Number.isFinite(price) || price <= 0) throw new HttpError(400, 'INVALID_PRICE', 'Valid positive INR price required.');
        patch.price = Math.round(price);
      }
      if (body.availability !== undefined) {
        if (!['in-stock', 'made-to-order', 'out-of-stock'].includes(body.availability)) {
          throw new HttpError(400, 'INVALID_AVAILABILITY', 'Invalid availability status.');
        }
        patch.availability = body.availability;
      }
      if (body.weight !== undefined) patch.weight = cleanText(body.weight, 40);
      if (body.description !== undefined) patch.description = cleanText(body.description, 4000);
      if (Array.isArray(body.categories)) {
        const categories = body.categories.map(c => cleanText(c, 60)).filter(Boolean);
        if (!categories.length) throw new HttpError(400, 'INVALID_CATEGORIES', 'Select at least one collection.');
        patch.categories = categories;
        patch.category = categories[0];
      }
      if (Array.isArray(body.productTypes)) {
        const pt = body.productTypes.map(t => cleanText(t, 60)).filter(Boolean);
        patch.productTypes = pt;
        patch.productType = pt[0] || '';
      }
      if (Array.isArray(body.occasions)) {
        patch.occasions = body.occasions.map(o => cleanText(o, 60)).filter(Boolean);
      }
      if (Array.isArray(body.images)) {
        const imgs = body.images.map(u => cleanText(u, 500)).filter(Boolean);
        patch.images = imgs;
        patch.imageUrl = imgs[0] || '';
      }

      await ref.update(patch);
      await writeAuditLog({
        db,
        FieldValue,
        adminUser,
        action: 'PRODUCT_UPDATED',
        targetType: 'products',
        targetId: productId,
        summary: patch
      });

      sendJson(res, 200, { ok: true, id: productId, updated: true });
    },
    deps
  );
}

export default createAdminProductByIdHandler();
