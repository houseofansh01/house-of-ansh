/**
 * Server-side Payment Verification Service.
 * Never trusts browser-submitted success assertions (`status: 'SUCCESS'`, `paid: true`).
 * Rejects verification cleanly while no gateway adapter is configured.
 */
import { HttpError } from '../auth-middleware.js';
import { writeAuditLog } from '../order-service.js';
import { cleanText } from '../validators.js';
import { getPaymentProviderAdapter } from './payment-provider.js';
import { normalizePaymentRecord, sanitizePaymentForCustomer, sanitizeProviderReference } from './payment-repository.js';
import {
  isAllowedPaymentTransition,
  mapPaymentStatusToOrderPaymentStatus,
  toPaise
} from './payment-status.js';
import {
  applyLateSettlementReconciliationInTx,
  buildReconciliationDocId,
  detectLateSettlementConflict
} from './reconciliation-service.js';

export async function verifyCustomerPayment({
  db,
  FieldValue,
  user,
  body,
  providerOverride = null
}) {
  const paymentId = cleanText(body?.paymentId, 120);
  if (!paymentId) {
    throw new HttpError(400, 'MISSING_PAYMENT_ID', 'Payment ID is required.');
  }

  const provider = getPaymentProviderAdapter(body?.provider || '', providerOverride);

  // Strict guard: NEVER accept browser success claims when no real provider adapter is configured
  if (!provider.isConfigured()) {
    throw new HttpError(
      503,
      'PAYMENT_PROVIDER_NOT_CONFIGURED',
      'Online payments are temporarily unavailable. Server-side verification requires a configured payment provider.'
    );
  }

  const paymentRef = db.collection('payments').doc(paymentId);
  const preSnap = await paymentRef.get();
  if (!preSnap.exists) {
    throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
  }

  const prePayment = normalizePaymentRecord(preSnap.id, preSnap.data());
  if (prePayment.customerUid !== user.uid) {
    throw new HttpError(403, 'FORBIDDEN', 'You can only verify your own payments.');
  }

  // External / cryptographic signature verification happens strictly before trusting callback or reading state
  const verified = await provider.verifyCallback({ payment: prePayment, payload: body });
  if (!verified || verified.verified !== true) {
    throw new HttpError(
      400,
      'PAYMENT_VERIFICATION_FAILED',
      verified?.failureReason || 'Payment signature verification failed.'
    );
  }

  const verifiedPaise = Number.isInteger(verified.amountPaise)
    ? verified.amountPaise
    : toPaise(verified.amount);
  if (verifiedPaise !== prePayment.amountPaise) {
    throw new HttpError(
      400,
      'PAYMENT_AMOUNT_MISMATCH',
      'Verified gateway amount does not match expected payment amount.'
    );
  }
  if (verified.currency && String(verified.currency).trim().toUpperCase() !== prePayment.currency) {
    throw new HttpError(
      400,
      'PAYMENT_CURRENCY_MISMATCH',
      'Verified gateway currency does not match expected INR currency.'
    );
  }
  if (verified.orderId && String(verified.orderId).trim() !== prePayment.orderId) {
    throw new HttpError(
      400,
      'PAYMENT_ORDER_MISMATCH',
      'Verified gateway response references an unrelated order.'
    );
  }

  const targetStatus = verified.status === 'FAILED' ? 'FAILED' : 'SUCCESS';
  const cleanTxnId = cleanText(verified.providerTransactionId, 120);
  const providerKey = String(verified.provider || provider.name || 'provider').trim().toLowerCase();
  const providerTxnRef = cleanTxnId
    ? db.collection('providerTransactions').doc(`${providerKey}_${cleanTxnId}`)
    : null;
  const recRef = db.collection('paymentReconciliations').doc(buildReconciliationDocId(prePayment.paymentId));
  const nowIso = new Date().toISOString();
  let updated = null;
  let deduplicated = false;
  let reconciliationOutcome = null;

  await db.runTransaction(async tx => {
    const [pSnap, oSnap, txnSnap, recSnap] = await Promise.all([
      tx.get(paymentRef),
      prePayment.orderId ? tx.get(db.collection('orders').doc(prePayment.orderId)) : Promise.resolve(null),
      providerTxnRef ? tx.get(providerTxnRef) : Promise.resolve(null),
      tx.get(recRef)
    ]);
    if (!pSnap.exists) throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
    const cur = normalizePaymentRecord(pSnap.id, pSnap.data());
    if (txnSnap && txnSnap.exists && txnSnap.data()?.paymentId !== cur.paymentId) {
      throw new HttpError(
        409,
        'PROVIDER_TXN_ALREADY_USED',
        'Provider transaction reference is already bound to another payment record.'
      );
    }

    const alreadyVerified =
      targetStatus === 'SUCCESS' &&
      ['SUCCESS', 'RECONCILIATION_REQUIRED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(
        cur.paymentStatus
      ) &&
      (cur.gatewayPaymentVerified || Boolean(cur.verifiedAtIso) || Boolean(cur.providerTransactionId));

    if (alreadyVerified) {
      if (cur.providerTransactionId && cleanTxnId !== cur.providerTransactionId) {
        throw new HttpError(
          409,
          'PROVIDER_TXN_MISMATCH',
          'Incoming provider transaction ID does not match the previously verified transaction for this payment.'
        );
      }
      deduplicated = true;
      updated = cur;
      if (cur.reconciliationRequired || recSnap.exists) {
        reconciliationOutcome = {
          created: false,
          conflict: { reason: cur.reconciliationReason || 'ORDER_CANCELLED' },
          recId: recSnap.exists ? recSnap.id : cur.reconciliationId || buildReconciliationDocId(cur.paymentId)
        };
      }
      return;
    }

    if (targetStatus === 'SUCCESS') {
      const conflict = detectLateSettlementConflict(oSnap && oSnap.exists ? oSnap.data() : null);
      if (conflict) {
        if (!isAllowedPaymentTransition(cur.paymentStatus, 'RECONCILIATION_REQUIRED')) {
          throw new HttpError(
            409,
            'INVALID_PAYMENT_TRANSITION',
            `Cannot record late settlement reconciliation from ${cur.paymentStatus}.`
          );
        }
        const recRes = applyLateSettlementReconciliationInTx({
          tx,
          FieldValue,
          recRef,
          recSnap,
          paymentRef,
          curPayment: cur,
          providerKey,
          providerTxnRef,
          providerTxnSnap: txnSnap,
          cleanTxnId,
          paymentMethod: verified.paymentMethod,
          providerReference: verified.reference,
          conflict,
          nowIso,
          source: 'verify_callback'
        });
        reconciliationOutcome = {
          created: recRes.created,
          conflict,
          recId: recRes.reconciliation.reconciliationId,
          orderId: cur.orderId,
          amountPaise: cur.amountPaise
        };
        updated = normalizePaymentRecord(pSnap.id, {
          ...pSnap.data(),
          paymentStatus: 'RECONCILIATION_REQUIRED',
          gatewayPaymentVerified: true,
          reconciliationRequired: true,
          reconciliationId: recRes.reconciliation.reconciliationId,
          reconciliationReason: conflict.reason,
          providerTransactionId: cleanTxnId || cur.providerTransactionId,
          verifiedAtIso: nowIso
        });
        return;
      }
    }

    if (!isAllowedPaymentTransition(cur.paymentStatus, targetStatus)) {
      throw new HttpError(
        409,
        'INVALID_PAYMENT_TRANSITION',
        `Cannot transition payment from ${cur.paymentStatus} to ${targetStatus}.`
      );
    }

    const patch = {
      paymentStatus: targetStatus,
      gatewayPaymentVerified: targetStatus === 'SUCCESS',
      providerTransactionId: cleanTxnId || cur.providerTransactionId,
      paymentMethod: cleanText(verified.paymentMethod, 60) || cur.paymentMethod,
      verifiedAt: targetStatus === 'SUCCESS' ? FieldValue.serverTimestamp() : null,
      verifiedAtIso: targetStatus === 'SUCCESS' ? nowIso : null,
      failureReason: targetStatus === 'FAILED' ? cleanText(verified.failureReason, 300) : '',
      providerResponseReference: sanitizeProviderReference(verified.reference),
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    };

    if (providerTxnRef && cleanTxnId && targetStatus === 'SUCCESS') {
      tx.set(providerTxnRef, {
        provider: providerKey,
        providerTransactionId: cleanTxnId,
        paymentId: cur.paymentId,
        orderId: cur.orderId,
        createdAt: FieldValue.serverTimestamp()
      });
    }
    tx.update(paymentRef, patch);
    if (oSnap && oSnap.exists) {
      // Strictly update order payment status ONLY; NEVER mutate order fulfilmentStatus
      tx.update(oSnap.ref, {
        paymentStatus: mapPaymentStatusToOrderPaymentStatus(targetStatus),
        paymentReference: patch.providerTransactionId,
        paymentVerifiedAt: targetStatus === 'SUCCESS' ? nowIso : null,
        updatedAt: FieldValue.serverTimestamp(),
        updatedAtIso: nowIso
      });
    }

    updated = normalizePaymentRecord(pSnap.id, { ...pSnap.data(), ...patch });
  });

  if (reconciliationOutcome?.created) {
    await writeAuditLog({
      db,
      FieldValue,
      adminUser: { uid: 'system_gateway_verification', email: '' },
      action: 'PAYMENT_RECONCILIATION_CREATED',
      targetType: 'paymentReconciliations',
      targetId: reconciliationOutcome.recId,
      summary: {
        paymentId: updated.paymentId,
        orderId: reconciliationOutcome.orderId,
        reason: reconciliationOutcome.conflict.reason,
        amountPaise: reconciliationOutcome.amountPaise,
        source: 'verify_callback'
      }
    });
  }

  if (reconciliationOutcome) {
    return {
      deduplicated,
      reconciliationRequired: true,
      orderSettled: false,
      reconciliationId: reconciliationOutcome.recId,
      settlementRejectedReason: reconciliationOutcome.conflict.reason,
      message: 'Payment was verified at the gateway, but normal order settlement was rejected. A reconciliation record is awaiting admin resolution.',
      payment: sanitizePaymentForCustomer(updated)
    };
  }

  return {
    deduplicated,
    reconciliationRequired: false,
    orderSettled: updated.paymentStatus === 'SUCCESS',
    payment: sanitizePaymentForCustomer(updated)
  };
}
