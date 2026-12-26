/**
 * Late Successful Payment Reconciliation Service.
 * Detects gateway-verified payment-success events that arrive after normal order
 * settlement has become invalid (Cancelled order, released/inactive inventory reservation,
 * or terminal order state), records deterministic reconciliation cases in
 * `paymentReconciliations`, preserves verified transaction evidence without reactivating
 * cancelled orders or double-restoring stock, and supports audited admin review,
 * refund linkage, and manual resolution.
 */
import { HttpError } from '../auth-middleware.js';
import {
  CURRENCY,
  normalizeFulfilmentStatus,
  normalizePaymentStatus
} from '../business-rules.js';
import { writeAuditLog } from '../order-service.js';
import { cleanText } from '../validators.js';
import {
  normalizePaymentRecord,
  normalizeRefundRecord,
  sanitizeProviderReference
} from './payment-repository.js';
import {
  RECONCILIATION_STATUSES,
  fromPaise,
  normalizeReconciliationStatus,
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

export function buildReconciliationDocId(paymentId) {
  return `rec_${cleanText(paymentId, 120)}`;
}

/**
 * Inspect linked order document inside the settlement transaction and determine
 * whether normal order settlement is invalid (late successful payment scenario).
 * Returns null if normal settlement may proceed cleanly.
 */
export function detectLateSettlementConflict(orderData) {
  if (!orderData || typeof orderData !== 'object') {
    return {
      reason: 'ORDER_NOT_FOUND',
      reasonDetail: 'Associated order record no longer exists.',
      originalOrderStatus: 'Unknown',
      originalPaymentStatus: 'Pending'
    };
  }

  const fulfStatus =
    normalizeFulfilmentStatus(orderData.fulfilmentStatus || orderData.status) || 'New Order';
  const payStatus = normalizePaymentStatus(orderData.paymentStatus) || 'Pending';

  if (fulfStatus === 'Cancelled') {
    return {
      reason: orderData.inventoryReleasedAtIso
        ? 'ORDER_CANCELLED_AND_INVENTORY_RELEASED'
        : 'ORDER_CANCELLED',
      reasonDetail: orderData.inventoryReleasedAtIso
        ? 'Order was cancelled and its reserved inventory was already released prior to verified payment arrival.'
        : 'Order fulfilment status is already Cancelled prior to verified payment arrival.',
      originalOrderStatus: fulfStatus,
      originalPaymentStatus: payStatus
    };
  }

  if (orderData.inventoryReleasedAtIso || orderData.inventoryReleaseReason) {
    return {
      reason: 'INVENTORY_ALREADY_RELEASED',
      reasonDetail: 'Order inventory reservation was already released before gateway payment settlement.',
      originalOrderStatus: fulfStatus,
      originalPaymentStatus: payStatus
    };
  }

  if (orderData.paymentReservationExpiresAtIso && orderData.inventoryReserved === false) {
    return {
      reason: 'RESERVATION_NOT_ACTIVE',
      reasonDetail: 'Order no longer holds an active inventory reservation and cannot safely proceed to fulfilment.',
      originalOrderStatus: fulfStatus,
      originalPaymentStatus: payStatus
    };
  }

  if (['Returned', 'Return Requested'].includes(fulfStatus)) {
    return {
      reason: 'ORDER_TERMINAL_STATUS',
      reasonDetail: `Order is in terminal/return status "${fulfStatus}" and cannot be normally settled.`,
      originalOrderStatus: fulfStatus,
      originalPaymentStatus: payStatus
    };
  }

  return null;
}

export function normalizeReconciliationRecord(id, raw = {}) {
  const amountPaise = Number.isInteger(raw.amountPaise)
    ? raw.amountPaise
    : toPaise(raw.amount) ?? 0;

  return {
    reconciliationId: raw.reconciliationId || id,
    id,
    paymentId: raw.paymentId || '',
    orderId: raw.orderId || '',
    orderDisplayId:
      raw.orderDisplayId || (raw.orderId ? String(raw.orderId).slice(-8).toUpperCase() : ''),
    customerUid: raw.customerUid || null,
    customerEmail: raw.customerEmail || '',
    provider: raw.provider || 'none',
    providerTransactionId: raw.providerTransactionId || '',
    paymentMethod: raw.paymentMethod || '',
    amount: fromPaise(amountPaise),
    amountPaise,
    currency: raw.currency || CURRENCY,
    originalOrderStatus: raw.originalOrderStatus || 'Cancelled',
    originalPaymentStatus: raw.originalPaymentStatus || 'Pending',
    reason: raw.reason || '',
    reasonDetail: raw.reasonDetail || '',
    source: raw.source || 'webhook',
    webhookEventId: raw.webhookEventId || '',
    reconciliationStatus:
      normalizeReconciliationStatus(raw.reconciliationStatus) || 'PENDING_REVIEW',
    linkedRefundId: raw.linkedRefundId || null,
    resolutionType: raw.resolutionType || null,
    resolutionReference: raw.resolutionReference || '',
    resolutionNote: raw.resolutionNote || '',
    resolvedAtMs: toMillis(raw.resolvedAt),
    resolvedAtIso: toIso(raw.resolvedAt) || raw.resolvedAtIso || null,
    resolvedBy: raw.resolvedBy || null,
    adminNotes: raw.adminNotes || '',
    history: Array.isArray(raw.history) ? raw.history : [],
    verifiedAtMs: toMillis(raw.verifiedAt),
    verifiedAtIso: toIso(raw.verifiedAt) || raw.verifiedAtIso || null,
    createdAtMs: toMillis(raw.createdAt),
    createdAtIso: toIso(raw.createdAt) || raw.createdAtIso || null,
    updatedAtIso: toIso(raw.updatedAt) || raw.updatedAtIso || null
  };
}

/**
 * Shared transaction-safe reconciliation persistence called by BOTH
 * `verifyCustomerPayment` and `processProviderWebhook` when a cryptographically verified
 * payment success conflicts with a cancelled or inventory-released order.
 *
 * Precondition: `recSnap`, `paymentRef`, and `txnRef` must have already been read in `tx`.
 */
export function applyLateSettlementReconciliationInTx({
  tx,
  FieldValue,
  recRef,
  recSnap,
  paymentRef,
  curPayment,
  providerKey,
  providerTxnRef,
  providerTxnSnap = null,
  cleanTxnId,
  paymentMethod,
  providerReference,
  conflict,
  nowIso,
  source,
  webhookEventId = ''
}) {
  const alreadyRecorded = Boolean(recSnap && recSnap.exists);
  const recId = recRef.id;

  // Preserve original verified transaction data cleanly; never alter order fulfilmentStatus or Paid state
  const payPatch = {
    paymentStatus: 'RECONCILIATION_REQUIRED',
    gatewayPaymentVerified: true,
    reconciliationRequired: true,
    reconciliationId: recId,
    reconciliationReason: conflict.reason,
    providerTransactionId: cleanTxnId || curPayment.providerTransactionId,
    paymentMethod: cleanText(paymentMethod, 60) || curPayment.paymentMethod,
    verifiedAt: curPayment.verifiedAtIso ? curPayment.verifiedAtIso : FieldValue.serverTimestamp(),
    verifiedAtIso: curPayment.verifiedAtIso || nowIso,
    providerResponseReference:
      sanitizeProviderReference(providerReference) || curPayment.providerResponseReference,
    updatedAt: FieldValue.serverTimestamp(),
    updatedAtIso: nowIso
  };

  if (curPayment.paymentStatus !== 'RECONCILIATION_REQUIRED' || !alreadyRecorded) {
    tx.update(paymentRef, payPatch);
  }

  // Never overwrite an existing lock's createdAt timestamp or transfer another payment's lock
  if (providerTxnRef && cleanTxnId && (!providerTxnSnap || !providerTxnSnap.exists)) {
    tx.set(providerTxnRef, {
      provider: providerKey,
      providerTransactionId: cleanTxnId,
      paymentId: curPayment.paymentId,
      orderId: curPayment.orderId,
      reconciliationId: recId,
      createdAt: FieldValue.serverTimestamp()
    });
  }

  if (!alreadyRecorded) {
    const recDoc = {
      reconciliationId: recId,
      paymentId: curPayment.paymentId,
      orderId: curPayment.orderId,
      orderDisplayId: curPayment.orderDisplayId,
      customerUid: curPayment.customerUid || null,
      customerEmail: curPayment.customerEmail || '',
      provider: providerKey || curPayment.provider || 'none',
      providerTransactionId: cleanTxnId || curPayment.providerTransactionId || '',
      paymentMethod: payPatch.paymentMethod || '',
      amount: fromPaise(curPayment.amountPaise),
      amountPaise: curPayment.amountPaise,
      currency: curPayment.currency || CURRENCY,
      originalOrderStatus: conflict.originalOrderStatus,
      originalPaymentStatus: conflict.originalPaymentStatus,
      reason: conflict.reason,
      reasonDetail: conflict.reasonDetail,
      source: source || 'webhook',
      webhookEventId: cleanText(webhookEventId, 140),
      reconciliationStatus: 'PENDING_REVIEW',
      linkedRefundId: null,
      resolutionType: null,
      resolutionReference: '',
      resolutionNote: '',
      resolvedAt: null,
      resolvedAtIso: null,
      resolvedBy: null,
      adminNotes: '',
      history: [
        {
          action: 'RECONCILIATION_CREATED',
          status: 'PENDING_REVIEW',
          actorUid: 'system_gateway_verification',
          actorEmail: '',
          timestamp: nowIso,
          note: `${conflict.reason}: ${conflict.reasonDetail}`
        }
      ],
      verifiedAt: FieldValue.serverTimestamp(),
      verifiedAtIso: payPatch.verifiedAtIso,
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    };
    tx.set(recRef, recDoc);
    return {
      created: true,
      reconciliation: normalizeReconciliationRecord(recId, recDoc),
      paymentStatus: payPatch.paymentStatus
    };
  }

  return {
    created: false,
    reconciliation: normalizeReconciliationRecord(recSnap.id, recSnap.data()),
    paymentStatus: curPayment.paymentStatus
  };
}

const MAX_RECONCILIATIONS_SCAN = 1000;

function computeReconciliationSummaryMetrics(docs) {
  const statusCounts = {};
  for (const s of RECONCILIATION_STATUSES) statusCounts[s] = 0;
  let pendingAmountPaise = 0;

  for (const doc of docs) {
    const r = doc.data ? normalizeReconciliationRecord(doc.id, doc.data()) : doc;
    statusCounts[r.reconciliationStatus] = (statusCounts[r.reconciliationStatus] || 0) + 1;
    if (['PENDING_REVIEW', 'REFUND_PENDING'].includes(r.reconciliationStatus)) {
      pendingAmountPaise += r.amountPaise;
    }
  }

  return {
    totalReconciliations: docs.length,
    statusCounts,
    pendingAmountInr: fromPaise(pendingAmountPaise),
    pendingAmountPaise
  };
}

/**
 * Paginated, searchable, filterable Admin Reconciliation listing using bounded scans
 * and composite indexes when filtering by reconciliationStatus.
 */
export async function listAdminReconciliations({ db, queryParams = {} }) {
  const rawStatus = queryParams.reconciliationStatus
    ? String(queryParams.reconciliationStatus).trim().toUpperCase()
    : '';
  const filterStatus = rawStatus ? normalizeReconciliationStatus(rawStatus) : null;

  if (rawStatus && !filterStatus) {
    const sumSnap = await db.collection('paymentReconciliations').orderBy('createdAt', 'desc').limit(MAX_RECONCILIATIONS_SCAN).get();
    return {
      items: [],
      pagination: { page: 1, limit: 20, totalFiltered: 0, totalPages: 1, truncated: sumSnap.docs.length >= MAX_RECONCILIATIONS_SCAN },
      summary: computeReconciliationSummaryMetrics(sumSnap.docs)
    };
  }

  const baseQuery = filterStatus
    ? db
        .collection('paymentReconciliations')
        .where('reconciliationStatus', '==', filterStatus)
        .orderBy('createdAt', 'desc')
        .limit(MAX_RECONCILIATIONS_SCAN)
    : db
        .collection('paymentReconciliations')
        .orderBy('createdAt', 'desc')
        .limit(MAX_RECONCILIATIONS_SCAN);

  const [filteredSnap, summarySnap] = await Promise.all([
    baseQuery.get(),
    filterStatus && queryParams.skipSummary !== '1'
      ? db.collection('paymentReconciliations').orderBy('createdAt', 'desc').limit(MAX_RECONCILIATIONS_SCAN).get()
      : Promise.resolve(null)
  ]);

  let filtered = filteredSnap.docs.map(d => normalizeReconciliationRecord(d.id, d.data()));
  const search = cleanText(queryParams.search, 120).toLowerCase();
  if (search) {
    filtered = filtered.filter(
      r =>
        r.reconciliationId.toLowerCase().includes(search) ||
        r.paymentId.toLowerCase().includes(search) ||
        r.orderId.toLowerCase().includes(search) ||
        r.orderDisplayId.toLowerCase().includes(search) ||
        r.customerEmail.toLowerCase().includes(search) ||
        (r.providerTransactionId || '').toLowerCase().includes(search)
    );
  }

  if (queryParams.dateFrom) {
    const fromMs = Date.parse(queryParams.dateFrom);
    if (Number.isFinite(fromMs)) filtered = filtered.filter(r => r.createdAtMs >= fromMs);
  }
  if (queryParams.dateTo) {
    const toMs = Date.parse(queryParams.dateTo) + 86399999;
    if (Number.isFinite(toMs)) filtered = filtered.filter(r => r.createdAtMs <= toMs);
  }

  const page = Math.max(1, parseInt(queryParams.page || '1', 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(queryParams.limit || '20', 10) || 20));
  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / limit));
  const safePage = Math.min(page, totalPages);
  const items = filtered.slice((safePage - 1) * limit, safePage * limit);

  const summaryDocs = summarySnap ? summarySnap.docs : filteredSnap.docs;
  return {
    items,
    pagination: {
      page: safePage,
      limit,
      totalFiltered,
      totalPages,
      truncated: filteredSnap.docs.length >= MAX_RECONCILIATIONS_SCAN
    },
    summary: computeReconciliationSummaryMetrics(summaryDocs)
  };
}

