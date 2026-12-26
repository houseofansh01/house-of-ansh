/**
 * Centralized House of Ansh Phase 2 business rules and order calculation helpers.
 * Shared across Vercel Serverless API handlers and automated unit tests so
 * frontend previews and server totals stay aligned without duplicating math.
 */

export const CURRENCY = 'INR';
export const FREE_SHIPPING_THRESHOLD = 2999;
export const STANDARD_SHIPPING_FEE = 299;
export const FOUNDER_DELIVERY_FEE = 1499;
export const COD_ENABLED = false;
export const COUPONS_ENABLED = false;
export const IN_STOCK_DISPATCH_TEXT = '2–3 business days';

export const FULFILMENT_STATUSES = Object.freeze([
  'New Order',
  'Confirmed',
  'Processing',
  'Ready to Ship',
  'Shipped',
  'Out for Delivery',
  'Delivered',
  'Cancelled',
  'Return Requested',
  'Returned'
]);

export const PAYMENT_STATUSES = Object.freeze([
  'Pending',
  'Paid',
  'Failed',
  'Refunded'
]);

/**
 * Explicit server-enforced fulfilment lifecycle transition map (SEC-06).
 * Prevents arbitrary reversals or invalid jumps such as Cancelled -> Delivered
 * or Returned -> Shipped without an explicit audited administrative exception.
 */
export const ALLOWED_FULFILMENT_TRANSITIONS = Object.freeze({
  'New Order': Object.freeze(['Confirmed', 'Processing', 'Ready to Ship', 'Shipped', 'Cancelled']),
  Confirmed: Object.freeze(['Processing', 'Ready to Ship', 'Shipped', 'Cancelled']),
  Processing: Object.freeze(['Ready to Ship', 'Shipped', 'Cancelled']),
  'Ready to Ship': Object.freeze(['Shipped', 'Out for Delivery', 'Cancelled']),
  Shipped: Object.freeze(['Out for Delivery', 'Delivered', 'Cancelled', 'Return Requested']),
  'Out for Delivery': Object.freeze(['Delivered', 'Cancelled', 'Return Requested']),
  Delivered: Object.freeze(['Return Requested', 'Returned']),
  Cancelled: Object.freeze([]),
  'Return Requested': Object.freeze(['Returned', 'Delivered']),
  Returned: Object.freeze([])
});

/**
 * Check whether transitioning `fromStatus` -> `toStatus` is permitted.
 */
