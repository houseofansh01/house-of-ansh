/**
 * Gateway-independent Payment & Refund status machines, integer paise currency helpers,
 * and strict order-payment status synchronization helpers (kept separate from fulfilment).
 */

export const PAYMENT_GATEWAY_STATUSES = Object.freeze([
  'CREATED',
  'INITIATED',
  'PENDING',
  'SUCCESS',
  'RECONCILIATION_REQUIRED',
  'FAILED',
  'CANCELLED',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED'
]);

export const RECONCILIATION_STATUSES = Object.freeze([
  'PENDING_REVIEW',
  'REFUND_PENDING',
  'REFUNDED',
  'MANUALLY_RESOLVED'
]);

export const RECONCILIATION_RESOLUTION_TYPES = Object.freeze([
  'REFUND',
  'MANUAL_REVIEW_RESOLUTION'
]);

export const REFUND_STATUSES = Object.freeze([
  'PENDING',
  'COMPLETED',
  'FAILED'
]);

export const VERIFIED_CAPTURED_STATUSES = Object.freeze([
  'SUCCESS',
  'RECONCILIATION_REQUIRED',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED'
]);

/**
 * Determine whether a payment record represents genuinely verified gateway-captured funds,
 * staying backward-compatible with legacy SUCCESS/refunded records without ever flagging
 * unverified CREATED/INITIATED/PENDING/FAILED records as verified.
 */
export function isVerifiedCapturedPayment(status, rawPayment = {}) {
  const st = String(status || rawPayment?.paymentStatus || '').trim().toUpperCase();
  if (['SUCCESS', 'RECONCILIATION_REQUIRED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(st)) {
    return true;
  }
  if (st === 'REFUND_PENDING') {
    return Boolean(
      rawPayment?.gatewayPaymentVerified === true ||
        rawPayment?.reconciliationRequired === true ||
        rawPayment?.verifiedAtIso ||
        rawPayment?.verifiedAt ||
        rawPayment?.providerTransactionId ||
        Number(rawPayment?.refundedAmountPaise || 0) > 0
    );
  }
  return false;
}

/**
 * Explicit server-enforced payment state transitions.
 * Terminal failure/cancellation states cannot jump straight to SUCCESS without a new attempt.
 * Refunds only originate from settled/partially-refunded/reconciliation-required payments.
 */
export const ALLOWED_PAYMENT_TRANSITIONS = Object.freeze({
  CREATED: Object.freeze(['INITIATED', 'PENDING', 'RECONCILIATION_REQUIRED', 'FAILED', 'CANCELLED']),
  INITIATED: Object.freeze(['PENDING', 'SUCCESS', 'RECONCILIATION_REQUIRED', 'FAILED', 'CANCELLED']),
  PENDING: Object.freeze(['SUCCESS', 'RECONCILIATION_REQUIRED', 'FAILED', 'CANCELLED']),
  SUCCESS: Object.freeze(['REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED']),
  RECONCILIATION_REQUIRED: Object.freeze(['REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED']),
  FAILED: Object.freeze([]),
  CANCELLED: Object.freeze([]),
  REFUND_PENDING: Object.freeze(['PARTIALLY_REFUNDED', 'REFUNDED', 'SUCCESS', 'RECONCILIATION_REQUIRED']),
  PARTIALLY_REFUNDED: Object.freeze(['REFUND_PENDING', 'REFUNDED']),
  REFUNDED: Object.freeze([])
});

export const ALLOWED_REFUND_TRANSITIONS = Object.freeze({
  PENDING: Object.freeze(['COMPLETED', 'FAILED']),
  COMPLETED: Object.freeze([]),
  FAILED: Object.freeze([])
});

export function normalizeGatewayPaymentStatus(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return PAYMENT_GATEWAY_STATUSES.includes(upper) ? upper : null;
}

export function normalizeRefundStatus(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return REFUND_STATUSES.includes(upper) ? upper : null;
}

export function normalizeReconciliationStatus(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return RECONCILIATION_STATUSES.includes(upper) ? upper : null;
}

export function isAllowedPaymentTransition(fromStatus, toStatus) {
  if (!fromStatus || !toStatus) return false;
  if (fromStatus === toStatus) return true;
  const allowed = ALLOWED_PAYMENT_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

export function isAllowedRefundTransition(fromStatus, toStatus) {
  if (!fromStatus || !toStatus) return false;
  if (fromStatus === toStatus) return true;
  const allowed = ALLOWED_REFUND_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

/**
 * Convert INR number to integer paise cleanly (e.g. 2999 -> 299900).
 */
export function toPaise(amountInr) {
  const num = Number(amountInr);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

/**
 * Convert integer paise back to rounded INR amount.
 */
export function fromPaise(amountPaise) {
  const num = Number(amountPaise);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num) / 100;
}

/**
 * Map gateway payment status to Order `paymentStatus` summary label.
 * Completely independent from Order fulfilment status.
 */
export function mapPaymentStatusToOrderPaymentStatus(gatewayStatus) {
  if (gatewayStatus === 'SUCCESS') return 'Paid';
  if (gatewayStatus === 'FAILED') return 'Failed';
  if (gatewayStatus === 'REFUNDED') return 'Refunded';
  return 'Pending';
}
