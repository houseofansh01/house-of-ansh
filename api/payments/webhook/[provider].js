/**
 * Gateway-independent webhook route scaffold.
 * Reads raw request payload bytes cleanly (JSON or x-www-form-urlencoded) before
 * forwarding to signature verification, rejects unconfigured providers, unsigned
 * events, and browser requests cleanly.
 * POST /api/payments/webhook/[provider]
 */
import { HttpError, handleApiError, sendJson } from '../../../lib/server/auth-middleware.js';
import { getAdminServices } from '../../../lib/server/firebase-admin.js';
import { processProviderWebhook } from '../../../lib/server/payments/webhook-service.js';

function extractProvider(req) {
  if (req.query?.provider) return String(req.query.provider).trim();
  const url = new URL(req.url || '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

async function readRawWebhookPayload(req) {
  if (typeof req.rawBody === 'string') {
    const body = req.body && typeof req.body === 'object' ? req.body : JSON.parse(req.rawBody || '{}');
    return { rawBody: req.rawBody, parsedBody: body };
  }
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return { rawBody: JSON.stringify(req.body), parsedBody: req.body };
  }
  if (typeof req.body === 'string') {
    const parsed = parseBodyString(req.body, req.headers?.['content-type'] || '');
    return { rawBody: req.body, parsedBody: parsed };
  }
  if (typeof req[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > 262144) {
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Webhook payload exceeds 256 KB limit.');
      }
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const parsedBody = parseBodyString(rawBody, req.headers?.['content-type'] || '');
    return { rawBody, parsedBody };
  }
  return { rawBody: '', parsedBody: {} };
}

function parseBodyString(raw, contentType = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return {};
  if (/application\/x-www-form-urlencoded/i.test(contentType)) {
    return Object.fromEntries(new URLSearchParams(trimmed).entries());
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return Object.fromEntries(new URLSearchParams(trimmed).entries());
  }
}

export function createPaymentWebhookHandler(deps = null) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' });
      return;
    }

    // Reject browser-origin webhook spoofing attempts explicitly
    if (req.headers?.origin) {
      sendJson(res, 403, { ok: false, error: 'FORBIDDEN_WEBHOOK_ORIGIN', message: 'Browser webhook calls are not permitted.' });
      return;
    }

    try {
      const providerName = extractProvider(req);
      const { rawBody, parsedBody } = await readRawWebhookPayload(req);
      const { db, FieldValue } = getAdminServices(deps);

      const outcome = await processProviderWebhook({
        db,
        FieldValue,
        providerName,
        headers: req.headers || {},
        rawBody,
        parsedBody,
        providerOverride: deps?.paymentProvider || null
      });
      sendJson(res, 200, { ok: true, ...outcome });
    } catch (err) {
      handleApiError(res, err);
    }
  };
}

export default createPaymentWebhookHandler();
