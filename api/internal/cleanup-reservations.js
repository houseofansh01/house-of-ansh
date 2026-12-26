/**
 * Protected internal & admin endpoint to release expired unpaid inventory reservations
 * safely and idempotently. Rejects unauthenticated/non-admin callers unless a valid
 * server-side CRON_SECRET Bearer token is supplied.
 * POST /api/internal/cleanup-reservations
 */
import crypto from 'node:crypto';
import { applyCors, handleApiError, sendJson, verifyAdminAccess } from '../../lib/server/auth-middleware.js';
import { getAdminServices } from '../../lib/server/firebase-admin.js';
import { releaseAllExpiredUnpaidReservations } from '../../lib/server/order-service.js';

function isAuthorizedCronRequest(req) {
  const configuredSecret = process.env.CRON_SECRET;
  if (!configuredSecret || configuredSecret.length < 16) return false;
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice(7).trim();
  const a = Buffer.from(token);
  const b = Buffer.from(configuredSecret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createCleanupReservationsHandler(deps = null) {
  return async (req, res) => {
    applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' });
      return;
    }

    try {
      const cronAuthorized = isAuthorizedCronRequest(req);
      if (!cronAuthorized) {
        await verifyAdminAccess(req, deps);
      }

      const { db, FieldValue } = getAdminServices(deps);
      const summary = await releaseAllExpiredUnpaidReservations({ db, FieldValue, force: true });
      sendJson(res, 200, { ok: true, ...summary });
    } catch (err) {
      handleApiError(res, err);
    }
  };
}

export default createCleanupReservationsHandler();
