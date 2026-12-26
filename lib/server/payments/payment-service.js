/**
 * Core gateway-independent Payment Service (creation, idempotency, ownership checks,
 * and paginated admin payment management).
 */
import crypto from 'node:crypto';
import { HttpError } from '../auth-middleware.js';
import { CURRENCY, normalizeFulfilmentStatus, normalizePaymentStatus } from '../business-rules.js';
import { cleanText } from '../validators.js';
import { getPaymentProviderAdapter, getPaymentProviderStatus } from './payment-provider.js';
import { normalizePaymentRecord, normalizeRefundRecord, sanitizePaymentForCustomer } from './payment-repository.js';
import {
  fromPaise,
  isVerifiedCapturedPayment,
  normalizeGatewayPaymentStatus,
  toPaise
} from './payment-status.js';
import { normalizeReconciliationRecord } from './reconciliation-service.js';

function buildPaymentRequestHash({ orderId, amountPaise, paymentMethod }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ orderId, amountPaise, currency: CURRENCY, paymentMethod: paymentMethod || '' }))
    .digest('hex');
}

function validateIdempotencyKey(raw) {
  const key = cleanText(raw, 128);
  if (!key) {
    throw new HttpError(400, 'MISSING_IDEMPOTENCY_KEY', 'A valid idempotencyKey is required for payment creation.');
  }
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(key)) {
    throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Invalid idempotencyKey format (8-128 alphanumeric, dash, or underscore characters).');
  }
  return key;
}

/**
 * Create a durable payment record from verified server-side Firestore order total (INR / paise),
 * enforce ownership + idempotency, and report provider NOT_CONFIGURED cleanly when unavailable.
 */