/**
 * Retrieve complete admin reconciliation case alongside payment, order, and linked refunds.
 */
export async function getAdminReconciliationDetail({ db, FieldValue = null, adminUser = null, reconciliationId, recordReview = false }) {
  const recRef = db.collection('paymentReconciliations').doc(reconciliationId);
  let rec = null;

  if (recordReview && adminUser && FieldValue) {
    const nowIso = new Date().toISOString();
    await db.runTransaction(async tx => {
      const latestSnap = await tx.get(recRef);
      if (!latestSnap.exists) {
        throw new HttpError(404, 'RECONCILIATION_NOT_FOUND', 'Reconciliation record not found.');
      }
      const latestRaw = latestSnap.data();
      const latestRec = normalizeReconciliationRecord(latestSnap.id, latestRaw);
      const nextHistory = [
        ...latestRec.history,
        {
          action: 'RECONCILIATION_REVIEWED',
          status: latestRec.reconciliationStatus,
          actorUid: adminUser.uid,
          actorEmail: adminUser.email || '',
          timestamp: nowIso,
          note: 'Opened for admin review'
        }
      ];
      const patch = {
        history: nextHistory,
        updatedAt: FieldValue.serverTimestamp(),
        updatedAtIso: nowIso
      };
      tx.update(recRef, patch);
      rec = normalizeReconciliationRecord(latestSnap.id, { ...latestRaw, ...patch });
    });

    await writeAuditLog({
      db,
      FieldValue,
      adminUser,
      action: 'RECONCILIATION_REVIEWED',
      targetType: 'paymentReconciliations',
      targetId: reconciliationId,
      summary: { paymentId: rec.paymentId, orderId: rec.orderId, status: rec.reconciliationStatus }
    });
  } else {
    const snap = await recRef.get();
    if (!snap.exists) {
      throw new HttpError(404, 'RECONCILIATION_NOT_FOUND', 'Reconciliation record not found.');
    }
    rec = normalizeReconciliationRecord(snap.id, snap.data());
  }

  const [paySnap, orderSnap, refundsSnap] = await Promise.all([
    rec.paymentId ? db.collection('payments').doc(rec.paymentId).get() : Promise.resolve(null),
    rec.orderId ? db.collection('orders').doc(rec.orderId).get() : Promise.resolve(null),
    rec.paymentId ? db.collection('refunds').where('paymentId', '==', rec.paymentId).get() : Promise.resolve({ docs: [] })
  ]);

  return {
    reconciliation: rec,
    payment: paySnap && paySnap.exists
      ? { ...normalizePaymentRecord(paySnap.id, paySnap.data()), requestHash: undefined }
      : null,
    order: orderSnap && orderSnap.exists
      ? {
          id: orderSnap.id,
          displayId: orderSnap.id.slice(-8).toUpperCase(),
          customerName: orderSnap.data().customerName || '',
          customerEmail: orderSnap.data().email || '',
          totalAmount: Number(orderSnap.data().totalAmount ?? orderSnap.data().amount ?? 0),
          fulfilmentStatus:
            normalizeFulfilmentStatus(orderSnap.data().fulfilmentStatus || orderSnap.data().status) || 'Cancelled',
          paymentStatus: normalizePaymentStatus(orderSnap.data().paymentStatus) || 'Pending',
          inventoryReserved: Boolean(orderSnap.data().inventoryReserved),
          inventoryReleasedAtIso: orderSnap.data().inventoryReleasedAtIso || null,
          inventoryReleaseReason: orderSnap.data().inventoryReleaseReason || ''
        }
      : null,
    refunds: refundsSnap.docs
      .map(d => normalizeRefundRecord(d.id, d.data()))
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
  };
}

