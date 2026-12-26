/**
 * Admin Refund Record Management Service (full, partial, pending, completed, failed).
 * Strictly distinguishes manually recorded offline refunds from gateway refunds,
 * requires explicit confirmation + external reference before COMPLETED, enforces
 * mandatory idempotency + concurrency balance bounds, and logs immutable history.
 */
import crypto from 'node:crypto';
import { HttpError } from '../auth-middleware.js';
import { CURRENCY } from '../business-rules.js';
import { writeAuditLog } from '../order-service.js';
import { cleanText } from '../validators.js';
import { normalizePaymentRecord, normalizeRefundRecord } from './payment-repository.js';
import {
  fromPaise,
  isAllowedPaymentTransition,
  isAllowedRefundTransition,
  normalizeRefundStatus,
  toPaise
} from './payment-status.js';
import { buildReconciliationDocId } from './reconciliation-service.js';

function buildRefundHash({ paymentId, amountPaise, reason }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ paymentId, amountPaise, currency: CURRENCY, reason }))
    .digest('hex');
}

/**
 * Create a refund record (PENDING) bounded strictly by remaining refundable paise balance.
 */
export async function createAdminRefundRecord({ db, FieldValue, adminUser, body }) {
  const paymentId = cleanText(body?.paymentId, 120);
  const reason = cleanText(body?.reason, 400);
  const idempotencyKey = cleanText(body?.idempotencyKey || body?.idempotency_key, 128);

  if (!paymentId) throw new HttpError(400, 'MISSING_PAYMENT_ID', 'Payment ID is required.');
  if (!reason || reason.length < 4) {
    throw new HttpError(400, 'MISSING_REASON', 'Refund reason (at least 4 characters) is required.');
  }

  let amountPaise = null;
  if (body?.amountPaise !== undefined) {
    if (
      typeof body.amountPaise !== 'number' ||
      !Number.isSafeInteger(body.amountPaise) ||
      body.amountPaise <= 0
    ) {
      throw new HttpError(
        400,
        'INVALID_REFUND_AMOUNT',
        'Refund amountPaise must be a positive safe integer.'
      );
    }
    amountPaise = body.amountPaise;
  } else {
    if (typeof body?.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0) {
      throw new HttpError(
        400,
        'INVALID_REFUND_AMOUNT',
        'Refund amount must be a positive number.'
      );
    }
    const scaled = body.amount * 100;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
      throw new HttpError(
        400,
        'INVALID_REFUND_AMOUNT',
        'Refund amount cannot contain fractional sub-paise values.'
      );
    }
    amountPaise = Math.round(scaled);
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      throw new HttpError(400, 'INVALID_REFUND_AMOUNT', 'Refund amount must convert to a safe positive paise integer.');
    }
  }
  if (!idempotencyKey) {
    throw new HttpError(400, 'MISSING_IDEMPOTENCY_KEY', 'A valid idempotencyKey is required for refund creation.');
  }
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(idempotencyKey)) {
    throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Invalid refund idempotencyKey format (8-128 chars).');
  }

  const requestHash = buildRefundHash({ paymentId, amountPaise, reason });
  const paymentRef = db.collection('payments').doc(paymentId);
  const refundRef = db.collection('refunds').doc();
  const idemRef = db.collection('refundIdempotencies').doc(`${adminUser.uid}_${idempotencyKey}`);
  const nowIso = new Date().toISOString();

  let outcome = null;

  await db.runTransaction(async tx => {
    const idemSnap = await tx.get(idemRef);
    if (idemSnap.exists) {
      const idemData = idemSnap.data() || {};
      if (idemData.requestHash && idemData.requestHash !== requestHash) {
        throw new HttpError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'This refund idempotencyKey was already used for a different refund payload.'
        );
      }
      if (idemData.refundId) {
        const existingSnap = await tx.get(db.collection('refunds').doc(idemData.refundId));
        if (existingSnap.exists) {
          outcome = { deduplicated: true, refund: normalizeRefundRecord(existingSnap.id, existingSnap.data()) };
          return;
        }
      }
    }

    const paySnap = await tx.get(paymentRef);
    if (!paySnap.exists) {
      throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
    }
    const payment = normalizePaymentRecord(paySnap.id, paySnap.data());
    if (!['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUND_PENDING', 'RECONCILIATION_REQUIRED'].includes(payment.paymentStatus)) {
      throw new HttpError(
        409,
        'PAYMENT_NOT_REFUNDABLE',
        `Payments in status "${payment.paymentStatus}" cannot be refunded.`
      );
    }

    const rawPay = paySnap.data();
    const recTargetId = cleanText(body?.reconciliationId, 140) || rawPay.reconciliationId || buildReconciliationDocId(paymentId);
    const recRef = db.collection('paymentReconciliations').doc(recTargetId);

    const [orderSnap, recSnap] = await Promise.all([
      payment.orderId ? tx.get(db.collection('orders').doc(payment.orderId)) : Promise.resolve(null),
      tx.get(recRef)
    ]);
    if (orderSnap && !orderSnap.exists) {
      throw new HttpError(404, 'ORDER_NOT_FOUND', 'Associated order not found.');
    }

    let linkedRecId = '';
    if (recSnap.exists) {
      const recData = recSnap.data() || {};
      if (recData.paymentId && recData.paymentId !== paymentId) {
        throw new HttpError(400, 'RECONCILIATION_PAYMENT_MISMATCH', 'Reconciliation record does not belong to this payment.');
      }
      if (['REFUNDED', 'MANUALLY_RESOLVED'].includes(recData.reconciliationStatus)) {
        throw new HttpError(409, 'RECONCILIATION_ALREADY_RESOLVED', 'Reconciliation case is already resolved.');
      }
      if (recData.reconciliationStatus === 'REFUND_PENDING' && recData.linkedRefundId) {
        throw new HttpError(
          409,
          'RECONCILIATION_REFUND_ALREADY_PENDING',
          'A pending refund is already linked to this reconciliation case.'
        );
      }
      linkedRecId = recSnap.id;
    }

    const refundedPaise = Math.max(0, Number(rawPay.refundedAmountPaise || 0));
    const pendingPaise = Math.max(0, Number(rawPay.pendingRefundsPaise || 0));
    const remainingPaise = payment.amountPaise - refundedPaise - pendingPaise;

    if (amountPaise > remainingPaise) {
      throw new HttpError(
        400,
        'REFUND_EXCEEDS_REMAINING',
        `Requested refund exceeds remaining refundable balance (₹${fromPaise(Math.max(0, remainingPaise)).toLocaleString('en-IN')}).`
      );
    }

    if (!isAllowedPaymentTransition(payment.paymentStatus, 'REFUND_PENDING')) {
      throw new HttpError(
        409,
        'INVALID_PAYMENT_TRANSITION',
        `Cannot initiate refund from status "${payment.paymentStatus}".`
      );
    }

    const refundDoc = {
      refundId: refundRef.id,
      paymentId,
      orderId: payment.orderId,
      reconciliationId: linkedRecId,
      amount: fromPaise(amountPaise),
      amountPaise,
      currency: CURRENCY,
      reason,
      originalReason: reason,
      refundMode: 'MANUAL_OFFLINE_RECORD',
      processedOutsideGateway: true,
      refundStatus: 'PENDING',
      providerRefundReference: '',
      adminUid: adminUser.uid,
      adminEmail: adminUser.email || '',
      confirmedByUid: null,
      confirmedByEmail: null,
      confirmedAtIso: null,
      statusHistory: [
        {
          previousStatus: null,
          newStatus: 'PENDING',
          timestamp: nowIso,
          adminUid: adminUser.uid,
          adminEmail: adminUser.email || '',
          refundMode: 'MANUAL_OFFLINE_RECORD',
          reference: '',
          note: reason
        }
      ],
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso,
      processedAt: null,
      processedAtIso: null
    };

    tx.set(idemRef, { refundId: refundRef.id, paymentId, requestHash, createdAt: FieldValue.serverTimestamp() });
    tx.set(refundRef, refundDoc);
    tx.update(paymentRef, {
      pendingRefundsPaise: pendingPaise + amountPaise,
      paymentStatus: 'REFUND_PENDING',
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    });

    if (linkedRecId) {
      const recData = recSnap.data() || {};
      const recHist = Array.isArray(recData.history) ? [...recData.history] : [];
      recHist.push({
        action: 'RECONCILIATION_REFUND_LINKED',
        status: 'REFUND_PENDING',
        actorUid: adminUser.uid,
        actorEmail: adminUser.email || '',
        timestamp: nowIso,
        note: `Linked refund ${refundRef.id} (₹${fromPaise(amountPaise).toLocaleString('en-IN')}): ${reason}`
      });
      tx.update(recRef, {
        reconciliationStatus: 'REFUND_PENDING',
        resolutionType: 'REFUND',
        linkedRefundId: refundRef.id,
        history: recHist,
        updatedAt: FieldValue.serverTimestamp(),
        updatedAtIso: nowIso
      });
    }

    outcome = {
      deduplicated: false,
      linkedRecId,
      refund: normalizeRefundRecord(refundRef.id, refundDoc)
    };
  });

  if (!outcome.deduplicated) {
    await writeAuditLog({
      db,
      FieldValue,
      adminUser,
      action: 'REFUND_RECORD_CREATED',
      targetType: 'refunds',
      targetId: outcome.refund.refundId,
      summary: {
        paymentId,
        orderId: outcome.refund.orderId,
        reconciliationId: outcome.linkedRecId || '',
        amountInr: outcome.refund.amount,
        refundMode: 'MANUAL_OFFLINE_RECORD',
        reason
      }
    });
    if (outcome.linkedRecId) {
      await writeAuditLog({
        db,
        FieldValue,
        adminUser,
        action: 'RECONCILIATION_REFUND_LINKED',
        targetType: 'paymentReconciliations',
        targetId: outcome.linkedRecId,
        summary: {
          paymentId,
          orderId: outcome.refund.orderId,
          refundId: outcome.refund.refundId,
          amountInr: outcome.refund.amount
        }
      });
    }
  }

  return outcome;
}