export async function createCustomerPayment({ db, FieldValue, user, body, providerOverride = null }) {
  const orderId = cleanText(body?.orderId, 120);
  if (!orderId) {
    throw new HttpError(400, 'MISSING_ORDER_ID', 'Order ID is required.');
  }

  const idempotencyKey = validateIdempotencyKey(body?.idempotencyKey || body?.idempotency_key);
  const paymentMethod = cleanText(body?.paymentMethod, 60);
  if (paymentMethod && paymentMethod.toLowerCase() === 'cod') {
    throw new HttpError(400, 'COD_DISABLED', 'Cash on Delivery is disabled.');
  }

  const provider = getPaymentProviderAdapter('', providerOverride);
  const providerStatus = getPaymentProviderStatus(providerOverride);
  const nowIso = new Date().toISOString();

  const idemDocId = `${user.uid}_${idempotencyKey}`;
  const idemRef = db.collection('paymentIdempotencies').doc(idemDocId);
  const orderRef = db.collection('orders').doc(orderId);
  const paymentRef = db.collection('payments').doc();

  let txResult = null;

  await db.runTransaction(async tx => {
    // ── PHASE 1: ALL READS FIRST ──
    const [idemSnap, orderSnap] = await Promise.all([
      tx.get(idemRef),
      tx.get(orderRef)
    ]);

    if (!orderSnap.exists) {
      throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    }

    const order = orderSnap.data();
    const isOwner =
      order.customerUid === user.uid ||
      (!order.customerUid &&
        user.email &&
        user.email_verified === true &&
        (order.email || '').toLowerCase() === user.email.toLowerCase());

    if (!isOwner) {
      throw new HttpError(403, 'FORBIDDEN', 'You can only create payments for your own orders.');
    }

    const serverAmountInr = Number(order.totalAmount ?? order.amount ?? 0);
    const amountPaise = toPaise(serverAmountInr);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw new HttpError(400, 'INVALID_ORDER_AMOUNT', 'Order total is invalid for online payment.');
    }

    // Never trust client-supplied amount; explicitly reject tampering attempts if provided
    if (body?.amount !== undefined && body?.amount !== null && body?.amount !== '') {
      const clientPaise = toPaise(body.amount);
      if (clientPaise !== amountPaise) {
        throw new HttpError(
          400,
          'PAYMENT_AMOUNT_MISMATCH',
          'Submitted payment amount does not match the authoritative order total.'
        );
      }
    }

    const requestHash = buildPaymentRequestHash({ orderId, amountPaise, paymentMethod });

    if (idemSnap.exists) {
      const idemData = idemSnap.data() || {};
      if (idemData.requestHash && idemData.requestHash !== requestHash) {
        throw new HttpError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'This idempotencyKey was already used for a different payment payload.'
        );
      }
      if (idemData.paymentId) {
        const existingPaySnap = await tx.get(db.collection('payments').doc(idemData.paymentId));
        if (existingPaySnap.exists) {
          txResult = {
            deduplicated: true,
            payment: sanitizePaymentForCustomer(
              normalizePaymentRecord(existingPaySnap.id, existingPaySnap.data())
            )
          };
          return;
        }
      }
    }

    // Reject new payment creation if order is already cancelled or paid
    const orderFulfilment = normalizeFulfilmentStatus(order.fulfilmentStatus || order.status) || 'New Order';
    if (orderFulfilment === 'Cancelled') {
      throw new HttpError(409, 'ORDER_CANCELLED', 'Cancelled orders cannot accept new payments.');
    }
    const orderPaySt = normalizePaymentStatus(order.paymentStatus) || 'Pending';
    if (orderPaySt === 'Paid') {
      throw new HttpError(409, 'ORDER_ALREADY_PAID', 'Order is already paid.');
    }

    // Guard against duplicate active payment attempts for same order under distinct idempotency keys
    if (order.activePaymentId) {
      const activeSnap = await tx.get(db.collection('payments').doc(order.activePaymentId));
      if (activeSnap.exists) {
        const activeSt = activeSnap.data()?.paymentStatus;
        if (['CREATED', 'INITIATED', 'PENDING', 'SUCCESS'].includes(activeSt)) {
          throw new HttpError(
            409,
            'PAYMENT_ALREADY_EXISTS',
            'An active or completed payment record already exists for this order.'
          );
        }
      }
    }

    const paymentDoc = {
      paymentId: paymentRef.id,
      orderId,
      orderDisplayId: orderId.slice(-8).toUpperCase(),
      customerUid: user.uid,
      customerName: order.customerName || user.name || '',
      customerEmail: (order.email || user.email || '').toLowerCase(),
      amount: serverAmountInr,
      amountPaise,
      refundedAmountPaise: 0,
      currency: CURRENCY,
      provider: provider.isConfigured() ? provider.name : 'none',
      providerTransactionId: '',
      paymentMethod: paymentMethod || '',
      paymentStatus: 'CREATED',
      idempotencyKey,
      requestHash,
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso,
      initiatedAt: null,
      initiatedAtIso: null,
      verifiedAt: null,
      verifiedAtIso: null,
      failureReason: '',
      providerResponseReference: ''
    };

    // ── PHASE 2: ALL WRITES AFTER READS ──
    tx.set(idemRef, {
      uid: user.uid,
      orderId,
      paymentId: paymentRef.id,
      requestHash,
      createdAt: FieldValue.serverTimestamp()
    });
    tx.set(paymentRef, paymentDoc);
    tx.update(orderRef, {
      activePaymentId: paymentRef.id,
      paymentProvider: paymentDoc.provider,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    });

    txResult = {
      deduplicated: false,
      payment: sanitizePaymentForCustomer(normalizePaymentRecord(paymentRef.id, paymentDoc))
    };
  });

  // Never initiate or mark payment successful when no real gateway adapter is configured
  return {
    deduplicated: txResult.deduplicated,
    providerConfigured: provider.isConfigured(),
    providerStatus: providerStatus.status,
    message: providerStatus.message,
    payment: txResult.payment
  };
}

