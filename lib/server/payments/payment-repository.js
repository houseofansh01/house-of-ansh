/**
 * Firestore repository for `payments`, `paymentWebhookEvents`, and `refunds` collections.
 * Sanitizes stored & returned records so sensitive credentials (card numbers, CVV,
 * UPI PINs, unrestricted raw provider payloads) are never persisted or exposed.
 */
import {
  fromPaise,
  isVerifiedCapturedPayment,
  normalizeGatewayPaymentStatus,
  normalizeRefundStatus,
  toPaise
} from './payment-status.js';

function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toIso(ts) {
  const ms = toMillis(ts);
  return ms ? new Date(ms).toISOString() : null;
}

/**
 * Build a minimal non-sensitive reference summary if any provider response metadata exists.
 * Never persists raw payloads, card numbers, CVVs, or UPI PINs.
 */
export function sanitizeProviderReference(refValue) {
  if (!refValue) return '';
  if (typeof refValue === 'string') return refValue.trim().slice(0, 140);
  if (typeof refValue === 'object') {
    const safeKeys = ['referenceId', 'mihpayid', 'bankRefNum', 'status', 'mode', 'txnid'];
    const parts = [];
    for (const k of safeKeys) {
      if (refValue[k] !== undefined && refValue[k] !== null) {
        parts.push(`${k}:${String(refValue[k]).trim().slice(0, 40)}`);
      }
    }
    return parts.join('|').slice(0, 180);
  }
  return '';
}

export function normalizePaymentRecord(id, raw = {}) {
  const amountPaise = Number.isInteger(raw.amountPaise)
    ? raw.amountPaise
    : toPaise(raw.amount) ?? 0;
  const refundedAmountPaise = Number.isInteger(raw.refundedAmountPaise)
    ? Math.max(0, raw.refundedAmountPaise)
    : 0;
  const pendingRefundsPaise = Number.isInteger(raw.pendingRefundsPaise)
    ? Math.max(0, raw.pendingRefundsPaise)
    : 0;
  const paymentStatus = normalizeGatewayPaymentStatus(raw.paymentStatus) || 'CREATED';

  return {
    paymentId: raw.paymentId || id,
    id,
    orderId: raw.orderId || '',
    orderDisplayId: raw.orderDisplayId || (raw.orderId ? raw.orderId.slice(-8).toUpperCase() : ''),
    customerUid: raw.customerUid || null,
    customerName: raw.customerName || '',
    customerEmail: raw.customerEmail || '',
    amount: fromPaise(amountPaise),
    amountPaise,
    refundedAmount: fromPaise(refundedAmountPaise),
    refundedAmountPaise,
    pendingRefunds: fromPaise(pendingRefundsPaise),
    pendingRefundsPaise,
    currency: raw.currency || 'INR',
    provider: raw.provider || 'none',
    providerTransactionId: raw.providerTransactionId || '',
    paymentMethod: raw.paymentMethod || '',
    paymentStatus,
    idempotencyKey: raw.idempotencyKey || '',
    requestHash: raw.requestHash || '',
    createdAtMs: toMillis(raw.createdAt),
    createdAtIso: toIso(raw.createdAt) || raw.createdAtIso || null,
    updatedAtIso: toIso(raw.updatedAt) || raw.updatedAtIso || null,
    initiatedAtIso: toIso(raw.initiatedAt) || raw.initiatedAtIso || null,
    verifiedAtIso: toIso(raw.verifiedAt) || raw.verifiedAtIso || null,
    failureReason: raw.failureReason || '',
    gatewayPaymentVerified: isVerifiedCapturedPayment(paymentStatus, raw),
    reconciliationRequired: Boolean(raw.reconciliationRequired || paymentStatus === 'RECONCILIATION_REQUIRED'),
    reconciliationId: raw.reconciliationId || '',
    reconciliationReason: raw.reconciliationReason || '',
    providerResponseReference: sanitizeProviderReference(raw.providerResponseReference)
  };
}

export function sanitizePaymentForCustomer(normalized) {
  return {
    paymentId: normalized.paymentId,
    orderId: normalized.orderId,
    orderDisplayId: normalized.orderDisplayId,
    amount: normalized.amount,
    amountPaise: normalized.amountPaise,
    refundedAmount: normalized.refundedAmount,
    currency: normalized.currency,
    provider: normalized.provider,
    providerTransactionId: normalized.providerTransactionId,
    paymentMethod: normalized.paymentMethod,
    paymentStatus: normalized.paymentStatus,
    reconciliationRequired: Boolean(normalized.reconciliationRequired),
    reconciliationId: normalized.reconciliationId || '',
    createdAtIso: normalized.createdAtIso,
    initiatedAtIso: normalized.initiatedAtIso,
    verifiedAtIso: normalized.verifiedAtIso,
    failureReason: normalized.failureReason,
    providerResponseReference: normalized.providerResponseReference
  };
}

export function normalizeRefundRecord(id, raw = {}) {
  const amountPaise = Number.isInteger(raw.amountPaise)
    ? raw.amountPaise
    : toPaise(raw.amount) ?? 0;
  return {
    refundId: raw.refundId || id,
    id,
    paymentId: raw.paymentId || '',
    orderId: raw.orderId || '',
    amount: fromPaise(amountPaise),
    amountPaise,
    currency: raw.currency || 'INR',
    reason: raw.reason || '',
    originalReason: raw.originalReason || raw.reason || '',
    refundMode: raw.refundMode || 'MANUAL_OFFLINE_RECORD',
    processedOutsideGateway: raw.processedOutsideGateway !== false,
    refundStatus: normalizeRefundStatus(raw.refundStatus) || 'PENDING',
    reconciliationId: raw.reconciliationId || '',
    providerRefundReference: raw.providerRefundReference || '',
    adminUid: raw.adminUid || '',
    adminEmail: raw.adminEmail || '',
    confirmedByUid: raw.confirmedByUid || '',
    confirmedByEmail: raw.confirmedByEmail || '',
    confirmedAtIso: toIso(raw.confirmedAt) || raw.confirmedAtIso || null,
    statusHistory: Array.isArray(raw.statusHistory) ? raw.statusHistory : [],
    createdAtMs: toMillis(raw.createdAt),
    createdAtIso: toIso(raw.createdAt) || raw.createdAtIso || null,
    updatedAtIso: toIso(raw.updatedAt) || raw.updatedAtIso || null,
    processedAtIso: toIso(raw.processedAt) || raw.processedAtIso || null
  };
}
