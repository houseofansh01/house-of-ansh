/**
 * Provider-agnostic Webhook Processing Service with signature verification gate,
 * currency/amount/order binding checks, unique provider transaction reference locks,
 * and deterministic idempotent event deduplication (`paymentWebhookEvents`).
 */
import crypto from 'node:crypto';
import { HttpError } from '../auth-middleware.js';
import { writeAuditLog } from '../order-service.js';
import { cleanText } from '../validators.js';
import { UNAVAILABLE_PAYMENT_MESSAGE, getPaymentProviderAdapter } from './payment-provider.js';
import { normalizePaymentRecord, sanitizeProviderReference } from './payment-repository.js';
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

const SUPPORTED_FUTURE_PROVIDERS = Object.freeze(['payu']);

export async function processProviderWebhook({
  db,
  FieldValue,
  providerName,
  headers = {},
  rawBody = '',
  parsedBody = {},
  providerOverride = null
}) {
  const cleanProvider = String(providerName || '').trim().toLowerCase();
  if (!cleanProvider || !SUPPORTED_FUTURE_PROVIDERS.includes(cleanProvider)) {
    throw new HttpError(400, 'UNSUPPORTED_PAYMENT_PROVIDER', 'Unsupported payment webhook provider.');
  }

  const provider = getPaymentProviderAdapter(cleanProvider, providerOverride);
  if (!provider.isConfigured()) {
    throw new HttpError(503, 'PAYMENT_PROVIDER_NOT_CONFIGURED', UNAVAILABLE_PAYMENT_MESSAGE);
  }

  // Require cryptographic signature/hash header or payload signature before trusting event data
  const sigHeader = headers['x-webhook-signature'] || headers['x-payu-signature'] || parsedBody?.hash || parsedBody?.signature;
  if (!sigHeader || typeof sigHeader !== 'string') {
    throw new HttpError(401, 'MISSING_WEBHOOK_SIGNATURE', 'Webhook signature verification failed (missing signature).');
  }

  const verifiedEvent = await provider.verifyWebhook({ headers, rawBody, body: parsedBody });
  if (!verifiedEvent || verifiedEvent.valid !== true) {
    throw new HttpError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook signature verification failed.');
  }

  const eventId = cleanText(
    verifiedEvent.eventId ||
      crypto.createHash('sha256').update(`${cleanProvider}:${rawBody || JSON.stringify(parsedBody)}`).digest('hex'),
    140
  );
  const webhookDocId = `${cleanProvider}_${eventId}`;
  const webhookRef = db.collection('paymentWebhookEvents').doc(webhookDocId);
  const paymentId = cleanText(verifiedEvent.paymentId, 120);
  if (!paymentId) {
    throw new HttpError(400, 'MISSING_PAYMENT_ID', 'Webhook payload did not resolve a paymentId.');
  }

  const cleanTxnId = cleanText(verifiedEvent.providerTransactionId, 120);
  const paymentRef = db.collection('payments').doc(paymentId);
  const recRef = db.collection('paymentReconciliations').doc(buildReconciliationDocId(paymentId));
  const providerTxnRef = cleanTxnId
    ? db.collection('providerTransactions').doc(`${cleanProvider}_${cleanTxnId}`)
    : null;
  const nowIso = new Date().toISOString();

  let outcome = null;
  let newReconciliationAudit = null;

  await db.runTransaction(async tx => {
    const [evtSnap, paySnap, txnSnap, recSnap] = await Promise.all([
      tx.get(webhookRef),
      tx.get(paymentRef),
      providerTxnRef ? tx.get(providerTxnRef) : Promise.resolve(null),
      tx.get(recRef)
    ]);

    if (evtSnap.exists) {
      const paySt = paySnap.exists ? paySnap.data().paymentStatus : null;
      outcome = {
        deduplicated: true,
        eventId: webhookDocId,
        paymentId,
        paymentStatus: paySt,
        reconciliationRequired: paySt === 'RECONCILIATION_REQUIRED' || recSnap.exists,
        reconciliationId: recSnap.exists ? recSnap.id : undefined
      };
      return;
    }

    if (!paySnap.exists) {
      throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Payment referenced by webhook was not found.');
    }

    const cur = normalizePaymentRecord(paySnap.id, paySnap.data());

    // Bind event strictly to expected order, currency, amount, and unique provider txn ID
    if (verifiedEvent.orderId && String(verifiedEvent.orderId).trim() !== cur.orderId) {
      throw new HttpError(400, 'PAYMENT_ORDER_MISMATCH', 'Webhook orderId does not match payment order.');
    }
    if (verifiedEvent.currency && String(verifiedEvent.currency).trim().toUpperCase() !== cur.currency) {
      throw new HttpError(400, 'PAYMENT_CURRENCY_MISMATCH', 'Webhook currency does not match payment currency.');
    }
    if (verifiedEvent.amountPaise !== undefined || verifiedEvent.amount !== undefined) {
      const evtPaise = Number.isInteger(verifiedEvent.amountPaise)
        ? verifiedEvent.amountPaise
        : toPaise(verifiedEvent.amount);
      if (evtPaise !== cur.amountPaise) {
        throw new HttpError(400, 'PAYMENT_AMOUNT_MISMATCH', 'Webhook amount does not match expected payment amount.');
      }
    }
    if (txnSnap && txnSnap.exists && txnSnap.data()?.paymentId !== cur.paymentId) {
      throw new HttpError(
        409,
        'PROVIDER_TXN_ALREADY_USED',
        'Provider transaction reference is already assigned to another payment.'
      );
    }

    const targetStatus = verifiedEvent.status;
    let appliedTransition = false;

    const orderRef = cur.orderId ? db.collection('orders').doc(cur.orderId) : null;
    const orderSnap = orderRef ? await tx.get(orderRef) : null;

    if (targetStatus === 'SUCCESS') {
      const alreadyVerified =
        ['SUCCESS', 'RECONCILIATION_REQUIRED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(
          cur.paymentStatus
        ) &&
        (cur.gatewayPaymentVerified || Boolean(cur.verifiedAtIso) || Boolean(cur.providerTransactionId));

      if (alreadyVerified) {
        if (cur.providerTransactionId && cleanTxnId !== cur.providerTransactionId) {
          throw new HttpError(
            409,
            'PROVIDER_TXN_MISMATCH',
            'Incoming provider transaction ID does not match the already-verified transaction for this payment.'
          );
        }
        // Idempotent replay after settlement, reconciliation, or refund initiation/completion:
        // preserve existing payment, reconciliation, refund balances, and order state untouched.
        tx.set(webhookRef, {
          eventId,
          provider: cleanProvider,
          paymentId,
          eventType: cleanText(verifiedEvent.eventType, 80) || 'payment.update',
          appliedStatus: null,
          deduplicatedReason: 'already_verified_payment',
          reconciliationId: recSnap.exists ? recSnap.id : cur.reconciliationId || '',
          processedAt: FieldValue.serverTimestamp(),
          processedAtIso: nowIso
        });
        outcome = {
          deduplicated: true,
          reconciliationRequired: Boolean(cur.reconciliationRequired || recSnap.exists),
          reconciliationId: recSnap.exists ? recSnap.id : cur.reconciliationId || undefined,
          eventId: webhookDocId,
          paymentId,
          paymentStatus: cur.paymentStatus
        };
        return;
      }

      const conflict = detectLateSettlementConflict(orderSnap && orderSnap.exists ? orderSnap.data() : null);
      if (conflict) {
        if (!isAllowedPaymentTransition(cur.paymentStatus, 'RECONCILIATION_REQUIRED')) {
          throw new HttpError(
            409,
            'INVALID_PAYMENT_TRANSITION',
            `Cannot record late settlement reconciliation from ${cur.paymentStatus} via webhook.`
          );
        }
        const recRes = applyLateSettlementReconciliationInTx({
          tx,
          FieldValue,
          recRef,
          recSnap,
          paymentRef,
          curPayment: cur,
          providerKey: cleanProvider,
          providerTxnRef,
          providerTxnSnap: txnSnap,
          cleanTxnId,
          paymentMethod: verifiedEvent.paymentMethod || cur.paymentMethod,
          providerReference: verifiedEvent.reference,
          conflict,
          nowIso,
          source: 'webhook',
          webhookEventId: webhookDocId
        });

        tx.set(webhookRef, {
          eventId,
          provider: cleanProvider,
          paymentId,
          eventType: cleanText(verifiedEvent.eventType, 80) || 'payment.update',
          appliedStatus: 'RECONCILIATION_REQUIRED',
          reconciliationId: recRes.reconciliation.reconciliationId,
          processedAt: FieldValue.serverTimestamp(),
          processedAtIso: nowIso
        });

        if (recRes.created) {
          newReconciliationAudit = {
            recId: recRes.reconciliation.reconciliationId,
            paymentId,
            orderId: cur.orderId,
            reason: conflict.reason,
            amountPaise: cur.amountPaise,
            webhookEventId: webhookDocId
          };
        }

        outcome = {
          deduplicated: false,
          reconciliationRequired: true,
          reconciliationId: recRes.reconciliation.reconciliationId,
          settlementRejectedReason: conflict.reason,
          eventId: webhookDocId,
          paymentId,
          paymentStatus: 'RECONCILIATION_REQUIRED'
        };
        return;
      }
    }

    if (targetStatus && targetStatus !== cur.paymentStatus) {
      if (!isAllowedPaymentTransition(cur.paymentStatus, targetStatus)) {
        throw new HttpError(
          409,
          'INVALID_PAYMENT_TRANSITION',
          `Cannot transition payment from ${cur.paymentStatus} to ${targetStatus} via webhook.`
        );
      }
      appliedTransition = true;
      const patch = {
        paymentStatus: targetStatus,
        gatewayPaymentVerified: targetStatus === 'SUCCESS',
        providerTransactionId: cleanTxnId || cur.providerTransactionId,
        providerResponseReference: sanitizeProviderReference(verifiedEvent.reference) || cur.providerResponseReference,
        verifiedAt: targetStatus === 'SUCCESS' ? FieldValue.serverTimestamp() : cur.verifiedAtIso,
        verifiedAtIso: targetStatus === 'SUCCESS' ? nowIso : cur.verifiedAtIso,
        failureReason: targetStatus === 'FAILED' ? cleanText(verifiedEvent.failureReason, 300) : cur.failureReason,
        updatedAt: FieldValue.serverTimestamp(),
        updatedAtIso: nowIso
      };
      if (providerTxnRef && cleanTxnId && targetStatus === 'SUCCESS') {
        tx.set(providerTxnRef, {
          provider: cleanProvider,
          providerTransactionId: cleanTxnId,
          paymentId: cur.paymentId,
          orderId: cur.orderId,
          createdAt: FieldValue.serverTimestamp()
        });
      }
      tx.update(paymentRef, patch);

      if (orderSnap && orderSnap.exists) {
        tx.update(orderRef, {
          paymentStatus: mapPaymentStatusToOrderPaymentStatus(targetStatus),
          paymentReference: patch.providerTransactionId,
          updatedAt: FieldValue.serverTimestamp(),
          updatedAtIso: nowIso
        });
      }
    }

    tx.set(webhookRef, {
      eventId,
      provider: cleanProvider,
      paymentId,
      eventType: cleanText(verifiedEvent.eventType, 80) || 'payment.update',
      appliedStatus: appliedTransition ? targetStatus : null,
      processedAt: FieldValue.serverTimestamp(),
      processedAtIso: nowIso
    });

    outcome = {
      deduplicated: false,
      reconciliationRequired: false,
      eventId: webhookDocId,
      paymentId,
      paymentStatus: appliedTransition ? targetStatus : cur.paymentStatus
    };
  });

  if (newReconciliationAudit) {
    await writeAuditLog({
      db,
      FieldValue,
      adminUser: { uid: 'system_gateway_verification', email: '' },
      action: 'PAYMENT_RECONCILIATION_CREATED',
      targetType: 'paymentReconciliations',
      targetId: newReconciliationAudit.recId,
      summary: {
        paymentId: newReconciliationAudit.paymentId,
        orderId: newReconciliationAudit.orderId,
        reason: newReconciliationAudit.reason,
        amountPaise: newReconciliationAudit.amountPaise,
        webhookEventId: newReconciliationAudit.webhookEventId,
        source: 'webhook'
      }
    });
  }

  return outcome;
}