/**
 * Retrieve safe customer-owned payment details.
 */
export async function getCustomerPayment({ db, user, paymentId }) {
  const snap = await db.collection('payments').doc(paymentId).get();
  if (!snap.exists) {
    throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
  }
  const payment = normalizePaymentRecord(snap.id, snap.data());
  if (payment.customerUid !== user.uid) {
    throw new HttpError(403, 'FORBIDDEN', 'You do not have access to this payment record.');
  }
  return sanitizePaymentForCustomer(payment);
}

const MAX_PAYMENTS_SCAN = 1000;

function computePaymentSummaryMetrics(docs) {
  const statusCounts = {
    CREATED: 0,
    INITIATED: 0,
    PENDING: 0,
    SUCCESS: 0,
    RECONCILIATION_REQUIRED: 0,
    FAILED: 0,
    CANCELLED: 0,
    REFUND_PENDING: 0,
    PARTIALLY_REFUNDED: 0,
    REFUNDED: 0
  };
  let grossCapturedPaise = 0;
  let completedRefundedPaise = 0;
  let pendingRefundsPaise = 0;
  let reconciliationHeldPaise = 0;

  for (const doc of docs) {
    const raw = doc.data ? doc.data() : doc;
    const p = doc.data ? normalizePaymentRecord(doc.id, raw) : doc;
    statusCounts[p.paymentStatus] = (statusCounts[p.paymentStatus] || 0) + 1;

    if (isVerifiedCapturedPayment(p.paymentStatus, raw)) {
      grossCapturedPaise += p.amountPaise;
      const completed = Math.min(p.amountPaise, Math.max(0, p.refundedAmountPaise || 0));
      completedRefundedPaise += completed;
      pendingRefundsPaise += Math.max(0, p.pendingRefundsPaise || 0);

      if (
        p.paymentStatus === 'RECONCILIATION_REQUIRED' ||
        (p.reconciliationRequired &&
          ['RECONCILIATION_REQUIRED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED'].includes(p.paymentStatus))
      ) {
        reconciliationHeldPaise += Math.max(0, p.amountPaise - completed);
      }
    }
  }

  const netCollectedPaise = Math.max(0, grossCapturedPaise - completedRefundedPaise);
  return {
    totalPayments: docs.length,
    statusCounts,
    grossCapturedInr: fromPaise(grossCapturedPaise),
    completedRefundedInr: fromPaise(completedRefundedPaise),
    pendingRefundsInr: fromPaise(pendingRefundsPaise),
    reconciliationHeldInr: fromPaise(reconciliationHeldPaise),
    netCollectedInr: fromPaise(netCollectedPaise)
  };
}

/**
 * Admin paginated, filterable Payments dashboard query using bounded queries and
 * composite indexes when filtering by paymentStatus.
 */