/**
 * Append internal admin notes to a reconciliation record with audit trail.
 */
export async function addReconciliationAdminNote({ db, FieldValue, adminUser, reconciliationId, body }) {
  const note = cleanText(body?.adminNotes ?? body?.note, 600);
  if (!note) {
    throw new HttpError(400, 'MISSING_ADMIN_NOTE', 'Administrative note text is required.');
  }

  const recRef = db.collection('paymentReconciliations').doc(reconciliationId);
  const nowIso = new Date().toISOString();
  let updated = null;

  await db.runTransaction(async tx => {
    const snap = await tx.get(recRef);
    if (!snap.exists) {
      throw new HttpError(404, 'RECONCILIATION_NOT_FOUND', 'Reconciliation record not found.');
    }
    const cur = normalizeReconciliationRecord(snap.id, snap.data());
    const history = [...cur.history, {
      action: 'ADMIN_NOTE_ADDED',
      status: cur.reconciliationStatus,
      actorUid: adminUser.uid,
      actorEmail: adminUser.email || '',
      timestamp: nowIso,
      note
    }];

    const patch = {
      adminNotes: note,
      history,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    };
    tx.update(recRef, patch);
    updated = normalizeReconciliationRecord(snap.id, { ...snap.data(), ...patch });
  });

  await writeAuditLog({
    db,
    FieldValue,
    adminUser,
    action: 'RECONCILIATION_NOTE_ADDED',
    targetType: 'paymentReconciliations',
    targetId: reconciliationId,
    summary: { paymentId: updated.paymentId, orderId: updated.orderId, note }
  });

  return updated;
}