export function isAllowedFulfilmentTransition(fromStatus, toStatus) {
  if (!fromStatus || !toStatus) return false;
  if (fromStatus === toStatus) return true;
  const allowed = ALLOWED_FULFILMENT_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

const LEGACY_STATUS_MAP = {
  pending: 'New Order',
  'new order': 'New Order',
  new: 'New Order',
  confirmed: 'Confirmed',
  processing: 'Processing',
  'ready to ship': 'Ready to Ship',
  'ready-to-ship': 'Ready to Ship',
  shipped: 'Shipped',
  'out for delivery': 'Out for Delivery',
  'out-for-delivery': 'Out for Delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  canceled: 'Cancelled',
  'return requested': 'Return Requested',
  'return-requested': 'Return Requested',
  return_requested: 'Return Requested',
  returned: 'Returned'
};

const LEGACY_PAYMENT_MAP = {
  pending: 'Pending',
  unpaid: 'Pending',
  paid: 'Paid',
  failed: 'Failed',
  refunded: 'Refunded'
};

/**
 * Normalize legacy or display fulfilment status strings to one of the 10 canonical statuses.
 * Returns null if the input does not match a known status.
 */
export function normalizeFulfilmentStatus(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (FULFILMENT_STATUSES.includes(trimmed)) return trimmed;
  return LEGACY_STATUS_MAP[trimmed.toLowerCase()] || null;
}

/**
 * Normalize legacy (`unpaid`) or canonical payment status strings.
 * Returns null if invalid.
 */
export function normalizePaymentStatus(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (PAYMENT_STATUSES.includes(trimmed)) return trimmed;
  return LEGACY_PAYMENT_MAP[trimmed.toLowerCase()] || null;
}

/**
 * Parse approved Kolkata PIN codes from environment config.
 * Never invents PIN codes; returns an empty Set when unconfigured.
 */
export function getApprovedFounderPins(rawList = process.env.FOUNDER_DELIVERY_PIN_CODES) {
  const pins = new Set();
  if (!rawList || typeof rawList !== 'string') return pins;
  for (const part of rawList.split(',')) {
    const clean = part.trim();
    if (/^\d{6}$/.test(clean)) pins.add(clean);
  }
  return pins;
}

/**
 * Calculate authoritative order totals on the server from verified line items.
 * Standard shipping is Rs. 299 below Rs. 2,999 and Rs. 0 at/above Rs. 2,999.
 * Founder Delivery (Rs. 1,499) is strictly gated by approved Kolkata PIN codes
 * and replaces standard shipping rather than stacking on top.
 */
export function calculateServerOrderTotals({
  lineItems,
  founderDeliveryRequested = false,
  shippingPin = '',
  approvedFounderPins = getApprovedFounderPins()
}) {
  if (!Array.isArray(lineItems) || lineItems.length === 0) {
    const err = new Error('Order must include at least one valid product item.');
    err.statusCode = 400;
    err.code = 'EMPTY_ITEMS';
    throw err;
  }

  let merchandiseSubtotal = 0;
  let hasMadeToOrder = false;

  for (const item of lineItems) {
    const price = Number(item.unitPrice);
    const qty = Number(item.qty);
    if (!Number.isFinite(price) || price <= 0 || !Number.isInteger(qty) || qty < 1) {
      const err = new Error('Invalid line item price or quantity detected.');
      err.statusCode = 400;
      err.code = 'INVALID_LINE_ITEM';
      throw err;
    }
    merchandiseSubtotal += price * qty;
    if (item.availability === 'made-to-order') hasMadeToOrder = true;
  }

  merchandiseSubtotal = Math.round(merchandiseSubtotal);

  let shippingCharge;
  let founderDeliveryCharge = 0;
  const founderDelivery = Boolean(founderDeliveryRequested);

  if (founderDelivery) {
    const cleanPin = String(shippingPin || '').trim();
    if (approvedFounderPins.size === 0) {
      const err = new Error(
        'Founder Delivery is currently unavailable because approved Kolkata PIN codes have not been configured yet.'
      );
      err.statusCode = 400;
      err.code = 'FOUNDER_PINS_UNCONFIGURED';
      throw err;
    }
    if (!approvedFounderPins.has(cleanPin)) {
      const err = new Error('Founder Delivery is not available for the entered PIN code.');
      err.statusCode = 400;
      err.code = 'FOUNDER_PIN_NOT_ELIGIBLE';
      throw err;
    }
    shippingCharge = FOUNDER_DELIVERY_FEE;
    founderDeliveryCharge = FOUNDER_DELIVERY_FEE;
  } else {
    shippingCharge =
      merchandiseSubtotal >= FREE_SHIPPING_THRESHOLD ? 0 : STANDARD_SHIPPING_FEE;
  }

  const totalAmount = merchandiseSubtotal + shippingCharge;

  return {
    merchandiseSubtotal,
    shippingCharge,
    founderDelivery,
    founderDeliveryCharge,
    discount: 0,
    totalAmount,
    currency: CURRENCY,
    codEnabled: COD_ENABLED,
    couponsEnabled: COUPONS_ENABLED,
    hasMadeToOrder,
    advancePaymentRequired: true,
    advancePaymentNote: hasMadeToOrder
      ? '100% advance payment required for Made-to-Order pieces'
      : '100% online advance payment (COD disabled)'
  };
}
