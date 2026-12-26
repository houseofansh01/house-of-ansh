/**
 * Shared authentication, admin-claim authorization, CORS, and JSON error handling
 * middleware for Vercel Serverless API handlers.
 */
import { getAdminServices } from './firebase-admin.js';

export class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const DEFAULT_ORIGINS = [
  'https://www.houseofansh.in',
  'https://houseofansh.in',
  'https://house-of-ansh.vercel.app'
];

function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS;
  const list = raw
    ? raw.split(',').map(s => s.trim()).filter(Boolean)
    : DEFAULT_ORIGINS;
  return new Set(list);
}

/**
 * Set safe CORS headers and security headers on API responses.
 */
export function applyCors(req, res) {
  const origin = req.headers?.origin || '';
  const allowed = getAllowedOrigins();
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);

  if (origin && (allowed.has(origin) || (process.env.VERCEL_ENV !== 'production' && isLocal))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
}

export function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

export function handleApiError(res, err) {
  const status = Number(err?.statusCode) || 500;
  const code = err?.code || (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
  const message =
    status >= 500 && status !== 503
      ? 'An unexpected server error occurred.'
      : err?.message || 'Request failed.';
  if (status >= 500) {
    console.error(`[API ${status}] ${code}:`, err?.message || err);
  }
  sendJson(res, status, { ok: false, error: code, message });
}

/**
 * Parse request body safely from Vercel Node req object or stringified JSON.
 */
export async function parseJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === 'string') {
    if (!req.body.trim()) return {};
    try {
      return JSON.parse(req.body);
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
    }
  }
  if (typeof req[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > 262144) {
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request payload is too large.');
      }
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
    }
  }
  return {};
}

/**
 * Verify Firebase ID token from `Authorization: Bearer <token>`.
 */
export async function verifyFirebaseToken(req, deps = null) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    throw new HttpError(401, 'MISSING_AUTH_TOKEN', 'Authentication token is required.');
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    throw new HttpError(401, 'MISSING_AUTH_TOKEN', 'Authentication token is required.');
  }

  const { adminAuth } = getAdminServices(deps);
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(token, true);
  } catch (err) {
    const msg = err?.code === 'auth/id-token-expired' || /expired/i.test(err?.message || '')
      ? 'Session expired. Please sign in again.'
      : 'Invalid or expired authentication token.';
    throw new HttpError(401, 'INVALID_AUTH_TOKEN', msg);
  }

  if (!decoded || !decoded.uid) {
    throw new HttpError(401, 'INVALID_AUTH_TOKEN', 'Unable to verify user identity.');
  }
  return decoded;
}

/**
 * Verify caller holds a valid Firebase ID token AND the `admin: true` custom claim.
 * Never authorizes based on email alone or client headers.
 */
export async function verifyAdminAccess(req, deps = null) {
  const decoded = await verifyFirebaseToken(req, deps);
  if (decoded.admin !== true) {
    throw new HttpError(403, 'FORBIDDEN_ADMIN_ONLY', 'Administrator privileges required.');
  }
  return decoded;
}

/**
 * Wrap a route handler enforcing CORS, HTTP method validation, and Firebase user auth.
 */
export function withAuth(allowedMethods, handler, deps = null) {
  return async (req, res) => {
    applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (Array.isArray(allowedMethods) && !allowedMethods.includes(req.method)) {
      sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' });
      return;
    }
    try {
      const user = await verifyFirebaseToken(req, deps);
      const services = getAdminServices(deps);
      await handler(req, res, { user, ...services });
    } catch (err) {
      handleApiError(res, err);
    }
  };
}

/**
 * Wrap an admin route handler enforcing CORS, method validation, and `admin: true` claim.
 */
export function withAdmin(allowedMethods, handler, deps = null) {
  return async (req, res) => {
    applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (Array.isArray(allowedMethods) && !allowedMethods.includes(req.method)) {
      sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' });
      return;
    }
    try {
      const adminUser = await verifyAdminAccess(req, deps);
      const services = getAdminServices(deps);
      await handler(req, res, { adminUser, ...services });
    } catch (err) {
      handleApiError(res, err);
    }
  };
}