/**
 * Update a refund record status (`PENDING` -> `COMPLETED` | `FAILED`).
 * Because no live payment gateway processes payouts automatically in Phase 3,
 * marking `COMPLETED` requires explicit `confirmManualRefund: true` AND a
 * meaningful external `providerRefundReference` (>= 4 chars). Preserves original
 * refund reason and appends an immutable statusHistory entry + adminAuditLogs.
 */
export async function updateAdminRefundStatus({ db, FieldValue, adminUser, refundId, body }) {
  const nextStatus = normalizeRefundStatus(body?.refundStatus);
  if (!nextStatus || !['COMPLETED', 'FAILED'].includes(nextStatus)) {
    throw new HttpError(400, 'INVALID_REFUND_STATUS', 'Refund status transition must be COMPLETED or FAILED.');
  }

  const providerRefundReference = cleanText(body?.providerRefundReference, 140);
  const confirmationNote = cleanText(body?.note, 300);

  if (nextStatus === 'COMPLETED') {
    if (body?.confirmManualRefund !== true) {
      throw new HttpError(
        400,
        'MANUAL_REFUND_CONFIRMATION_REQUIRED',
        'Manual refund completion requires explicit confirmation (confirmManualRefund: true) that funds were refunded outside the website.'
      );
    }
    if (!providerRefundReference || providerRefundReference.length < 4) {
      throw new HttpError(
        400,
        'MISSING_REFUND_REFERENCE',
        'A valid external refund transaction/reference number (at least 4 characters) is required before marking COMPLETED.'
      );
    }
  }

  const refundRef = db.collection('refunds').doc(refundId);
  const nowIso = new Date().toISOString();
  let updatedRefund = null;
  let paymentIdForAudit = '';
  let recAuditUpdate = null;

  await db.runTransaction(async tx => {
    const rSnap = await tx.get(refundRef);
    if (!rSnap.exists) throw new HttpError(404, 'REFUND_NOT_FOUND', 'Refund record not found.');
    const rawRefund = rSnap.data();
    const curRefund = normalizeRefundRecord(rSnap.id, rawRefund);

    if (curRefund.refundStatus !== 'PENDING' || !isAllowedRefundTransition(curRefund.refundStatus, nextStatus)) {
      throw new HttpError(
        409,
        'INVALID_REFUND_TRANSITION',
        `Cannot transition refund from "${curRefund.refundStatus}" to "${nextStatus}".`
      );
    }

    const paymentRef = db.collection('payments').doc(curRefund.paymentId);
    const pSnap = await tx.get(paymentRef);
    if (!pSnap.exists) throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Associated payment not found.');
    const rawPay = pSnap.data();
    const curPay = normalizePaymentRecord(pSnap.id, rawPay);
    paymentIdForAudit = curPay.paymentId;

    const orderRef = curPay.orderId ? db.collection('orders').doc(curPay.orderId) : null;
    const recIdTarget = rawRefund.reconciliationId || rawPay.reconciliationId || buildReconciliationDocId(curPay.paymentId);
    const recRef = db.collection('paymentReconciliations').doc(recIdTarget);
    const [oSnap, recSnap] = await Promise.all([
      orderRef ? tx.get(orderRef) : Promise.resolve(null),
      tx.get(recRef)
    ]);

    const currentPending = Math.max(0, Number(rawPay.pendingRefundsPaise || 0));
    const currentRefunded = Math.max(0, Number(rawPay.refundedAmountPaise || 0));
    const nextPending = Math.max(0, currentPending - curRefund.amountPaise);
    const nextRefunded = nextStatus === 'COMPLETED'
      ? currentRefunded + curRefund.amountPaise
      : currentRefunded;

    if (nextStatus === 'COMPLETED' && nextRefunded > curPay.amountPaise) {
      throw new HttpError(
        409,
        'REFUND_EXCEEDS_REMAINING',
        'Completed refunds cannot exceed the captured payment amount.'
      );
    }

    const isReconciliationPayment = Boolean(
      rawPay.reconciliationRequired || rawPay.reconciliationId || (recSnap && recSnap.exists)
    );

    let nextPayStatus;
    if (nextPending > 0) {
      nextPayStatus = 'REFUND_PENDING';
    } else if (nextRefunded >= curPay.amountPaise) {
      nextPayStatus = 'REFUNDED';
    } else if (nextRefunded > 0) {
      nextPayStatus = 'PARTIALLY_REFUNDED';
    } else {
      nextPayStatus = isReconciliationPayment ? 'RECONCILIATION_REQUIRED' : 'SUCCESS';
    }

    const history = Array.isArray(rawRefund.statusHistory) ? [...rawRefund.statusHistory] : [];
    history.push({
      previousStatus: curRefund.refundStatus,
      newStatus: nextStatus,
      timestamp: nowIso,
      adminUid: adminUser.uid,
      adminEmail: adminUser.email || '',
      refundMode: 'MANUAL_OFFLINE_RECORD',
      reference: providerRefundReference || curRefund.providerRefundReference || '',
      note: confirmationNote || (nextStatus === 'COMPLETED' ? 'Manually confirmed offline refund processed outside website' : 'Marked FAILED by admin')
    });

    const patch = {
      refundStatus: nextStatus,
      refundMode: rawRefund.refundMode || 'MANUAL_OFFLINE_RECORD',
      processedOutsideGateway: true,
      // Explicitly preserve original refund reason
      reason: rawRefund.originalReason || rawRefund.reason || curRefund.reason,
      providerRefundReference: providerRefundReference || curRefund.providerRefundReference,
      confirmedByUid: adminUser.uid,
      confirmedByEmail: adminUser.email || '',
      confirmedAtIso: nowIso,
      manualConfirmationNote: confirmationNote,
      statusHistory: history,
      processedAt: FieldValue.serverTimestamp(),
      processedAtIso: nowIso,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    };

    tx.update(refundRef, patch);

    tx.update(paymentRef, {
      pendingRefundsPaise: nextPending,
      refundedAmountPaise: nextRefunded,
      paymentStatus: nextPayStatus,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    });

    if (oSnap && oSnap.exists && nextPayStatus === 'REFUNDED') {
      tx.update(orderRef, {
        paymentStatus: 'Refunded',
        updatedAt: FieldValue.serverTimestamp(),
        updatedAtIso: nowIso
      });
    }

    if (recSnap && recSnap.exists) {
      const recRaw = recSnap.data() || {};
      const recHist = Array.isArray(recRaw.history) ? [...recRaw.history] : [];
      if (nextStatus === 'COMPLETED' && nextPayStatus === 'REFUNDED') {
        recHist.push({
          action: 'RECONCILIATION_REFUND_COMPLETED',
          status: 'REFUNDED',
          actorUid: adminUser.uid,
          actorEmail: adminUser.email || '',
          timestamp: nowIso,
          reference: providerRefundReference || '',
          note: confirmationNote || `Linked manual refund ${refundId} completed`
        });
        tx.update(recRef, {
          reconciliationStatus: 'REFUNDED',
          resolutionType: 'REFUND',
          resolutionReference: providerRefundReference || recRaw.resolutionReference || '',
          resolvedAt: FieldValue.serverTimestamp(),
          resolvedAtIso: nowIso,
          resolvedBy: { uid: adminUser.uid, email: adminUser.email || '' },
          history: recHist,
          updatedAt: FieldValue.serverTimestamp(),
          updatedAtIso: nowIso
        });
        recAuditUpdate = { action: 'RECONCILIATION_REFUND_COMPLETED', recId: recSnap.id, status: 'REFUNDED' };
      } else if (nextStatus === 'COMPLETED' && nextPayStatus === 'PARTIALLY_REFUNDED') {
        recHist.push({
          action: 'PARTIAL_REFUND_COMPLETED',
          status: 'PENDING_REVIEW',
          actorUid: adminUser.uid,
          actorEmail: adminUser.email || '',
          timestamp: nowIso,
          reference: providerRefundReference || '',
          note: `Partial refund ${refundId} completed; remaining balance awaits resolution`
        });
        tx.update(recRef, {
          reconciliationStatus: 'PENDING_REVIEW',
          linkedRefundId: null,
          resolutionReference: providerRefundReference || recRaw.resolutionReference || '',
          history: recHist,
          updatedAt: FieldValue.serverTimestamp(),
          updatedAtIso: nowIso
        });
      } else if (nextStatus === 'FAILED') {
        recHist.push({
          action: 'RECONCILIATION_REFUND_FAILED',
          status: 'PENDING_REVIEW',
          actorUid: adminUser.uid,
          actorEmail: adminUser.email || '',
          timestamp: nowIso,
          note: confirmationNote || `Linked refund ${refundId} marked FAILED`
        });
        tx.update(recRef, {
          reconciliationStatus: 'PENDING_REVIEW',
          linkedRefundId: null,
          history: recHist,
          updatedAt: FieldValue.serverTimestamp(),
          updatedAtIso: nowIso
        });
        recAuditUpdate = { action: 'RECONCILIATION_REFUND_FAILED', recId: recSnap.id, status: 'PENDING_REVIEW' };
      }
    }

    updatedRefund = normalizeRefundRecord(refundId, {
      ...rawRefund,
      ...patch
    });
  });

  await writeAuditLog({
    db,
    FieldValue,
    adminUser,
    action: nextStatus === 'COMPLETED' ? 'ADMIN_REFUND_MANUAL_COMPLETED' : 'ADMIN_REFUND_MARKED_FAILED',
    targetType: 'refunds',
    targetId: refundId,
    summary: {
      paymentId: paymentIdForAudit,
      refundStatus: nextStatus,
      refundMode: 'MANUAL_OFFLINE_RECORD',
      providerRefundReference
    }
  });
  if (recAuditUpdate) {
    await writeAuditLog({
      db,
      FieldValue,
      adminUser,
      action: recAuditUpdate.action,
      targetType: 'paymentReconciliations',
      targetId: recAuditUpdate.recId,
      summary: {
        paymentId: paymentIdForAudit,
        refundId,
        reconciliationStatus: recAuditUpdate.status,
        providerRefundReference
      }
    });
  }

  return updatedRefund;
}