export async function listAdminPayments({ db, queryParams = {} }) {
  const rawStatus = queryParams.paymentStatus ? String(queryParams.paymentStatus).trim().toUpperCase() : '';
  const filterStatus = rawStatus ? normalizeGatewayPaymentStatus(rawStatus) : null;

  if (rawStatus && !filterStatus) {
    const summarySnap = await db.collection('payments').orderBy('createdAt', 'desc').limit(MAX_PAYMENTS_SCAN).get();
    return {
      items: [],
      pagination: { page: 1, limit: 20, totalFiltered: 0, totalPages: 1, truncated: summarySnap.docs.length >= MAX_PAYMENTS_SCAN },
      summary: computePaymentSummaryMetrics(summarySnap.docs)
    };
  }

  const baseQuery = filterStatus
    ? db.collection('payments').where('paymentStatus', '==', filterStatus).orderBy('createdAt', 'desc').limit(MAX_PAYMENTS_SCAN)
    : db.collection('payments').orderBy('createdAt', 'desc').limit(MAX_PAYMENTS_SCAN);

  const [filteredSnap, summarySnap] = await Promise.all([
    baseQuery.get(),
    filterStatus && queryParams.skipSummary !== '1'
      ? db.collection('payments').orderBy('createdAt', 'desc').limit(MAX_PAYMENTS_SCAN).get()
      : Promise.resolve(null)
  ]);

  let filtered = filteredSnap.docs.map(d => normalizePaymentRecord(d.id, d.data()));
  const search = cleanText(queryParams.search, 120).toLowerCase();
  if (search) {
    filtered = filtered.filter(p =>
      p.paymentId.toLowerCase().includes(search) ||
      p.orderId.toLowerCase().includes(search) ||
      p.orderDisplayId.toLowerCase().includes(search) ||
      p.customerEmail.toLowerCase().includes(search) ||
      p.customerName.toLowerCase().includes(search) ||
      (p.providerTransactionId || '').toLowerCase().includes(search)
    );
  }

  if (queryParams.dateFrom) {
    const fromMs = Date.parse(queryParams.dateFrom);
    if (Number.isFinite(fromMs)) filtered = filtered.filter(p => p.createdAtMs >= fromMs);
  }
  if (queryParams.dateTo) {
    const toMs = Date.parse(queryParams.dateTo) + 86399999;
    if (Number.isFinite(toMs)) filtered = filtered.filter(p => p.createdAtMs <= toMs);
  }

  const page = Math.max(1, parseInt(queryParams.page || '1', 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(queryParams.limit || '20', 10) || 20));
  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / limit));
  const safePage = Math.min(page, totalPages);
  const items = filtered.slice((safePage - 1) * limit, safePage * limit).map(p => ({
    ...p,
    requestHash: undefined // internal hash not needed in UI table
  }));

  const summaryDocs = summarySnap ? summarySnap.docs : filteredSnap.docs;
  return {
    items,
    pagination: {
      page: safePage,
      limit,
      totalFiltered,
      totalPages,
      truncated: filteredSnap.docs.length >= MAX_PAYMENTS_SCAN
    },
    summary: computePaymentSummaryMetrics(summaryDocs)
  };
}

/**
 * Retrieve complete admin payment details alongside associated order & refunds.
 */
export async function getAdminPaymentDetail({ db, paymentId }) {
  const snap = await db.collection('payments').doc(paymentId).get();
  if (!snap.exists) {
    throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
  }
  const payment = normalizePaymentRecord(snap.id, snap.data());

  const [orderSnap, refundsSnap, recSnap] = await Promise.all([
    payment.orderId ? db.collection('orders').doc(payment.orderId).get() : Promise.resolve(null),
    db.collection('refunds').where('paymentId', '==', paymentId).get(),
    payment.reconciliationId
      ? db.collection('paymentReconciliations').doc(payment.reconciliationId).get()
      : Promise.resolve(null)
  ]);

  const refunds = refundsSnap.docs
    .map(d => normalizeRefundRecord(d.id, d.data()))
    .sort((a, b) => b.createdAtMs - a.createdAtMs);

  const orderSummary = orderSnap && orderSnap.exists
    ? {
        id: orderSnap.id,
        displayId: orderSnap.id.slice(-8).toUpperCase(),
        customerName: orderSnap.data().customerName || '',
        customerEmail: orderSnap.data().email || '',
        totalAmount: Number(orderSnap.data().totalAmount ?? orderSnap.data().amount ?? 0),
        fulfilmentStatus: normalizeFulfilmentStatus(orderSnap.data().fulfilmentStatus || orderSnap.data().status) || 'New Order',
        paymentStatus: normalizePaymentStatus(orderSnap.data().paymentStatus) || 'Pending'
      }
    : null;

  return {
    payment: { ...payment, requestHash: undefined },
    order: orderSummary,
    refunds,
    reconciliation: recSnap && recSnap.exists ? normalizeReconciliationRecord(recSnap.id, recSnap.data()) : null
  };
}
