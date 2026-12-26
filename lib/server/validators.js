/**
 * Strict server-side request payload validators for checkout, customer profile,
 * return requests, and manual admin fulfilment updates.
 */
import { HttpError } from './auth-middleware.js';
import {
  normalizeFulfilmentStatus,
  normalizePaymentStatus
} from './business-rules.js';

export function cleanText(val, maxLen = 300) {
  if (val === null || val === undefined) return '';
  return String(val).trim().slice(0, maxLen);
}

function validateAddressBlock(addr, label = 'shipping address') {
  if (!addr || typeof addr !== 'object') {
    throw new HttpError(400, 'INVALID_ADDRESS', `A valid ${label} is required.`);
  }
  const addr1 = cleanText(addr.addr1 || addr.line, 250);
  const city = cleanText(addr.city, 100);
  const state = cleanText(addr.state, 100);
  const pin = cleanText(addr.pin || addr.postal, 10).replace(/\s+/g, '');
  const country = cleanText(addr.country || 'India', 80) || 'India';

  if (!addr1 || !city || !state) {
    throw new HttpError(400, 'INCOMPLETE_ADDRESS', `Please provide street address, city, and state for ${label}.`);
  }
  if (!/^\d{6}$/.test(pin)) {
    throw new HttpError(400, 'INVALID_PIN', `Please enter a valid 6-digit PIN code for ${label}.`);
  }

  return { addr1, city, state, pin, country };
}

/**
 * Validate customer checkout order creation payload.
 * Intentionally ignores any client-submitted `price`, `subtotal`, `shipping`,
 * `discount`, `totalAmount`, `paymentStatus`, or `status`.
 */
export function validateCreateOrderPayload(body) {
  if (!body || typeof body !== 'object') {
    throw new HttpError(400, 'INVALID_PAYLOAD', 'Order payload is required.');
  }
  if (body.paymentMethod && String(body.paymentMethod).toLowerCase() === 'cod') {
    throw new HttpError(400, 'COD_DISABLED', 'Cash on Delivery is currently unavailable.');
  }
  if (body.couponCode && String(body.couponCode).trim()) {
    throw new HttpError(400, 'COUPONS_DISABLED', 'Coupon codes are temporarily disabled.');
  }

  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0 || rawItems.length > 50) {
    throw new HttpError(400, 'INVALID_ITEMS', 'Order must contain between 1 and 50 items.');
  }

  const items = rawItems.map(entry => {
    const productId = cleanText(entry?.productId || entry?.id, 120);
    const qty = Number(entry?.qty ?? 1);
    if (!productId) {
      throw new HttpError(400, 'MISSING_PRODUCT_ID', 'Every item must include a canonical productId.');
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      throw new HttpError(400, 'INVALID_QUANTITY', 'Item quantity must be an integer between 1 and 20.');
    }
    return {
      productId,
      qty,
      variant: cleanText(entry?.variant, 80),
      size: cleanText(entry?.size, 60)
    };
  });

  const customerName = cleanText(body.customerName || body.name, 120);
  const phoneRaw = cleanText(body.phone, 20);
  const phoneDigits = phoneRaw.replace(/\D/g, '');
  const email = cleanText(body.email, 160).toLowerCase();

  if (!customerName || customerName.length < 2) {
    throw new HttpError(400, 'INVALID_NAME', 'Recipient full name is required.');
  }
  if (phoneDigits.length < 10 || phoneDigits.length > 15) {
    throw new HttpError(400, 'INVALID_PHONE', 'A valid phone number is required.');
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'INVALID_EMAIL', 'A valid email address is required.');
  }

  const shippingAddress = validateAddressBlock(body.shippingAddress || body, 'shipping address');
  const billingAddress = body.billingAddress
    ? validateAddressBlock(body.billingAddress, 'billing address')
    : { ...shippingAddress };

  const idempotencyKey = cleanText(body.idempotencyKey || body.idempotency_key, 128);
  if (!idempotencyKey) {
    throw new HttpError(400, 'MISSING_IDEMPOTENCY_KEY', 'A valid idempotencyKey is required for order creation.');
  }
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(idempotencyKey)) {
    throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Invalid idempotencyKey format (8-128 alphanumeric, dash, or underscore characters).');
  }

  return {
    items,
    customerName,
    phone: phoneRaw,
    email,
    shippingAddress,
    billingAddress,
    giftMode: Boolean(body.giftMode),
    founderDelivery: Boolean(body.founderDelivery),
    notes: cleanText(body.notes, 600),
    deliveryInstructions: cleanText(body.deliveryInstructions || body.notes, 600),
    idempotencyKey
  };
}

/**
 * Validate admin manual order update payload (fulfilment, manual courier/tracking,
 * dates, notes, and strictly guarded offline payment updates).
 */
export function validateAdminOrderUpdate(body) {
  if (!body || typeof body !== 'object') {
    throw new HttpError(400, 'INVALID_PAYLOAD', 'Update payload is required.');
  }

  const out = {};

  if (body.fulfilmentStatus !== undefined || body.status !== undefined) {
    const rawStatus = body.fulfilmentStatus !== undefined ? body.fulfilmentStatus : body.status;
    const normalized = normalizeFulfilmentStatus(rawStatus);
    if (!normalized) {
      throw new HttpError(400, 'INVALID_STATUS', 'Unsupported fulfilment status value.');
    }
    out.fulfilmentStatus = normalized;
  }

  if (body.paymentStatus !== undefined) {
    const normPay = normalizePaymentStatus(body.paymentStatus);
    if (!normPay) {
      throw new HttpError(400, 'INVALID_PAYMENT_STATUS', 'Unsupported payment status value.');
    }
    out.paymentStatus = normPay;
  }

  if (body.courier !== undefined) out.courier = cleanText(body.courier, 80);
  if (body.tracking !== undefined) out.tracking = cleanText(body.tracking, 120);
  if (body.dispatchDate !== undefined) out.dispatchDate = cleanText(body.dispatchDate, 40);
  if (body.estimatedDeliveryDate !== undefined) {
    out.estimatedDeliveryDate = cleanText(body.estimatedDeliveryDate, 40);
  }
  if (body.deliveryNotes !== undefined) out.deliveryNotes = cleanText(body.deliveryNotes, 800);
  if (body.adminNotes !== undefined) out.adminNotes = cleanText(body.adminNotes, 1200);
  if (body.statusNote !== undefined) out.statusNote = cleanText(body.statusNote, 400);
  if (body.paymentReference !== undefined) out.paymentReference = cleanText(body.paymentReference, 140);
  if (body.confirmOfflineManualPayment !== undefined) {
    out.confirmOfflineManualPayment = Boolean(body.confirmOfflineManualPayment);
  }

  return out;
}

/**
 * Validate return/exchange request created by an authenticated customer.
 */
export function validateReturnPayload(body) {
  const orderId = cleanText(body?.orderId, 120);
  const item = cleanText(body?.item || body?.itemName, 200);
  const type = cleanText(body?.type || 'return', 20).toLowerCase() === 'exchange' ? 'exchange' : 'return';
  const reason = cleanText(body?.reason, 120);
  const notes = cleanText(body?.notes || body?.details, 1000);

  if (!orderId) throw new HttpError(400, 'MISSING_ORDER_ID', 'Order ID is required.');
  if (!reason) throw new HttpError(400, 'MISSING_REASON', 'Please select a return/exchange reason.');

  return { orderId, item, type, reason, notes };
}
