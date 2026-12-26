/**
 * Shared client & test security helpers for House of Ansh:
 * - Strict HTML entity escaping (SEC-03)
 * - Open-redirect-safe relative URL validator (SEC-07)
 * - Protocol-validated courier tracking URL builder (SEC-03)
 */

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/**
 * Escape untrusted strings before inserting into HTML fragments or attributes.
 */
export function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch]);
}

/**
 * Allow only safe same-origin relative redirect paths (never external URLs,
 * protocol-relative URLs like `//evil.com`, or `javascript:` / `data:` schemes).
 */
export function sanitizeRedirectTarget(rawNext, baseOrigin = 'https://www.houseofansh.in') {
  if (!rawNext || typeof rawNext !== 'string') return '/';
  let decoded = rawNext;
  try {
    decoded = decodeURIComponent(rawNext);
  } catch {
    return '/';
  }
  const trimmed = decoded.trim();
  if (!trimmed) return '/';
  // Reject explicit protocol schemes, backslashes, control chars, and protocol-relative `//`
  if (/[\u0000-\u001F\\]/.test(trimmed)) return '/';
  if (trimmed.startsWith('//') || !trimmed.startsWith('/')) {
    return '/';
  }
  try {
    const base = new URL(baseOrigin);
    const resolved = new URL(trimmed, base);
    if (resolved.origin !== base.origin) return '/';
    if (!['http:', 'https:'].includes(resolved.protocol)) return '/';
    return `${resolved.pathname}${resolved.search}${resolved.hash}` || '/';
  } catch {
    return '/';
  }
}

function encodeTrackingParam(code) {
  return encodeURIComponent(code).replace(/[()]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
}

const COURIER_URL_BUILDERS = {
  delhivery: code => `https://www.delhivery.com/track/package/${encodeTrackingParam(code)}`,
  bluedart: code => `https://www.bluedart.com/web/guest/trackdartresult?trackFor=0&trackNo=${encodeTrackingParam(code)}`,
  indiapost: code => `https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx?ConsignmentNo=${encodeTrackingParam(code)}`,
  dtdc: code => `https://www.dtdc.in/tracking/tracking_results.asp?Ttype=result&strCnno=${encodeTrackingParam(code)}`,
  shiprocket: code => `https://shiprocket.co/tracking/${encodeTrackingParam(code)}`,
  ekart: code => `https://track.ekartlogistics.com/track/${encodeTrackingParam(code)}`
};

/**
 * Construct a safe HTTPS tracking link from an allowlisted courier key
 * with URL-encoded tracking code, returning null if unsupported or unsafe.
 */
export function safeTrackingHref(courierKey, trackingCode) {
  const key = String(courierKey || '').trim().toLowerCase();
  const code = String(trackingCode || '').trim();
  const builder = COURIER_URL_BUILDERS[key];
  if (!builder || !code) return null;
  try {
    const url = new URL(builder(code));
    if (url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}