/**
 * Manually resolve a reconciliation case without reactivating the cancelled order
 * and without inventing a refund/credit. Requires explicit confirmation & >=10 char reason.
 */
export async function resolveReconciliationManually({ db, FieldValue, adminUser, reconciliationId, body }) {
  if (body?.confirmManualResolution !== true) {
    throw new HttpError(
      400,
      'MANUAL_RESOLUTION_CONFIRMATION_REQUIRED',
      'Manual reconciliation resolution requires explicit confirmation (confirmManualResolution: true).'
    );
  }
  const reason = cleanText(body?.resolutionNote ?? body?.reason, 500);
  if (!reason || reason.length < 10) {
    throw new HttpError(
      400,
      'MISSING_RESOLUTION_REASON',
      'Manual resolution requires a meaningful explanation (at least 10 characters).'
    );
  }
  const resolutionReference = cleanText(body?.resolutionReference, 140);
  const adminNotes = cleanText(body?.adminNotes, 600);

  const recRef = db.collection('paymentReconciliations').doc(reconciliationId);
  const nowIso = new Date().toISOString();
  let updated = null;

  await db.runTransaction(async tx => {
    const snap = await tx.get(recRef);
    if (!snap.exists) {
      throw new HttpError(404, 'RECONCILIATION_NOT_FOUND', 'Reconciliation record not found.');
    }
    const raw = snap.data();
    const cur = normalizeReconciliationRecord(snap.id, raw);

    if (['REFUNDED', 'MANUALLY_RESOLVED'].includes(cur.reconciliationStatus)) {
      throw new HttpError(
        409,
        'RECONCILIATION_ALREADY_RESOLVED',
        `Reconciliation record is already resolved (${cur.reconciliationStatus}).`
      );
    }
    if (cur.reconciliationStatus === 'REFUND_PENDING') {
      throw new HttpError(
        409,
        'ACTIVE_REFUND_PENDING',
        'Complete or fail the pending linked refund before closing manually.'
      );
    }

    const history = [...cur.history, {
      action: 'MANUAL_RESOLUTION_COMPLETED',
      status: 'MANUALLY_RESOLVED',
      actorUid: adminUser.uid,
      actorEmail: adminUser.email || '',
      timestamp: nowIso,
      note: reason,
      reference: resolutionReference
    }];

    const patch = {
      reconciliationStatus: 'MANUALLY_RESOLVED',
      resolutionType: 'MANUAL_REVIEW_RESOLUTION',
      resolutionReference,
      resolutionNote: reason,
      adminNotes: adminNotes || cur.adminNotes,
      resolvedAt: FieldValue.serverTimestamp(),
      resolvedAtIso: nowIso,
      resolvedBy: { uid: adminUser.uid, email: adminUser.email || '' },
      history,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    };
    tx.update(recRef, patch);
    updated = normalizeReconciliationRecord(snap.id, { ...raw, ...patch });
  });

  await writeAuditLog({
    db,
    FieldValue,
    adminUser,
    action: 'RECONCILIATION_MANUALLY_RESOLVED',
    targetType: 'paymentReconciliations',
    targetId: reconciliationId,
    summary: {
      paymentId: updated.paymentId,
      orderId: updated.orderId,
      resolutionReference,
      reason
    }
  });

  return updated;
}
