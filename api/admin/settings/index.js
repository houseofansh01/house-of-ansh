/**
 * Admin Settings & Audit Logs endpoint.
 * Enforces Phase 2 approved business rules (COD disabled, coupons disabled,
 * centralized INR shipping config) while preserving audit logs.
 * GET / PUT /api/admin/settings
 */
import { sendJson, withAdmin } from '../../../lib/server/auth-middleware.js';
import {
  COD_ENABLED,
  COUPONS_ENABLED,
  FOUNDER_DELIVERY_FEE,
  FREE_SHIPPING_THRESHOLD,
  STANDARD_SHIPPING_FEE,
  getApprovedFounderPins
} from '../../../lib/server/business-rules.js';
import { writeAuditLog } from '../../../lib/server/order-service.js';

export function createAdminSettingsHandler(deps = null) {
  return withAdmin(
    ['GET', 'PUT'],
    async (req, res, { adminUser, db, FieldValue }) => {
      if (req.method === 'GET') {
        const founderPins = getApprovedFounderPins();
        const auditSnap = await db.collection('adminAuditLogs').orderBy('timestamp', 'desc').limit(30).get();
        const auditLogs = auditSnap.docs.map(d => ({ id: d.id, ...d.data() }));

        sendJson(res, 200, {
          ok: true,
          settings: {
            freeDeliveryAbove: FREE_SHIPPING_THRESHOLD,
            deliveryCharge: STANDARD_SHIPPING_FEE,
            founderDeliveryCharge: FOUNDER_DELIVERY_FEE,
            founderDeliveryConfigured: founderPins.size > 0,
            founderEligiblePinsCount: founderPins.size,
            codEnabled: COD_ENABLED,
            couponsEnabled: COUPONS_ENABLED,
            onlineEnabled: true
          },
          auditLogs
        });
        return;
      }

      // Persist authoritative store settings into Firestore `settings` doc without allowing COD or spoofed pricing
      const data = {
        freeDeliveryAbove: FREE_SHIPPING_THRESHOLD,
        deliveryCharge: STANDARD_SHIPPING_FEE,
        founderDeliveryCharge: FOUNDER_DELIVERY_FEE,
        codEnabled: false,
        couponsEnabled: false,
        onlineEnabled: true,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: adminUser.email || adminUser.uid
      };

      const snap = await db.collection('settings').get();
      if (!snap.empty) {
        await db.collection('settings').doc(snap.docs[0].id).set(data, { merge: true });
      } else {
        await db.collection('settings').add(data);
      }

      await writeAuditLog({
        db,
        FieldValue,
        adminUser,
        action: 'SETTINGS_SYNCED',
        targetType: 'settings',
        targetId: snap.empty ? 'new' : snap.docs[0].id,
        summary: {
          freeDeliveryAbove: FREE_SHIPPING_THRESHOLD,
          deliveryCharge: STANDARD_SHIPPING_FEE,
          codEnabled: false
        }
      });

      sendJson(res, 200, { ok: true, settings: data });
    },
    deps
  );
}

export default createAdminSettingsHandler();
