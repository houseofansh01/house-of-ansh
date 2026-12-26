import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MockAdminAuth, MockFieldValue, MockFirestore } from './helpers/mock-firebase.js';
import { invokeHandler } from './helpers/mock-http.js';
import { createHealthHandler } from '../api/health.js';
import { createOrdersCreateHandler } from '../api/orders/create.js';
import { createPaymentsCreateHandler } from '../api/payments/create.js';
import { createPaymentByIdHandler } from '../api/payments/[id].js';
import { createPaymentsVerifyHandler } from '../api/payments/verify.js';
import { createPaymentWebhookHandler } from '../api/payments/webhook/[provider].js';
import { createAdminPaymentsHandler } from '../api/admin/payments/index.js';
import { createAdminPaymentByIdHandler } from '../api/admin/payments/[id].js';
import { createAdminRefundsHandler } from '../api/admin/refunds/index.js';
import { createAdminRefundByIdHandler } from '../api/admin/refunds/[id].js';
import { createAdminOrdersHandler } from '../api/admin/orders/index.js';
import { createAdminOrderByIdHandler } from '../api/admin/orders/[id].js';
import { createAdminReconciliationsHandler } from '../api/admin/reconciliations/index.js';
import { createAdminReconciliationByIdHandler } from '../api/admin/reconciliations/[id].js';
import { createCleanupReservationsHandler } from '../api/internal/cleanup-reservations.js';
import {
  releaseExpiredUnpaidReservation,
  releaseAllExpiredUnpaidReservations
} from '../lib/server/order-service.js';
import {
  isAllowedPaymentTransition,
  toPaise
} from '../lib/server/payments/payment-status.js';
import { normalizePaymentRecord } from '../lib/server/payments/payment-repository.js';

function createPhase3Fixture(providerOverride = null, extraDeps = {}) {
  const adminAuth = new MockAdminAuth({
    'cust1-token': { uid: 'uid_c1', email: 'priya@example.com', email_verified: true },
    'cust1-unverified': { uid: 'uid_unv', email: 'priya@example.com', email_verified: false },
    'cust2-token': { uid: 'uid_c2', email: 'other@example.com', email_verified: true },
    'spoof-admin': { uid: 'uid_spoof', email: 'House.of.ansh01@gmail.com', email_verified: true },
    'admin-token': { uid: 'uid_admin', email: 'House.of.ansh01@gmail.com', email_verified: true, admin: true }
  });

  const db = new MockFirestore({
    products: {
      prod_ring: { name: 'Royal Silver Ring', price: 1800, availability: 'in-stock', stock: 3, categories: ['forher'] },
      prod_bangle: { name: 'Heavy Silver Kada', price: 3200, availability: 'in-stock', stock: 2, categories: ['virasat'] }
    },
    orders: {
      ord_c1_unpaid: {
        customerUid: 'uid_c1',
        customerName: 'Priya Sen',
        email: 'priya@example.com',
        phone: '+919876500001',
        item: 'Heavy Silver Kada',
        amount: 3200,
        merchandiseSubtotal: 3200,
        shippingCharge: 0,
        totalAmount: 3200,
        currency: 'INR',
        fulfilmentStatus: 'New Order',
        status: 'New Order',
        paymentStatus: 'Pending',
        createdAt: { seconds: 1735000000, toMillis: () => 1735000000000 }
      },
      ord_c1_legacy_email: {
        customerName: 'Priya Legacy',
        email: 'priya@example.com',
        totalAmount: 3500,
        fulfilmentStatus: 'New Order',
        paymentStatus: 'Pending',
        createdAt: { seconds: 1734990000, toMillis: () => 1734990000000 }
      },
      ord_c2_unpaid: {
        customerUid: 'uid_c2',
        customerName: 'Other User',
        email: 'other@example.com',
        totalAmount: 2299,
        fulfilmentStatus: 'New Order',
        paymentStatus: 'Pending',
        createdAt: { seconds: 1735000500, toMillis: () => 1735000500000 }
      },
      ord_c1_paid_for_refund: {
        customerUid: 'uid_c1',
        customerName: 'Priya Sen',
        email: 'priya@example.com',
        item: 'Heavy Silver Kada',
        totalAmount: 3200,
        fulfilmentStatus: 'Delivered',
        status: 'Delivered',
        paymentStatus: 'Paid',
        createdAt: { seconds: 1734000000, toMillis: () => 1734000000000 }
      }
    },
    payments: {
      pay_settled_1: {
        paymentId: 'pay_settled_1',
        orderId: 'ord_c1_paid_for_refund',
        orderDisplayId: 'R_REFUND',
        customerUid: 'uid_c1',
        customerName: 'Priya Sen',
        customerEmail: 'priya@example.com',
        amount: 3200,
        amountPaise: 320000,
        refundedAmountPaise: 0,
        pendingRefundsPaise: 0,
        currency: 'INR',
        provider: 'payu',
        providerTransactionId: 'TEST_TXN_1001',
        paymentMethod: 'UPI',
        paymentStatus: 'SUCCESS',
        createdAt: { seconds: 1734000100, toMillis: () => 1734000100000 }
      },
      pay_failed_1: {
        paymentId: 'pay_failed_1',
        orderId: 'ord_c2_unpaid',
        orderDisplayId: '2_UNPAID',
        customerUid: 'uid_c2',
        customerName: 'Other User',
        customerEmail: 'other@example.com',
        amount: 2299,
        amountPaise: 229900,
        refundedAmountPaise: 0,
        pendingRefundsPaise: 0,
        currency: 'INR',
        provider: 'none',
        paymentStatus: 'FAILED',
        failureReason: 'Payment gateway declined',
        createdAt: { seconds: 1734000200, toMillis: () => 1734000200000 }
      }
    }
  });

  return { adminAuth, db, FieldValue: MockFieldValue, paymentProvider: providerOverride, ...extraDeps };
}

test('Phase 3 Health & Unconfigured Provider: reports NOT_CONFIGURED cleanly and checkout/admin/rules enforce separation', async () => {
  const healthRes = await invokeHandler(createHealthHandler(), { method: 'GET', url: '/api/health' });
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.json.rules.paymentProvider.configured, false);
  assert.equal(healthRes.json.rules.paymentProvider.enabled, false);
  assert.equal(healthRes.json.rules.paymentProvider.status, 'NOT_CONFIGURED');
  assert.equal(healthRes.json.rules.codEnabled, false);

  const root = path.resolve(import.meta.dirname, '..');
  const checkoutHtml = fs.readFileSync(path.join(root, 'checkout.html'), 'utf8');
  assert.match(checkoutHtml, /Online payments are temporarily unavailable\. Please try again later\./);

  const adminHtml = fs.readFileSync(path.join(root, 'admin.html'), 'utf8');
  assert.match(adminHtml, /id="page-payments"/);
  assert.doesNotMatch(adminHtml, /window\.markPaid\s*=/);

  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert.match(rules, /match \/payments\/\{paymentId\}[\s\S]*?allow create, update, delete: if false;/);
  assert.match(rules, /match \/refunds\/\{refundId\}[\s\S]*?allow create, update, delete: if false;/);
  assert.match(rules, /match \/paymentWebhookEvents\/\{eventId\}[\s\S]*?allow read, write: if false;/);
});

test('Payment creation: calculates server amount in paise, checks ownership & amount mismatch, enforces idempotency & concurrency', async () => {
  const deps = createPhase3Fixture();
  const createPay = createPaymentsCreateHandler(deps);

  // Missing idempotencyKey rejected
  const missingKey = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: 'ord_c1_unpaid' }
  });
  assert.equal(missingKey.status, 400);
  assert.equal(missingKey.json.error, 'MISSING_IDEMPOTENCY_KEY');

  // Invalid order ownership (cross-customer & unverified email) rejected
  const crossOwner = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust2-token' },
    body: { orderId: 'ord_c1_unpaid', idempotencyKey: 'pay-cross-001' }
  });
  assert.equal(crossOwner.status, 403);

  const unvOwner = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-unverified' },
    body: { orderId: 'ord_c1_legacy_email', idempotencyKey: 'pay-unverified-1' }
  });
  assert.equal(unvOwner.status, 403);

  // Client spoofed amount rejected with 400 PAYMENT_AMOUNT_MISMATCH
  const badAmt = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: 'ord_c1_unpaid', amount: 1, idempotencyKey: 'pay-bad-amt-01' }
  });
  assert.equal(badAmt.status, 400);
  assert.equal(badAmt.json.error, 'PAYMENT_AMOUNT_MISMATCH');

  // Concurrent identical idempotencyKey requests -> exactly 1 payment created + 1 deduplicated
  const [p1, p2] = await Promise.all([
    invokeHandler(createPay, {
      method: 'POST',
      url: '/api/payments/create',
      headers: { authorization: 'Bearer cust1-token' },
      body: { orderId: 'ord_c1_unpaid', idempotencyKey: 'pay-idem-race-01' }
    }),
    invokeHandler(createPay, {
      method: 'POST',
      url: '/api/payments/create',
      headers: { authorization: 'Bearer cust1-token' },
      body: { orderId: 'ord_c1_unpaid', idempotencyKey: 'pay-idem-race-01' }
    })
  ]);
  const statuses = [p1.status, p2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 201]);
  assert.equal(p1.json.payment.paymentId, p2.json.payment.paymentId);
  assert.equal(p1.json.payment.amount, 3200);
  assert.equal(p1.json.payment.amountPaise, 320000);
  assert.equal(p1.json.payment.currency, 'INR');
  assert.equal(p1.json.payment.paymentStatus, 'CREATED');
  assert.equal(p1.json.providerConfigured, false);
  assert.equal(p1.json.providerStatus, 'NOT_CONFIGURED');
  assert.equal('requestHash' in p1.json.payment, false);

  // Reusing same key with different payload fails with 409 IDEMPOTENCY_KEY_CONFLICT
  const conflict = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: 'ord_c1_unpaid', paymentMethod: 'UPI', idempotencyKey: 'pay-idem-race-01' }
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error, 'IDEMPOTENCY_KEY_CONFLICT');

  // Different idempotencyKey for an order that already has an active CREATED payment rejected 409 PAYMENT_ALREADY_EXISTS
  const dupOrderPay = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: 'ord_c1_unpaid', idempotencyKey: 'pay-second-key-99' }
  });
  assert.equal(dupOrderPay.status, 409);
  assert.equal(dupOrderPay.json.error, 'PAYMENT_ALREADY_EXISTS');

  // GET /api/payments/[id]: owner allowed without requestHash; cross-customer blocked 403
  const payId = p1.json.payment.paymentId;
  const getPay = createPaymentByIdHandler(deps);
  const ownerView = await invokeHandler(getPay, {
    method: 'GET',
    url: `/api/payments/${payId}`,
    headers: { authorization: 'Bearer cust1-token' }
  });
  assert.equal(ownerView.status, 200);
  assert.equal(ownerView.json.payment.paymentId, payId);
  assert.equal('requestHash' in ownerView.json.payment, false);

  const crossView = await invokeHandler(getPay, {
    method: 'GET',
    url: `/api/payments/${payId}`,
    headers: { authorization: 'Bearer cust2-token' }
  });
  assert.equal(crossView.status, 403);
});

test('Verification & Webhook security: rejects browser success claims, unsigned/browser webhooks, and deduplicates repeat events', async () => {
  const deps = createPhase3Fixture();
  const createPay = createPaymentsCreateHandler(deps);
  const verifyPay = createPaymentsVerifyHandler(deps);
  const webhook = createPaymentWebhookHandler(deps);

  const pRes = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: 'ord_c1_unpaid', idempotencyKey: 'pay-verify-prep-1' }
  });
  const payId = pRes.json.payment.paymentId;

  // Browser claiming { status: 'SUCCESS', paid: true } without provider verification fails 503 NOT_CONFIGURED
  const spoofVerify = await invokeHandler(verifyPay, {
    method: 'POST',
    url: '/api/payments/verify',
    headers: { authorization: 'Bearer cust1-token' },
    body: { paymentId: payId, status: 'SUCCESS', paid: true }
  });
  assert.equal(spoofVerify.status, 503);
  assert.equal(spoofVerify.json.error, 'PAYMENT_PROVIDER_NOT_CONFIGURED');

  // Verify order and payment stayed unpaid
  const ordAfter = (await deps.db.collection('orders').doc('ord_c1_unpaid').get()).data();
  assert.equal(ordAfter.paymentStatus, 'Pending');
  assert.equal((await deps.db.collection('payments').doc(payId).get()).data().paymentStatus, 'CREATED');

  // Webhook from browser Origin rejected 403; unsupported provider 400; unconfigured payu 503
  const browserWh = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { origin: 'https://www.houseofansh.in', 'x-payu-signature': 'fake' },
    body: { paymentId: payId }
  });
  assert.equal(browserWh.status, 403);

  const unconfiguredWh = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-payu-signature': 'fake' },
    body: { paymentId: payId }
  });
  assert.equal(unconfiguredWh.status, 503);
  assert.equal(unconfiguredWh.json.error, 'PAYMENT_PROVIDER_NOT_CONFIGURED');

  // With an injected configured adapter: verify unsigned rejection, verified webhook state update, AND duplicate event dedupe + fulfilment separation
  const mockAdapter = {
    name: 'mock_gateway',
    isConfigured: () => true,
    getStatus: () => ({ configured: true, enabled: true, activeProvider: 'payu', status: 'CONFIGURED', message: 'Ready' }),
    async verifyWebhook({ headers, body }) {
      if (headers['x-payu-signature'] !== 'VALID_HMAC_SIG') return { valid: false };
      return {
        valid: true,
        eventId: body.eventId,
        paymentId: body.paymentId,
        status: body.status,
        providerTransactionId: body.txnid,
        eventType: 'payment.captured'
      };
    }
  };
  const whWithAdapter = createPaymentWebhookHandler({ ...deps, paymentProvider: mockAdapter });

  // Move payment CREATED -> INITIATED cleanly so webhook SUCCESS is a valid transition
  await deps.db.collection('payments').doc(payId).update({ paymentStatus: 'INITIATED' });

  const unsignedWh = await invokeHandler(whWithAdapter, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    body: { eventId: 'evt_1', paymentId: payId, status: 'SUCCESS', txnid: 'GW_TXN_99' }
  });
  assert.equal(unsignedWh.status, 401);

  const badSigWh = await invokeHandler(whWithAdapter, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-payu-signature': 'TAMPERED' },
    body: { eventId: 'evt_1', paymentId: payId, status: 'SUCCESS', txnid: 'GW_TXN_99' }
  });
  assert.equal(badSigWh.status, 401);

  // Concurrent duplicate webhook deliveries for evt_1 -> 1st applies, 2nd deduplicates without corrupting state
  const [w1, w2] = await Promise.all([
    invokeHandler(whWithAdapter, {
      method: 'POST',
      url: '/api/payments/webhook/payu',
      headers: { 'x-payu-signature': 'VALID_HMAC_SIG' },
      body: { eventId: 'evt_1', paymentId: payId, status: 'SUCCESS', txnid: 'GW_TXN_99' }
    }),
    invokeHandler(whWithAdapter, {
      method: 'POST',
      url: '/api/payments/webhook/payu',
      headers: { 'x-payu-signature': 'VALID_HMAC_SIG' },
      body: { eventId: 'evt_1', paymentId: payId, status: 'SUCCESS', txnid: 'GW_TXN_99' }
    })
  ]);
  assert.equal(w1.status, 200);
  assert.equal(w2.status, 200);
  assert.deepEqual([w1.json.deduplicated, w2.json.deduplicated].sort(), [false, true]);

  // Verify order paymentStatus updated to 'Paid', while fulfilmentStatus stayed strictly 'New Order'
  const ordSettled = (await deps.db.collection('orders').doc('ord_c1_unpaid').get()).data();
  assert.equal(ordSettled.paymentStatus, 'Paid');
  assert.equal(ordSettled.fulfilmentStatus, 'New Order');
});

test('Payment state machine validates allowed transitions strictly', () => {
  assert.equal(isAllowedPaymentTransition('CREATED', 'INITIATED'), true);
  assert.equal(isAllowedPaymentTransition('INITIATED', 'SUCCESS'), true);
  assert.equal(isAllowedPaymentTransition('SUCCESS', 'REFUND_PENDING'), true);
  assert.equal(isAllowedPaymentTransition('CREATED', 'SUCCESS'), false);
  assert.equal(isAllowedPaymentTransition('FAILED', 'SUCCESS'), false);
  assert.equal(isAllowedPaymentTransition('CANCELLED', 'SUCCESS'), false);
  assert.equal(isAllowedPaymentTransition('REFUNDED', 'SUCCESS'), false);
  assert.equal(toPaise(2999), 299900);
});

test('Admin Payments & Refund infrastructure: auth guards, search/filter, partial/full refunds, concurrent over-refund prevention, and status separation', async () => {
  const deps = createPhase3Fixture();
  const adminList = createAdminPaymentsHandler(deps);
  const adminDetail = createAdminPaymentByIdHandler(deps);
  const createRefund = createAdminRefundsHandler(deps);
  const updateRefund = createAdminRefundByIdHandler(deps);
  const adminOrderById = createAdminOrderByIdHandler(deps);

  // Non-admin & email-spoof blocked 403; missing auth blocked 401
  assert.equal((await invokeHandler(adminList, { method: 'GET', url: '/api/admin/payments' })).status, 401);
  assert.equal(
    (await invokeHandler(adminList, { method: 'GET', url: '/api/admin/payments', headers: { authorization: 'Bearer cust1-token' } })).status,
    403
  );
  assert.equal(
    (await invokeHandler(adminList, { method: 'GET', url: '/api/admin/payments', headers: { authorization: 'Bearer spoof-admin' } })).status,
    403
  );
  assert.equal(
    (await invokeHandler(createRefund, { method: 'POST', url: '/api/admin/refunds', headers: { authorization: 'Bearer cust1-token' }, body: {} })).status,
    403
  );

  // Admin list & search filters work
  const listRes = await invokeHandler(adminList, {
    method: 'GET',
    url: '/api/admin/payments?search=priya@example.com&paymentStatus=SUCCESS',
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.json.items.length, 1);
  assert.equal(listRes.json.items[0].paymentId, 'pay_settled_1');

  // Missing or short idempotencyKey rejected (SEC-13)
  const missingRefKey = await invokeHandler(createRefund, {
    method: 'POST',
    url: '/api/admin/refunds',
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentId: 'pay_settled_1', amount: 100, reason: 'No key' }
  });
  assert.equal(missingRefKey.status, 400);
  assert.equal(missingRefKey.json.error, 'MISSING_IDEMPOTENCY_KEY');

  // Cannot refund a FAILED payment
  const refundFailed = await invokeHandler(createRefund, {
    method: 'POST',
    url: '/api/admin/refunds',
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentId: 'pay_failed_1', amount: 500, reason: 'Invalid target', idempotencyKey: 'ref-failed-01' }
  });
  assert.equal(refundFailed.status, 409);
  assert.equal(refundFailed.json.error, 'PAYMENT_NOT_REFUNDABLE');

  // Partial refund ₹1,200 created -> PENDING -> rejects unconfirmed COMPLETED -> requires confirmManualRefund + reference
  const ref1 = await invokeHandler(createRefund, {
    method: 'POST',
    url: '/api/admin/refunds',
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentId: 'pay_settled_1', amount: 1200, reason: 'Partial goodwill refund', idempotencyKey: 'ref-idem-1001' }
  });
  assert.equal(ref1.status, 201);
  assert.equal(ref1.json.refund.refundStatus, 'PENDING');
  assert.equal(ref1.json.refund.amountPaise, 120000);
  assert.equal(ref1.json.refund.refundMode, 'MANUAL_OFFLINE_RECORD');
  assert.equal(ref1.json.refund.originalReason, 'Partial goodwill refund');

  // Idempotent replay returns same record without double-counting
  const ref1Replay = await invokeHandler(createRefund, {
    method: 'POST',
    url: '/api/admin/refunds',
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentId: 'pay_settled_1', amount: 1200, reason: 'Partial goodwill refund', idempotencyKey: 'ref-idem-1001' }
  });
  assert.equal(ref1Replay.status, 200);
  assert.equal(ref1Replay.json.refund.refundId, ref1.json.refund.refundId);

  // Completing without confirmManualRefund rejected (SEC-13)
  const unconfirmedComp = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${ref1.json.refund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'COMPLETED', providerRefundReference: 'MAN_REF_1' }
  });
  assert.equal(unconfirmedComp.status, 400);
  assert.equal(unconfirmedComp.json.error, 'MANUAL_REFUND_CONFIRMATION_REQUIRED');

  // Completing without meaningful external reference rejected (SEC-13)
  const noRefComp = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${ref1.json.refund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: '12' }
  });
  assert.equal(noRefComp.status, 400);
  assert.equal(noRefComp.json.error, 'MISSING_REFUND_REFERENCE');

  const comp1 = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${ref1.json.refund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: {
      refundStatus: 'COMPLETED',
      confirmManualRefund: true,
      providerRefundReference: 'MAN_REF_1',
      note: 'Bank NEFT settled'
    }
  });
  assert.equal(comp1.status, 200);
  assert.equal(comp1.json.refund.refundStatus, 'COMPLETED');
  assert.equal(comp1.json.refund.confirmedByUid, 'uid_admin');
  assert.ok(comp1.json.refund.confirmedAtIso);
  assert.equal(comp1.json.refund.originalReason, 'Partial goodwill refund');
  assert.equal(comp1.json.refund.statusHistory.length, 2);

  const afterPartial = (await deps.db.collection('payments').doc('pay_settled_1').get()).data();
  assert.equal(afterPartial.paymentStatus, 'PARTIALLY_REFUNDED');
  assert.equal(afterPartial.refundedAmountPaise, 120000);

  // Exceeding remaining ₹2,000 balance rejected 400 REFUND_EXCEEDS_REMAINING
  const overRefund = await invokeHandler(createRefund, {
    method: 'POST',
    url: '/api/admin/refunds',
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentId: 'pay_settled_1', amount: 2500, reason: 'Exceeds remaining', idempotencyKey: 'ref-over-001' }
  });
  assert.equal(overRefund.status, 400);
  assert.equal(overRefund.json.error, 'REFUND_EXCEEDS_REMAINING');

  // Two concurrent requests for remaining ₹2,000 -> only 1 succeeds, other blocked by REFUND_EXCEEDS_REMAINING
  const [cr1, cr2] = await Promise.all([
    invokeHandler(createRefund, {
      method: 'POST',
      url: '/api/admin/refunds',
      headers: { authorization: 'Bearer admin-token' },
      body: { paymentId: 'pay_settled_1', amount: 2000, reason: 'Remaining full refund 1', idempotencyKey: 'ref-race-001' }
    }),
    invokeHandler(createRefund, {
      method: 'POST',
      url: '/api/admin/refunds',
      headers: { authorization: 'Bearer admin-token' },
      body: { paymentId: 'pay_settled_1', amount: 2000, reason: 'Remaining full refund 2', idempotencyKey: 'ref-race-002' }
    })
  ]);
  const crStatuses = [cr1.status, cr2.status].sort((a, b) => a - b);
  assert.deepEqual(crStatuses, [201, 400]);
  const winRefund = cr1.status === 201 ? cr1.json.refund : cr2.json.refund;

  // Complete remaining refund -> payment REFUNDED & order paymentStatus Refunded (fulfilmentStatus untouched!)
  const comp2 = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${winRefund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: 'MAN_REF_2' }
  });
  assert.equal(comp2.status, 200);
  const finalPay = (await deps.db.collection('payments').doc('pay_settled_1').get()).data();
  assert.equal(finalPay.paymentStatus, 'REFUNDED');
  assert.equal(finalPay.refundedAmountPaise, 320000);

  const ordAfterRefund = (await deps.db.collection('orders').doc('ord_c1_paid_for_refund').get()).data();
  assert.equal(ordAfterRefund.paymentStatus, 'Refunded');
  assert.equal(ordAfterRefund.fulfilmentStatus, 'Delivered');

  // Detail endpoint returns refunds + order summary cleanly
  const detail = await invokeHandler(adminDetail, {
    method: 'GET',
    url: '/api/admin/payments/pay_settled_1',
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.refunds.length, 2);

  // Fulfilment status separation: updating order status cannot mark online order Paid
  const shipRes = await invokeHandler(adminOrderById, {
    method: 'PATCH',
    url: '/api/admin/orders/ord_c2_unpaid',
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Shipped', courier: 'BlueDart', tracking: 'BD999' }
  });
  assert.equal(shipRes.status, 200);
  assert.equal(shipRes.json.order.fulfilmentStatus, 'Shipped');
  assert.equal(shipRes.json.order.paymentStatus, 'Pending');
});

test('Inventory reservation expiry safely restores stock once for abandoned unpaid orders', async () => {
  const deps = createPhase3Fixture(null, { allowUnconfiguredOrderForTest: true });
  const createOrder = createOrdersCreateHandler(deps);

  const created = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 2 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'order-expiry-test-1'
    }
  });
  assert.equal(created.status, 201);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 1);

  const orderId = created.json.order.id;
  // Before expiry window -> does NOT release
  const early = await releaseExpiredUnpaidReservation({
    db: deps.db,
    FieldValue: deps.FieldValue,
    orderId,
    nowMs: Date.now()
  });
  assert.equal(early.released, false);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 1);

  // After 31 minutes -> releases stock once & cancels unpaid order
  const expired = await releaseExpiredUnpaidReservation({
    db: deps.db,
    FieldValue: deps.FieldValue,
    orderId,
    nowMs: Date.now() + 31 * 60 * 1000
  });
  assert.equal(expired.released, true);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);

  // Idempotent repeat release does NOT double-increment stock
  const repeat = await releaseExpiredUnpaidReservation({
    db: deps.db,
    FieldValue: deps.FieldValue,
    orderId,
    nowMs: Date.now() + 32 * 60 * 1000
  });
  assert.equal(repeat.released, false);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);
});

test('SEC-14: Checkout blocks order creation when provider NOT_CONFIGURED and rejects duplicate unpaid orders', async () => {
  const deps = createPhase3Fixture(); // Default unconfigured provider
  const createDefault = createOrdersCreateHandler(deps);

  const blocked = await invokeHandler(createDefault, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'unconf-blocked-01'
    }
  });
  assert.equal(blocked.status, 503);
  assert.equal(blocked.json.error, 'PAYMENT_PROVIDER_NOT_CONFIGURED');
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);

  // checkout.html disables #place-btn when provider not configured & avoids false confirmation text
  const root = path.resolve(import.meta.dirname, '..');
  const checkoutHtml = fs.readFileSync(path.join(root, 'checkout.html'), 'utf8');
  assert.match(checkoutHtml, /Online Payments Unavailable['"];\s*btn\.disabled\s*=\s*true;/);
  assert.match(checkoutHtml, /if\s*\(!paymentProviderConfigured\)/);

  // When a configured provider exists, duplicate unpaid active orders for identical cart/address are rejected
  const configuredProvider = {
    name: 'payu',
    isConfigured: () => true,
    getStatus: () => ({ configured: true, enabled: true, activeProvider: 'payu', status: 'CONFIGURED', currency: 'INR', message: 'Ready' })
  };
  const createConfigured = createOrdersCreateHandler(createPhase3Fixture(configuredProvider));
  const payload = {
    items: [{ productId: 'prod_ring', qty: 1 }],
    customerName: 'Priya Sen',
    phone: '9876500001',
    email: 'priya@example.com',
    shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' }
  };
  const first = await invokeHandler(createConfigured, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { ...payload, idempotencyKey: 'dup-check-key-1' }
  });
  assert.equal(first.status, 201);

  const dup = await invokeHandler(createConfigured, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { ...payload, idempotencyKey: 'dup-check-key-2' }
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error, 'DUPLICATE_UNPAID_ORDER');
});

test('SEC-12: Automated multi-product cleanup handles concurrency, skips Paid/legacy orders, and enforces endpoint auth', async () => {
  const configuredProvider = {
    name: 'payu',
    isConfigured: () => true,
    getStatus: () => ({ configured: true, enabled: true, activeProvider: 'payu', status: 'CONFIGURED', currency: 'INR', message: 'Ready' })
  };
  const deps = createPhase3Fixture(configuredProvider);
  const createOrder = createOrdersCreateHandler(deps);

  // Create multi-product order (ring: 3->1, bangle: 2->1)
  const multi = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [
        { productId: 'prod_ring', qty: 2 },
        { productId: 'prod_bangle', qty: 1 }
      ],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'sec12-multi-order'
    }
  });
  assert.equal(multi.status, 201);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 1);
  assert.equal((await deps.db.collection('products').doc('prod_bangle').get()).data().stock, 1);

  // Seed: (a) Paid order with stale inventoryReserved:true, (b) invalid timestamp legacy order
  await deps.db.collection('orders').doc('ord_paid_stale').set({
    customerUid: 'uid_c2',
    paymentStatus: 'Paid',
    fulfilmentStatus: 'Confirmed',
    status: 'Confirmed',
    inventoryReserved: true,
    inventoryReservationExpiresAt: new Date(Date.now() - 3600 * 1000).toISOString(),
    itemsSnapshot: [{ productId: 'prod_bangle', qty: 1 }]
  });
  await deps.db.collection('orders').doc('ord_invalid_expiry').set({
    customerUid: 'uid_c2',
    paymentStatus: 'Pending',
    fulfilmentStatus: 'New Order',
    status: 'New Order',
    inventoryReserved: true,
    inventoryReservationExpiresAt: 'not-a-valid-date',
    itemsSnapshot: [{ productId: 'prod_bangle', qty: 1 }]
  });

  // Protected cleanup endpoint rejects anonymous & non-admin callers
  const oldSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'sec12-super-secret-cron-token-1234';
  try {
    const cleanupEndpoint = createCleanupReservationsHandler(deps);
    const anonRes = await invokeHandler(cleanupEndpoint, { method: 'POST', url: '/api/internal/cleanup-reservations' });
    assert.equal(anonRes.status, 401);

    const custRes = await invokeHandler(cleanupEndpoint, {
      method: 'POST',
      url: '/api/internal/cleanup-reservations',
      headers: { authorization: 'Bearer cust1-token' }
    });
    assert.equal(custRes.status, 403);

    // Concurrent executions with valid CRON_SECRET only release multi-product order ONCE
    const futureMs = Date.now() + 31 * 60 * 1000;
    const [c1, c2] = await Promise.all([
      releaseAllExpiredUnpaidReservations({ db: deps.db, FieldValue: deps.FieldValue, nowMs: futureMs, force: true }),
      releaseAllExpiredUnpaidReservations({ db: deps.db, FieldValue: deps.FieldValue, nowMs: futureMs, force: true })
    ]);
    assert.equal(c1.releasedCount + c2.releasedCount, 1);
    assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);
    assert.equal((await deps.db.collection('products').doc('prod_bangle').get()).data().stock, 2);

    // Verify paid order & invalid timestamp order were NOT touched
    const paidOrder = (await deps.db.collection('orders').doc('ord_paid_stale').get()).data();
    assert.equal(paidOrder.paymentStatus, 'Paid');
    assert.equal(paidOrder.fulfilmentStatus, 'Confirmed');
    const invalidOrder = (await deps.db.collection('orders').doc('ord_invalid_expiry').get()).data();
    assert.equal(invalidOrder.fulfilmentStatus, 'New Order');

    // Authorized CRON_SECRET bearer call succeeds cleanly (0 left to release)
    const cronOk = await invokeHandler(cleanupEndpoint, {
      method: 'POST',
      url: '/api/internal/cleanup-reservations',
      headers: { authorization: 'Bearer sec12-super-secret-cron-token-1234' }
    });
    assert.equal(cronOk.status, 200);
    assert.equal(cronOk.json.ok, true);
  } finally {
    if (oldSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = oldSecret;
  }
});

test('SEC-15 & SEC-16: Webhook validates currency/order/amount, prevents providerTxnId reuse, parses form payloads & locks rules', async () => {
  const eventsSeen = new Set();
  const mockProvider = {
    name: 'payu',
    isConfigured: () => true,
    getStatus: () => ({ configured: true, enabled: true, activeProvider: 'payu', status: 'CONFIGURED', currency: 'INR', message: 'Ready' }),
    async verifyWebhook({ rawBody, body }) {
      const payload = body && typeof body === 'object' ? body : {};
      if (!payload.sigValid) {
        const e = new Error('Bad sig');
        e.statusCode = 401;
        e.code = 'INVALID_WEBHOOK_SIGNATURE';
        throw e;
      }
      eventsSeen.add(payload.eventId);
      return {
        valid: true,
        eventId: payload.eventId,
        eventType: 'PAYMENT_SUCCESS',
        paymentId: payload.paymentId,
        orderId: payload.orderId,
        currency: payload.currency,
        amountPaise: Number(payload.amountPaise),
        providerTransactionId: payload.txnId,
        paymentMethod: 'UPI',
        status: payload.targetStatus || 'SUCCESS'
      };
    }
  };

  const deps = createPhase3Fixture(mockProvider);
  await deps.db.collection('payments').doc('pay_open_1').set({
    paymentId: 'pay_open_1',
    orderId: 'ord_c1_unpaid',
    customerUid: 'uid_c1',
    customerName: 'Priya Sen',
    customerEmail: 'priya@example.com',
    amount: 3200,
    amountPaise: 320000,
    currency: 'INR',
    provider: 'payu',
    paymentStatus: 'PENDING'
  });
  await deps.db.collection('orders').doc('ord_c1_second').set({
    customerUid: 'uid_c2',
    customerName: 'Other User',
    email: 'other@example.com',
    totalAmount: 3200,
    fulfilmentStatus: 'New Order',
    paymentStatus: 'Pending'
  });
  await deps.db.collection('payments').doc('pay_open_2').set({
    paymentId: 'pay_open_2',
    orderId: 'ord_c1_second',
    customerUid: 'uid_c2',
    amount: 3200,
    amountPaise: 320000,
    currency: 'INR',
    provider: 'payu',
    paymentStatus: 'PENDING'
  });

  const webhook = createPaymentWebhookHandler(deps);

  // 1. Order ID mismatch rejected (400 PAYMENT_ORDER_MISMATCH)
  const wrongOrder = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'sig-test' },
    body: { sigValid: true, eventId: 'evt_bad_ord', paymentId: 'pay_open_1', orderId: 'ord_c2_unpaid', currency: 'INR', amountPaise: 320000, txnId: 'TXN_BAD_ORD' }
  });
  assert.equal(wrongOrder.status, 400);
  assert.equal(wrongOrder.json.error, 'PAYMENT_ORDER_MISMATCH');

  // 2. Currency mismatch rejected (400 PAYMENT_CURRENCY_MISMATCH)
  const wrongCurr = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'sig-test' },
    body: { sigValid: true, eventId: 'evt_bad_curr', paymentId: 'pay_open_1', orderId: 'ord_c1_unpaid', currency: 'USD', amountPaise: 320000, txnId: 'TXN_BAD_CUR' }
  });
  assert.equal(wrongCurr.status, 400);
  assert.equal(wrongCurr.json.error, 'PAYMENT_CURRENCY_MISMATCH');

  // 3. Amount mismatch rejected (400 PAYMENT_AMOUNT_MISMATCH)
  const wrongAmt = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'sig-test' },
    body: { sigValid: true, eventId: 'evt_bad_amt', paymentId: 'pay_open_1', orderId: 'ord_c1_unpaid', currency: 'INR', amountPaise: 100, txnId: 'TXN_BAD_AMT' }
  });
  assert.equal(wrongAmt.status, 400);
  assert.equal(wrongAmt.json.error, 'PAYMENT_AMOUNT_MISMATCH');

  // 4. Legitimate form-urlencoded webhook settles pay_open_1 & ord_c1_unpaid
  const validForm = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-webhook-signature': 'sig-test' },
    body: 'sigValid=1&eventId=evt_ok_1&paymentId=pay_open_1&orderId=ord_c1_unpaid&currency=INR&amountPaise=320000&txnId=TXN_UNIQ_99'
  });
  assert.equal(validForm.status, 200);
  assert.equal(validForm.json.paymentStatus, 'SUCCESS');
  assert.equal((await deps.db.collection('orders').doc('ord_c1_unpaid').get()).data().paymentStatus, 'Paid');

  // 5. Replayed webhook event deduplicated (no double processing)
  const replayEvt = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'sig-test' },
    body: { sigValid: true, eventId: 'evt_ok_1', paymentId: 'pay_open_1', orderId: 'ord_c1_unpaid', currency: 'INR', amountPaise: 320000, txnId: 'TXN_UNIQ_99' }
  });
  assert.equal(replayEvt.status, 200);
  assert.equal(replayEvt.json.deduplicated, true);

  // 6. Reusing TXN_UNIQ_99 with a DIFFERENT eventId to settle unrelated pay_open_2 rejected (409 PROVIDER_TXN_ALREADY_USED)
  const reuseTxn = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'sig-test' },
    body: { sigValid: true, eventId: 'evt_reuse_attack', paymentId: 'pay_open_2', orderId: 'ord_c1_second', currency: 'INR', amountPaise: 320000, txnId: 'TXN_UNIQ_99' }
  });
  assert.equal(reuseTxn.status, 409);
  assert.equal(reuseTxn.json.error, 'PROVIDER_TXN_ALREADY_USED');
  assert.equal((await deps.db.collection('payments').doc('pay_open_2').get()).data().paymentStatus, 'PENDING');

  // 7. providerTransactions collection locked down in firestore.rules
  const root = path.resolve(import.meta.dirname, '..');
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert.match(rules, /match \/providerTransactions\/\{txnKey\}[\s\S]*?allow read, write: if false;/);
});

test('Phase 3.2 Inventory Restoration: cancellation before/after expiry, paid protection, no double-restore, and cancel-vs-payment race', async () => {
  const configuredProvider = {
    name: 'payu',
    isConfigured: () => true,
    getStatus: () => ({ configured: true, enabled: true, activeProvider: 'payu', status: 'CONFIGURED', currency: 'INR', message: 'Ready' }),
    async verifyCallback({ payment }) {
      return {
        verified: true,
        provider: 'payu',
        orderId: payment.orderId,
        currency: 'INR',
        amountPaise: payment.amountPaise,
        providerTransactionId: `CB_TXN_${payment.paymentId}`,
        paymentMethod: 'UPI',
        status: 'SUCCESS'
      };
    },
    async verifyWebhook({ body }) {
      return {
        valid: true,
        eventId: body.eventId,
        eventType: 'PAYMENT_SUCCESS',
        paymentId: body.paymentId,
        orderId: body.orderId,
        currency: 'INR',
        amountPaise: Number(body.amountPaise),
        providerTransactionId: body.txnId,
        paymentMethod: 'UPI',
        status: 'SUCCESS'
      };
    }
  };

  const deps = createPhase3Fixture(configuredProvider);
  const createOrder = createOrdersCreateHandler(deps);
  const adminOrderById = createAdminOrderByIdHandler(deps);
  const createPay = createPaymentsCreateHandler(deps);
  const verifyPay = createPaymentsVerifyHandler(deps);
  const webhook = createPaymentWebhookHandler(deps);

  // 1. Admin cancels unpaid multi-product order BEFORE expiry -> immediately restores stock atomically & blocks repeat release
  const multi = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [
        { productId: 'prod_ring', qty: 2 },
        { productId: 'prod_bangle', qty: 1 }
      ],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'p32-cancel-before-exp'
    }
  });
  assert.equal(multi.status, 201);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 1);
  assert.equal((await deps.db.collection('products').doc('prod_bangle').get()).data().stock, 1);

  const cancelEarly = await invokeHandler(adminOrderById, {
    method: 'PATCH',
    url: `/api/admin/orders/${multi.json.order.id}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Cancelled', statusNote: 'Customer requested cancellation before expiry' }
  });
  assert.equal(cancelEarly.status, 200);
  assert.equal(cancelEarly.json.order.fulfilmentStatus, 'Cancelled');
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);
  assert.equal((await deps.db.collection('products').doc('prod_bangle').get()).data().stock, 2);

  const rawCancelled = (await deps.db.collection('orders').doc(multi.json.order.id).get()).data();
  assert.equal(rawCancelled.inventoryReserved, false);
  assert.ok(rawCancelled.inventoryReleasedAtIso);
  assert.equal(rawCancelled.inventoryReleaseReason, 'admin_cancelled');

  // Re-running expiry cleanup after cancellation must NEVER restore stock twice
  const repeatAfterCancel = await releaseExpiredUnpaidReservation({
    db: deps.db,
    FieldValue: deps.FieldValue,
    orderId: multi.json.order.id,
    nowMs: Date.now() + 35 * 60 * 1000
  });
  assert.equal(repeatAfterCancel.released, false);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);
  assert.equal((await deps.db.collection('products').doc('prod_bangle').get()).data().stock, 2);

  // 2. Legacy/stale already-Cancelled unpaid order with inventoryReserved:true is still released once
  await deps.db.collection('orders').doc('ord_stale_cancelled').set({
    customerUid: 'uid_c2',
    paymentStatus: 'Pending',
    fulfilmentStatus: 'Cancelled',
    status: 'Cancelled',
    inventoryReserved: true,
    items: [{ productId: 'prod_ring', qty: 1 }],
    paymentReservationExpiresAtIso: new Date(Date.now() + 20 * 60 * 1000).toISOString()
  });
  await deps.db.collection('products').doc('prod_ring').update({ stock: 2 });
  const staleRelease = await releaseExpiredUnpaidReservation({
    db: deps.db,
    FieldValue: deps.FieldValue,
    orderId: 'ord_stale_cancelled',
    nowMs: Date.now()
  });
  assert.equal(staleRelease.released, true);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);

  // 3. Admin cancels a PAID order -> stock MUST NOT be restored via unpaid-reservation cleanup
  const ordForPaid = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'p32-paid-order-01'
    }
  });
  assert.equal(ordForPaid.status, 201);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 2);

  const payForPaid = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: ordForPaid.json.order.id, idempotencyKey: 'p32-pay-settled-1' }
  });
  assert.equal(payForPaid.status, 201);
  // Simulate gateway checkout initiation moving payment CREATED -> PENDING before verification
  await deps.db.collection('payments').doc(payForPaid.json.payment.paymentId).update({ paymentStatus: 'PENDING' });

  const verifiedPaid = await invokeHandler(verifyPay, {
    method: 'POST',
    url: '/api/payments/verify',
    headers: { authorization: 'Bearer cust1-token' },
    body: { paymentId: payForPaid.json.payment.paymentId }
  });
  assert.equal(verifiedPaid.status, 200);
  assert.equal(verifiedPaid.json.payment.paymentStatus, 'SUCCESS');

  const cancelPaid = await invokeHandler(adminOrderById, {
    method: 'PATCH',
    url: `/api/admin/orders/${ordForPaid.json.order.id}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Cancelled', statusNote: 'Cancelling paid order manually' }
  });
  assert.equal(cancelPaid.status, 200);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 2);

  const expiredPaidCheck = await releaseExpiredUnpaidReservation({
    db: deps.db,
    FieldValue: deps.FieldValue,
    orderId: ordForPaid.json.order.id,
    nowMs: Date.now() + 40 * 60 * 1000
  });
  assert.equal(expiredPaidCheck.released, false);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 2);

  // 4. Concurrent cancellation vs payment-success webhook -> stock remains consistent (never Paid + stock restored)
  await deps.db.collection('products').doc('prod_bangle').update({ stock: 2 });
  const raceOrder = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust2-token' },
    body: {
      items: [{ productId: 'prod_bangle', qty: 1 }],
      customerName: 'Other User',
      phone: '9876500002',
      email: 'other@example.com',
      shippingAddress: { addr1: '20 Park St', city: 'Kolkata', state: 'West Bengal', pin: '700016' },
      idempotencyKey: 'p32-race-order-01'
    }
  });
  assert.equal(raceOrder.status, 201);
  assert.equal((await deps.db.collection('products').doc('prod_bangle').get()).data().stock, 1);

  const racePay = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust2-token' },
    body: { orderId: raceOrder.json.order.id, idempotencyKey: 'p32-race-pay-01' }
  });
  assert.equal(racePay.status, 201);
  // Move payment CREATED -> PENDING before concurrent webhook-vs-cancel race
  await deps.db.collection('payments').doc(racePay.json.payment.paymentId).update({ paymentStatus: 'PENDING' });

  const [cancelOutcome, webhookOutcome] = await Promise.all([
    invokeHandler(adminOrderById, {
      method: 'PATCH',
      url: `/api/admin/orders/${raceOrder.json.order.id}`,
      headers: { authorization: 'Bearer admin-token' },
      body: { fulfilmentStatus: 'Cancelled', statusNote: 'Concurrent cancel test' }
    }),
    invokeHandler(webhook, {
      method: 'POST',
      url: '/api/payments/webhook/payu',
      headers: { 'x-webhook-signature': 'sig-race' },
      body: {
        sigValid: true,
        eventId: 'evt_race_cancel_1',
        paymentId: racePay.json.payment.paymentId,
        orderId: raceOrder.json.order.id,
        currency: 'INR',
        amountPaise: racePay.json.payment.amountPaise,
        txnId: 'TXN_RACE_CANCEL_1'
      }
    })
  ]);

  const finalRaceOrder = (await deps.db.collection('orders').doc(raceOrder.json.order.id).get()).data();
  const finalBangleStock = (await deps.db.collection('products').doc('prod_bangle').get()).data().stock;
  assert.equal(cancelOutcome.status, 200);
  assert.equal(webhookOutcome.status, 200);
  if (finalRaceOrder.paymentStatus === 'Paid') {
    // Payment won first: order is Paid and stock was NOT restored by cancel
    assert.equal(finalBangleStock, 1);
  } else {
    // Cancel won first: stock was restored to 2, order stays Cancelled/Pending, and reconciliation was created
    assert.equal(finalRaceOrder.fulfilmentStatus, 'Cancelled');
    assert.equal(finalRaceOrder.paymentStatus, 'Pending');
    assert.equal(finalBangleStock, 2);
    assert.equal(webhookOutcome.json.reconciliationRequired, true);
  }
});

test('Phase 3.2 Cleanup Paths While NOT_CONFIGURED: admin orders & protected cleanup endpoint run cleanly without starvation', async () => {
  // Default unconfigured deps (PayU NOT_CONFIGURED)
  const unconfiguredDeps = createPhase3Fixture();
  const createDefault = createOrdersCreateHandler(unconfiguredDeps);
  const adminOrders = createAdminOrdersHandler(unconfiguredDeps);
  const cleanupEndpoint = createCleanupReservationsHandler(unconfiguredDeps);

  // Confirm POST /api/orders/create stops at 503 BEFORE createServerOrder when NOT_CONFIGURED
  const blockedOrder = await invokeHandler(createDefault, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'p32-unconf-gate'
    }
  });
  assert.equal(blockedOrder.status, 503);

  // Seed an expired unpaid reserved order + a fresh Paid order
  await unconfiguredDeps.db.collection('products').doc('prod_ring').update({ stock: 1 });
  await unconfiguredDeps.db.collection('orders').doc('ord_expired_unconf').set({
    customerUid: 'uid_c1',
    customerName: 'Priya Sen',
    email: 'priya@example.com',
    paymentStatus: 'Pending',
    fulfilmentStatus: 'New Order',
    status: 'New Order',
    inventoryReserved: true,
    items: [{ productId: 'prod_ring', qty: 2 }],
    paymentReservationExpiresAtIso: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    createdAt: { seconds: 1735001000, toMillis: () => 1735001000000 }
  });

  // GET /api/admin/orders triggers opportunistic cleanup even while payment provider is NOT_CONFIGURED
  const adminList = await invokeHandler(adminOrders, {
    method: 'GET',
    url: '/api/admin/orders',
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(adminList.status, 200);
  assert.equal((await unconfiguredDeps.db.collection('products').doc('prod_ring').get()).data().stock, 3);
  const releasedDoc = (await unconfiguredDeps.db.collection('orders').doc('ord_expired_unconf').get()).data();
  assert.equal(releasedDoc.fulfilmentStatus, 'Cancelled');
  assert.equal(releasedDoc.inventoryReserved, false);

  // Protected /api/internal/cleanup-reservations is idempotent on repeated invocations while NOT_CONFIGURED
  const oldSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'p32-cron-cleanup-secret-token-xyz';
  try {
    const c1 = await invokeHandler(cleanupEndpoint, {
      method: 'POST',
      url: '/api/internal/cleanup-reservations',
      headers: { authorization: 'Bearer p32-cron-cleanup-secret-token-xyz' }
    });
    const c2 = await invokeHandler(cleanupEndpoint, {
      method: 'POST',
      url: '/api/internal/cleanup-reservations',
      headers: { authorization: 'Bearer p32-cron-cleanup-secret-token-xyz' }
    });
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.equal((await unconfiguredDeps.db.collection('products').doc('prod_ring').get()).data().stock, 3);
  } finally {
    if (oldSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = oldSecret;
  }
});

test('Phase 3.2 Refund Transaction Integrity: concurrent completion/idempotency, no double-count/revert, bounds & spy check', async () => {
  let gatewayRefundCalls = 0;
  const spyProvider = {
    name: 'payu',
    isConfigured: () => false,
    getStatus: () => ({ configured: false, enabled: false, activeProvider: null, status: 'NOT_CONFIGURED', message: 'Unavailable' }),
    async createRefund() {
      gatewayRefundCalls++;
      return {};
    }
  };
  const deps = createPhase3Fixture(spyProvider);
  const createRefund = createAdminRefundsHandler(deps);
  const updateRefund = createAdminRefundByIdHandler(deps);

  // 1. Concurrent refund creation with SAME idempotencyKey -> creates exactly ONCE, pendingRefundsPaise incremented ONCE
  const [same1, same2] = await Promise.all([
    invokeHandler(createRefund, {
      method: 'POST',
      url: '/api/admin/refunds',
      headers: { authorization: 'Bearer admin-token' },
      body: { paymentId: 'pay_settled_1', amount: 1200, reason: 'Concurrent same-key check', idempotencyKey: 'p32-same-idem-key-1' }
    }),
    invokeHandler(createRefund, {
      method: 'POST',
      url: '/api/admin/refunds',
      headers: { authorization: 'Bearer admin-token' },
      body: { paymentId: 'pay_settled_1', amount: 1200, reason: 'Concurrent same-key check', idempotencyKey: 'p32-same-idem-key-1' }
    })
  ]);
  assert.deepEqual([same1.status, same2.status].sort((a, b) => a - b), [200, 201]);
  assert.equal(same1.json.refund.refundId, same2.json.refund.refundId);
  const payAfterCreate = (await deps.db.collection('payments').doc('pay_settled_1').get()).data();
  assert.equal(payAfterCreate.pendingRefundsPaise, 120000);

  // 2. Concurrent refund completion on same PENDING refund -> ONLY 1 succeeds, never double-counts or negatives pending
  const targetRefundId = same1.json.refund.refundId;
  const [compA, compB] = await Promise.all([
    invokeHandler(updateRefund, {
      method: 'PATCH',
      url: `/api/admin/refunds/${targetRefundId}`,
      headers: { authorization: 'Bearer admin-token' },
      body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: 'UTR_RACE_01' }
    }),
    invokeHandler(updateRefund, {
      method: 'PATCH',
      url: `/api/admin/refunds/${targetRefundId}`,
      headers: { authorization: 'Bearer admin-token' },
      body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: 'UTR_RACE_02' }
    })
  ]);
  assert.deepEqual([compA.status, compB.status].sort((a, b) => a - b), [200, 409]);
  const winnerComp = compA.status === 200 ? compA : compB;
  const loserComp = compA.status === 409 ? compA : compB;
  assert.equal(loserComp.json.error, 'INVALID_REFUND_TRANSITION');
  assert.equal(winnerComp.json.refund.originalReason, 'Concurrent same-key check');
  assert.equal(winnerComp.json.refund.confirmedByUid, 'uid_admin');
  assert.ok(winnerComp.json.refund.confirmedAtIso);
  assert.equal(gatewayRefundCalls, 0);

  const payAfterComp = (await deps.db.collection('payments').doc('pay_settled_1').get()).data();
  assert.equal(payAfterComp.refundedAmountPaise, 120000);
  assert.equal(payAfterComp.pendingRefundsPaise, 0);

  // 3. Re-completing or reverting COMPLETED refund is rejected
  const reComp = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${targetRefundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: 'UTR_REPLAY' }
  });
  assert.equal(reComp.status, 409);
  assert.equal(reComp.json.error, 'INVALID_REFUND_TRANSITION');

  const revertPending = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${targetRefundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'PENDING' }
  });
  assert.equal(revertPending.status, 400);
  assert.equal(revertPending.json.error, 'INVALID_REFUND_STATUS');

  // 4. Boundary-value paise check: 1 paise over remaining ₹2,000.00 (200000 paise) rejected
  const onePaiseOver = await invokeHandler(createRefund, {
    method: 'POST',
    url: '/api/admin/refunds',
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentId: 'pay_settled_1', amountPaise: 200001, reason: 'Over by 1 paise', idempotencyKey: 'p32-over-1-paise' }
  });
  assert.equal(onePaiseOver.status, 400);
  assert.equal(onePaiseOver.json.error, 'REFUND_EXCEEDS_REMAINING');

  // Exact remaining ₹2,000.00 (200000 paise) succeeds cleanly -> total equals captured ₹3,200.00
  const exactRem = await invokeHandler(createRefund, {
    method: 'POST',
    url: '/api/admin/refunds',
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentId: 'pay_settled_1', amountPaise: 200000, reason: 'Exact remaining balance', idempotencyKey: 'p32-exact-rem-01' }
  });
  assert.equal(exactRem.status, 201);
  const compExact = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${exactRem.json.refund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: 'UTR_EXACT_REM' }
  });
  assert.equal(compExact.status, 200);
  const settledFinal = (await deps.db.collection('payments').doc('pay_settled_1').get()).data();
  assert.equal(settledFinal.refundedAmountPaise, settledFinal.amountPaise);
  assert.equal(settledFinal.pendingRefundsPaise, 0);
  assert.equal(settledFinal.paymentStatus, 'REFUNDED');
  assert.equal(gatewayRefundCalls, 0);
});

test('Phase 3.3 Late Payment Reconciliation: detection, idempotency, concurrency, security, refund linkage, and manual resolution', async () => {
  const mockProvider = {
    name: 'payu',
    isConfigured: () => true,
    getStatus: () => ({ configured: true, enabled: true, activeProvider: 'payu', status: 'CONFIGURED', currency: 'INR', message: 'Ready' }),
    async verifyCallback({ payment, payload }) {
      if (payload?.badSig) return { verified: false, failureReason: 'Tampered callback' };
      return {
        verified: true,
        provider: 'payu',
        orderId: payment.orderId,
        currency: 'INR',
        amountPaise: payment.amountPaise,
        providerTransactionId: payload.txnId || `CB_${payment.paymentId}`,
        paymentMethod: 'UPI',
        status: 'SUCCESS'
      };
    },
    async verifyWebhook({ headers, body }) {
      if (headers['x-webhook-signature'] !== 'VALID_SIG') {
        const e = new Error('Invalid signature');
        e.statusCode = 401;
        e.code = 'INVALID_WEBHOOK_SIGNATURE';
        throw e;
      }
      return {
        valid: true,
        eventId: body.eventId,
        eventType: 'PAYMENT_SUCCESS',
        paymentId: body.paymentId,
        orderId: body.orderId,
        currency: 'INR',
        amountPaise: Number(body.amountPaise),
        providerTransactionId: body.txnId,
        paymentMethod: 'UPI',
        status: 'SUCCESS'
      };
    }
  };

  const deps = createPhase3Fixture(mockProvider);
  const createOrder = createOrdersCreateHandler(deps);
  const createPay = createPaymentsCreateHandler(deps);
  const getCustPay = createPaymentByIdHandler(deps);
  const verifyPay = createPaymentsVerifyHandler(deps);
  const webhook = createPaymentWebhookHandler(deps);
  const adminOrders = createAdminOrdersHandler(deps);
  const adminOrderById = createAdminOrderByIdHandler(deps);
  const adminRecs = createAdminReconciliationsHandler(deps);
  const adminRecById = createAdminReconciliationByIdHandler(deps);
  const updateRefund = createAdminRefundByIdHandler(deps);

  // Scenario A: Cancelled order receives concurrent webhook deliveries -> 1 reconciliation record, Cancelled & stock intact
  const ordA = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'p33-ord-cancel-a'
    }
  });
  assert.equal(ordA.status, 201);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 2);

  const payA = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: ordA.json.order.id, idempotencyKey: 'p33-pay-a' }
  });
  assert.equal(payA.status, 201);
  await deps.db.collection('payments').doc(payA.json.payment.paymentId).update({ paymentStatus: 'PENDING' });

  const cancelA = await invokeHandler(adminOrderById, {
    method: 'PATCH',
    url: `/api/admin/orders/${ordA.json.order.id}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Cancelled', statusNote: 'Cancelled before webhook arrived' }
  });
  assert.equal(cancelA.status, 200);
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);

  // Unverified webhook must NOT create reconciliation
  const unvWh = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'TAMPERED' },
    body: {
      eventId: 'evt_p33_unv',
      paymentId: payA.json.payment.paymentId,
      orderId: ordA.json.order.id,
      amountPaise: payA.json.payment.amountPaise,
      txnId: 'TXN_P33_UNV'
    }
  });
  assert.equal(unvWh.status, 401);
  assert.equal((await deps.db.collection('paymentReconciliations').get()).docs.length, 0);

  // Concurrent identical webhooks + distinct eventId same-txn retry -> strictly 1 reconciliation, order Cancelled, stock unchanged
  const [wh1, wh2, whDiffEvt] = await Promise.all([
    invokeHandler(webhook, {
      method: 'POST',
      url: '/api/payments/webhook/payu',
      headers: { 'x-webhook-signature': 'VALID_SIG' },
      body: {
        eventId: 'evt_p33_a1',
        paymentId: payA.json.payment.paymentId,
        orderId: ordA.json.order.id,
        amountPaise: payA.json.payment.amountPaise,
        txnId: 'TXN_P33_A'
      }
    }),
    invokeHandler(webhook, {
      method: 'POST',
      url: '/api/payments/webhook/payu',
      headers: { 'x-webhook-signature': 'VALID_SIG' },
      body: {
        eventId: 'evt_p33_a1',
        paymentId: payA.json.payment.paymentId,
        orderId: ordA.json.order.id,
        amountPaise: payA.json.payment.amountPaise,
        txnId: 'TXN_P33_A'
      }
    }),
    invokeHandler(webhook, {
      method: 'POST',
      url: '/api/payments/webhook/payu',
      headers: { 'x-webhook-signature': 'VALID_SIG' },
      body: {
        eventId: 'evt_p33_a2',
        paymentId: payA.json.payment.paymentId,
        orderId: ordA.json.order.id,
        amountPaise: payA.json.payment.amountPaise,
        txnId: 'TXN_P33_A'
      }
    })
  ]);
  assert.equal(wh1.status, 200);
  assert.equal(wh2.status, 200);
  assert.equal(whDiffEvt.status, 200);
  assert.equal((await deps.db.collection('paymentReconciliations').get()).docs.length, 1);

  const ordAAfter = (await deps.db.collection('orders').doc(ordA.json.order.id).get()).data();
  assert.equal(ordAAfter.fulfilmentStatus, 'Cancelled');
  assert.equal(ordAAfter.paymentStatus, 'Pending');
  assert.equal((await deps.db.collection('products').doc('prod_ring').get()).data().stock, 3);

  const payAAfter = (await deps.db.collection('payments').doc(payA.json.payment.paymentId).get()).data();
  assert.equal(payAAfter.paymentStatus, 'RECONCILIATION_REQUIRED');
  assert.equal(payAAfter.gatewayPaymentVerified, true);
  assert.equal(payAAfter.providerTransactionId, 'TXN_P33_A');
  const recAId = payAAfter.reconciliationId;

  // Same providerTransactionId on an unrelated payment must still fail 409 PROVIDER_TXN_ALREADY_USED
  const reuseOther = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'VALID_SIG' },
    body: {
      eventId: 'evt_p33_reuse_other',
      paymentId: 'pay_failed_1',
      orderId: 'ord_c2_unpaid',
      amountPaise: 229900,
      txnId: 'TXN_P33_A'
    }
  });
  assert.equal(reuseOther.status, 409);
  assert.equal(reuseOther.json.error, 'PROVIDER_TXN_ALREADY_USED');

  // Scenario B: Inventory-released expired order verified via callback -> creates reconciliation cleanly
  const ordB = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust2-token' },
    body: {
      items: [{ productId: 'prod_bangle', qty: 1 }],
      customerName: 'Other User',
      phone: '9876500002',
      email: 'other@example.com',
      shippingAddress: { addr1: '20 Park St', city: 'Kolkata', state: 'West Bengal', pin: '700016' },
      idempotencyKey: 'p33-ord-released-b'
    }
  });
  assert.equal(ordB.status, 201);
  const payB = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust2-token' },
    body: { orderId: ordB.json.order.id, idempotencyKey: 'p33-pay-b' }
  });
  await deps.db.collection('payments').doc(payB.json.payment.paymentId).update({ paymentStatus: 'PENDING' });
  await releaseExpiredUnpaidReservation({
    db: deps.db,
    FieldValue: deps.FieldValue,
    orderId: ordB.json.order.id,
    nowMs: Date.now() + 35 * 60 * 1000
  });
  assert.equal((await deps.db.collection('products').doc('prod_bangle').get()).data().stock, 2);

  const verifyB = await invokeHandler(verifyPay, {
    method: 'POST',
    url: '/api/payments/verify',
    headers: { authorization: 'Bearer cust2-token' },
    body: { paymentId: payB.json.payment.paymentId, txnId: 'TXN_P33_B' }
  });
  assert.equal(verifyB.status, 200);
  assert.equal(verifyB.json.reconciliationRequired, true);
  assert.equal(verifyB.json.orderSettled, false);
  const recBId = verifyB.json.reconciliationId;
  assert.equal((await deps.db.collection('paymentReconciliations').get()).docs.length, 2);
  assert.equal((await deps.db.collection('products').doc('prod_bangle').get()).data().stock, 2);

  // Admin access control checks on reconciliation endpoints (customers & spoofs blocked)
  assert.equal((await invokeHandler(adminRecs, { method: 'GET', url: '/api/admin/reconciliations' })).status, 401);
  assert.equal((await invokeHandler(adminRecs, { method: 'GET', url: '/api/admin/reconciliations', headers: { authorization: 'Bearer cust1-token' } })).status, 403);
  assert.equal((await invokeHandler(adminRecs, { method: 'GET', url: '/api/admin/reconciliations', headers: { authorization: 'Bearer spoof-admin' } })).status, 403);
  assert.equal((await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recAId}`,
    headers: { authorization: 'Bearer cust1-token' },
    body: { action: 'MANUAL_REVIEW_RESOLUTION', confirmManualResolution: true, reason: 'Unauthorized attempt' }
  })).status, 403);

  // Admin list/search/detail/admin-notes + verify internal adminNotes is NOT leaked to customer payment read
  const listAll = await invokeHandler(adminRecs, {
    method: 'GET',
    url: `/api/admin/reconciliations?search=TXN_P33_A&reconciliationStatus=PENDING_REVIEW`,
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(listAll.status, 200);
  assert.equal(listAll.json.items.length, 1);
  assert.equal(listAll.json.items[0].reconciliationId, recAId);

  const noteSave = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recAId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'ADD_NOTE', adminNotes: 'INTERNAL_ADMIN_RECON_NOTE_ONLY' }
  });
  assert.equal(noteSave.status, 200);
  assert.equal(noteSave.json.reconciliation.adminNotes, 'INTERNAL_ADMIN_RECON_NOTE_ONLY');

  const custPayView = await invokeHandler(getCustPay, {
    method: 'GET',
    url: `/api/payments/${payA.json.payment.paymentId}`,
    headers: { authorization: 'Bearer cust1-token' }
  });
  assert.equal(custPayView.status, 200);
  assert.equal(custPayView.json.payment.reconciliationRequired, true);
  assert.equal('adminNotes' in custPayView.json.payment, false);

  // Refund over remaining balance rejected + valid refund linkage + duplicate refund blocked + failed/completed transition integrity
  const overRecRefund = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recAId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'REFUND', amount: payAAfter.amount + 50, reason: 'Over-limit attempt', idempotencyKey: 'rec-ref-over-1' }
  });
  assert.equal(overRecRefund.status, 400);
  assert.equal(overRecRefund.json.error, 'REFUND_EXCEEDS_REMAINING');

  const linkRecRefund = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recAId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'REFUND', amount: payAAfter.amount, reason: 'Full refund for cancelled late order', idempotencyKey: 'rec-ref-full-1' }
  });
  assert.equal(linkRecRefund.status, 201);

  // Idempotent retry with SAME key returns 200, while DISTINCT key duplicate refund returns 409 RECONCILIATION_REFUND_ALREADY_PENDING
  const replayRecRefund = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recAId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'REFUND', amount: payAAfter.amount, reason: 'Full refund for cancelled late order', idempotencyKey: 'rec-ref-full-1' }
  });
  assert.equal(replayRecRefund.status, 200);

  const dupRecRefund = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recAId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'REFUND', amount: 100, reason: 'Duplicate attempt', idempotencyKey: 'rec-ref-dup-2' }
  });
  assert.equal(dupRecRefund.status, 409);

  // Complete refund manually -> reconciliation becomes REFUNDED while Cancelled order remains Cancelled!
  const completeRecRefund = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${linkRecRefund.json.refund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: 'UTR_P33_REFUND_A' }
  });
  assert.equal(completeRecRefund.status, 200);

  const recADetail = await invokeHandler(adminRecById, {
    method: 'GET',
    url: `/api/admin/reconciliations/${recAId}`,
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(recADetail.status, 200);
  assert.equal(recADetail.json.reconciliation.reconciliationStatus, 'REFUNDED');
  assert.equal(recADetail.json.order.fulfilmentStatus, 'Cancelled');

  // Scenario C: Manual resolution on recB requires confirmation & reason >= 10 chars, and leaves cancelled order Cancelled
  const shortReason = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recBId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'MANUAL_REVIEW_RESOLUTION', confirmManualResolution: true, reason: 'Too short' }
  });
  assert.equal(shortReason.status, 400);
  assert.equal(shortReason.json.error, 'MISSING_RESOLUTION_REASON');

  const manualResolved = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recBId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: {
      action: 'MANUAL_REVIEW_RESOLUTION',
      confirmManualResolution: true,
      resolutionReference: 'DESK_CASE_99',
      reason: 'Customer agreed to offline bank transfer outside site'
    }
  });
  assert.equal(manualResolved.status, 200);
  assert.equal(manualResolved.json.reconciliation.reconciliationStatus, 'MANUALLY_RESOLVED');
  assert.equal((await deps.db.collection('orders').doc(ordB.json.order.id).get()).data().fulfilmentStatus, 'Cancelled');

  // Scenario D: Normal active order continues settling cleanly via SUCCESS -> Paid
  const normalOrd = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'p33-normal-ord-1'
    }
  });
  const normalPay = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: normalOrd.json.order.id, idempotencyKey: 'p33-normal-pay-1' }
  });
  await deps.db.collection('payments').doc(normalPay.json.payment.paymentId).update({ paymentStatus: 'PENDING' });
  const normalVerify = await invokeHandler(verifyPay, {
    method: 'POST',
    url: '/api/payments/verify',
    headers: { authorization: 'Bearer cust1-token' },
    body: { paymentId: normalPay.json.payment.paymentId, txnId: 'TXN_P33_NORMAL' }
  });
  assert.equal(normalVerify.status, 200);
  assert.equal(normalVerify.json.reconciliationRequired, false);
  assert.equal(normalVerify.json.orderSettled, true);
  assert.equal((await deps.db.collection('orders').doc(normalOrd.json.order.id).get()).data().paymentStatus, 'Paid');

  // Firestore rules & indexes assertions for paymentReconciliations
  const root = path.resolve(import.meta.dirname, '..');
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert.match(rules, /match \/paymentReconciliations\/\{reconciliationId\}[\s\S]*?allow get, list: if isAdmin\(\);[\s\S]*?allow create, update, delete: if false;/);
  const indexes = fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8');
  assert.match(indexes, /"collectionGroup": "paymentReconciliations"/);
});

test('Phase 3.3.1 Security, Accounting & Concurrency Fixes (REV-01 to REV-07)', async () => {
  const mockProvider = {
    name: 'payu',
    isConfigured: () => true,
    getStatus: () => ({ configured: true, enabled: true, activeProvider: 'payu', status: 'CONFIGURED', currency: 'INR', message: 'Ready' }),
    async verifyCallback({ payment, payload }) {
      return {
        verified: true,
        provider: 'payu',
        orderId: payment.orderId,
        currency: 'INR',
        amountPaise: payment.amountPaise,
        providerTransactionId: payload.txnId || payment.providerTransactionId,
        paymentMethod: 'UPI',
        status: 'SUCCESS'
      };
    },
    async verifyWebhook({ headers, body }) {
      if (headers['x-webhook-signature'] !== 'VALID_SIG') {
        const e = new Error('Invalid sig');
        e.statusCode = 401;
        e.code = 'INVALID_WEBHOOK_SIGNATURE';
        throw e;
      }
      return {
        valid: true,
        eventId: body.eventId,
        eventType: 'PAYMENT_SUCCESS',
        paymentId: body.paymentId,
        orderId: body.orderId,
        currency: 'INR',
        amountPaise: Number(body.amountPaise),
        providerTransactionId: body.txnId,
        paymentMethod: 'UPI',
        status: 'SUCCESS'
      };
    }
  };

  const deps = createPhase3Fixture(mockProvider);
  const createOrder = createOrdersCreateHandler(deps);
  const createPay = createPaymentsCreateHandler(deps);
  const verifyPay = createPaymentsVerifyHandler(deps);
  const webhook = createPaymentWebhookHandler(deps);
  const adminPayments = createAdminPaymentsHandler(deps);
  const adminPaymentDetail = createAdminPaymentByIdHandler(deps);
  const adminOrderById = createAdminOrderByIdHandler(deps);
  const adminRecById = createAdminReconciliationByIdHandler(deps);
  const adminRecs = createAdminReconciliationsHandler(deps);
  const createRefund = createAdminRefundsHandler(deps);
  const updateRefund = createAdminRefundByIdHandler(deps);

  // Build cancelled order + late payment verification -> RECONCILIATION_REQUIRED
  const ordLate = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'rev01-ord-1'
    }
  });
  const payLate = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: ordLate.json.order.id, idempotencyKey: 'rev01-pay-1' }
  });
  await deps.db.collection('payments').doc(payLate.json.payment.paymentId).update({ paymentStatus: 'PENDING' });
  await invokeHandler(adminOrderById, {
    method: 'PATCH',
    url: `/api/admin/orders/${ordLate.json.order.id}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Cancelled', statusNote: 'Cancelled before late settlement' }
  });

  const whInit = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'VALID_SIG' },
    body: {
      eventId: 'evt_rev_init',
      paymentId: payLate.json.payment.paymentId,
      orderId: ordLate.json.order.id,
      amountPaise: payLate.json.payment.amountPaise,
      txnId: 'TXN_REV_01'
    }
  });
  assert.equal(whInit.status, 200);
  const recId = whInit.json.reconciliationId;
  const lockInitialCreatedAt = (await deps.db.collection('providerTransactions').doc('payu_TXN_REV_01').get()).data().createdAt.toMillis();

  // REV-04: Different providerTransactionId against already-verified payment rejected 409 PROVIDER_TXN_MISMATCH
  const badTxnReplay = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'VALID_SIG' },
    body: {
      eventId: 'evt_rev_mismatch_txn',
      paymentId: payLate.json.payment.paymentId,
      orderId: ordLate.json.order.id,
      amountPaise: payLate.json.payment.amountPaise,
      txnId: 'TXN_DIFFERENT_SPOOF'
    }
  });
  assert.equal(badTxnReplay.status, 409);
  assert.equal(badTxnReplay.json.error, 'PROVIDER_TXN_MISMATCH');

  // REV-04: Same txn re-encountered on callback preserves lock createdAt timestamp
  const cbSameTxn = await invokeHandler(verifyPay, {
    method: 'POST',
    url: '/api/payments/verify',
    headers: { authorization: 'Bearer cust1-token' },
    body: { paymentId: payLate.json.payment.paymentId, txnId: 'TXN_REV_01' }
  });
  assert.equal(cbSameTxn.status, 200);
  assert.equal(cbSameTxn.json.deduplicated, true);
  assert.equal((await deps.db.collection('providerTransactions').doc('payu_TXN_REV_01').get()).data().createdAt.toMillis(), lockInitialCreatedAt);

  // REV-03: Concurrent review + note appends preserve all history entries cleanly inside transactions
  await Promise.all([
    invokeHandler(adminRecById, {
      method: 'GET',
      url: `/api/admin/reconciliations/${recId}?markReviewed=1`,
      headers: { authorization: 'Bearer admin-token' }
    }),
    invokeHandler(adminRecById, {
      method: 'PATCH',
      url: `/api/admin/reconciliations/${recId}`,
      headers: { authorization: 'Bearer admin-token' },
      body: { action: 'ADD_NOTE', adminNotes: 'Concurrent review note' }
    })
  ]);
  const recAfterHist = (await deps.db.collection('paymentReconciliations').doc(recId).get()).data();
  assert.ok(recAfterHist.history.some(h => h.action === 'RECONCILIATION_REVIEWED'));
  assert.ok(recAfterHist.history.some(h => h.action === 'ADMIN_NOTE_ADDED'));

  // REV-05: Strict refund amount validation rejects fractional/zero/negative/unsafe/string amounts
  for (const badBody of [
    { paymentId: 'pay_settled_1', amountPaise: 100.5, reason: 'Fractional paise', idempotencyKey: 'rev05-bad-1' },
    { paymentId: 'pay_settled_1', amountPaise: '100', reason: 'String paise', idempotencyKey: 'rev05-bad-2' },
    { paymentId: 'pay_settled_1', amountPaise: 0, reason: 'Zero paise', idempotencyKey: 'rev05-bad-3' },
    { paymentId: 'pay_settled_1', amountPaise: -50, reason: 'Negative paise', idempotencyKey: 'rev05-bad-4' },
    { paymentId: 'pay_settled_1', amountPaise: Number.MAX_SAFE_INTEGER + 10, reason: 'Unsafe int', idempotencyKey: 'rev05-bad-5' },
    { paymentId: 'pay_settled_1', amount: 10.129, reason: 'Sub-paise decimal INR', idempotencyKey: 'rev05-bad-6' }
  ]) {
    const res = await invokeHandler(createRefund, {
      method: 'POST',
      url: '/api/admin/refunds',
      headers: { authorization: 'Bearer admin-token' },
      body: badBody
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'INVALID_REFUND_AMOUNT');
  }

  // REV-05: Legacy normalization preserves verified status for legacy SUCCESS/refunded, never for unverified CREATED/FAILED
  const legacySucc = normalizePaymentRecord('leg_s', { paymentStatus: 'SUCCESS', amount: 500 });
  assert.equal(legacySucc.gatewayPaymentVerified, true);
  assert.equal(normalizePaymentRecord('leg_pr', { paymentStatus: 'PARTIALLY_REFUNDED', amount: 500, refundedAmountPaise: 10000 }).gatewayPaymentVerified, true);
  assert.equal(normalizePaymentRecord('leg_fr', { paymentStatus: 'REFUNDED', amount: 500, refundedAmountPaise: 50000 }).gatewayPaymentVerified, true);
  assert.equal(normalizePaymentRecord('leg_cr', { paymentStatus: 'CREATED', amount: 500 }).gatewayPaymentVerified, false);

  // REV-07 (#6): Failed refund restores RECONCILIATION_REQUIRED payment & PENDING_REVIEW reconciliation
  const recRefundFail = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'REFUND', amountPaise: 50000, reason: 'Test failed payout', idempotencyKey: 'rev-fail-ref-01' }
  });
  assert.equal(recRefundFail.status, 201);

  // REV-01: Delayed webhook replay DURING REFUND_PENDING returns 200 deduplicated without mutating refund/rec state
  const whDuringPending = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'VALID_SIG' },
    body: {
      eventId: 'evt_rev_during_ref_pending',
      paymentId: payLate.json.payment.paymentId,
      orderId: ordLate.json.order.id,
      amountPaise: payLate.json.payment.amountPaise,
      txnId: 'TXN_REV_01'
    }
  });
  assert.equal(whDuringPending.status, 200);
  assert.equal(whDuringPending.json.deduplicated, true);
  assert.equal((await deps.db.collection('payments').doc(payLate.json.payment.paymentId).get()).data().paymentStatus, 'REFUND_PENDING');

  // Mark refund FAILED -> restores RECONCILIATION_REQUIRED & PENDING_REVIEW (never marks SUCCESS!)
  const failMark = await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${recRefundFail.json.refund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'FAILED', note: 'Bank transfer bounced' }
  });
  assert.equal(failMark.status, 200);
  assert.equal((await deps.db.collection('payments').doc(payLate.json.payment.paymentId).get()).data().paymentStatus, 'RECONCILIATION_REQUIRED');
  assert.equal((await deps.db.collection('paymentReconciliations').doc(recId).get()).data().reconciliationStatus, 'PENDING_REVIEW');

  // REV-01: Partial refund (₹500 = 50000 paise) completed -> delayed webhook returns deduplicated, payment stays PARTIALLY_REFUNDED
  const partRef = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'REFUND', amountPaise: 50000, reason: 'Partial refund', idempotencyKey: 'rev-part-ref-01' }
  });
  assert.equal(partRef.status, 201);
  await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${partRef.json.refund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: 'UTR_PART_01' }
  });
  const whDuringPartial = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'VALID_SIG' },
    body: {
      eventId: 'evt_rev_during_partial',
      paymentId: payLate.json.payment.paymentId,
      orderId: ordLate.json.order.id,
      amountPaise: payLate.json.payment.amountPaise,
      txnId: 'TXN_REV_01'
    }
  });
  assert.equal(whDuringPartial.status, 200);
  assert.equal(whDuringPartial.json.deduplicated, true);
  assert.equal((await deps.db.collection('payments').doc(payLate.json.payment.paymentId).get()).data().paymentStatus, 'PARTIALLY_REFUNDED');

  // Complete remaining refund -> payment REFUNDED & rec REFUNDED -> delayed webhook & callback return deduplicated!
  const remPaise = payLate.json.payment.amountPaise - 50000;
  const fullRemRef = await invokeHandler(adminRecById, {
    method: 'PATCH',
    url: `/api/admin/reconciliations/${recId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { action: 'REFUND', amountPaise: remPaise, reason: 'Remaining full refund', idempotencyKey: 'rev-full-rem-01' }
  });
  assert.equal(fullRemRef.status, 201);
  await invokeHandler(updateRefund, {
    method: 'PATCH',
    url: `/api/admin/refunds/${fullRemRef.json.refund.refundId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { refundStatus: 'COMPLETED', confirmManualRefund: true, providerRefundReference: 'UTR_FULL_02' }
  });
  assert.equal((await deps.db.collection('payments').doc(payLate.json.payment.paymentId).get()).data().paymentStatus, 'REFUNDED');
  assert.equal((await deps.db.collection('paymentReconciliations').doc(recId).get()).data().reconciliationStatus, 'REFUNDED');

  const whAfterFullRefund = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'VALID_SIG' },
    body: {
      eventId: 'evt_rev_after_refunded',
      paymentId: payLate.json.payment.paymentId,
      orderId: ordLate.json.order.id,
      amountPaise: payLate.json.payment.amountPaise,
      txnId: 'TXN_REV_01'
    }
  });
  assert.equal(whAfterFullRefund.status, 200);
  assert.equal(whAfterFullRefund.json.deduplicated, true);
  assert.equal(whAfterFullRefund.json.paymentStatus, 'REFUNDED');
  assert.equal((await deps.db.collection('paymentReconciliations').doc(recId).get()).data().reconciliationStatus, 'REFUNDED');

  // REV-04 & REV-07: Concurrent manual resolution vs refund creation on second reconciliation case -> mutually exclusive, no orphan refund
  const ordLate2 = await invokeHandler(createOrder, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust2-token' },
    body: {
      items: [{ productId: 'prod_bangle', qty: 1 }],
      customerName: 'Other User',
      phone: '9876500002',
      email: 'other@example.com',
      shippingAddress: { addr1: '20 Park St', city: 'Kolkata', state: 'West Bengal', pin: '700016' },
      idempotencyKey: 'rev-conc-ord-2'
    }
  });
  const payLate2 = await invokeHandler(createPay, {
    method: 'POST',
    url: '/api/payments/create',
    headers: { authorization: 'Bearer cust2-token' },
    body: { orderId: ordLate2.json.order.id, idempotencyKey: 'rev-conc-pay-2' }
  });
  await deps.db.collection('payments').doc(payLate2.json.payment.paymentId).update({ paymentStatus: 'PENDING' });
  await invokeHandler(adminOrderById, {
    method: 'PATCH',
    url: `/api/admin/orders/${ordLate2.json.order.id}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Cancelled', statusNote: 'Cancelled before late payment 2' }
  });
  const whLate2 = await invokeHandler(webhook, {
    method: 'POST',
    url: '/api/payments/webhook/payu',
    headers: { 'x-webhook-signature': 'VALID_SIG' },
    body: {
      eventId: 'evt_rev_late2',
      paymentId: payLate2.json.payment.paymentId,
      orderId: ordLate2.json.order.id,
      amountPaise: payLate2.json.payment.amountPaise,
      txnId: 'TXN_REV_02'
    }
  });
  const recId2 = whLate2.json.reconciliationId;

  // Run manual resolve vs refund link concurrently -> wait sequentially if manual wins, refund fails 409; or if refund wins, manual fails 409
  const [raceManual, raceRef] = await Promise.all([
    invokeHandler(adminRecById, {
      method: 'PATCH',
      url: `/api/admin/reconciliations/${recId2}`,
      headers: { authorization: 'Bearer admin-token' },
      body: { action: 'MANUAL_REVIEW_RESOLUTION', confirmManualResolution: true, reason: 'Concurrent manual resolution race check' }
    }),
    invokeHandler(adminRecById, {
      method: 'PATCH',
      url: `/api/admin/reconciliations/${recId2}`,
      headers: { authorization: 'Bearer admin-token' },
      body: { action: 'REFUND', amount: 100, reason: 'Concurrent refund attempt', idempotencyKey: 'rev-conc-ref-2' }
    })
  ]);
  const racePair = [raceManual.status, raceRef.status].sort((a, b) => a - b);
  assert.deepEqual(racePair, [200, 409].includes(raceManual.status) && raceRef.status === 201 ? [201, 409] : [200, 409]);

  // Direct test: refund attempt against MANUALLY_RESOLVED strictly fails 409
  if (raceManual.status === 200) {
    const postManualRef = await invokeHandler(createRefund, {
      method: 'POST',
      url: '/api/admin/refunds',
      headers: { authorization: 'Bearer admin-token' },
      body: { paymentId: payLate2.json.payment.paymentId, amount: 100, reason: 'Blocked post manual', idempotencyKey: 'rev-post-manual-1' }
    });
    assert.equal(postManualRef.status, 409);
    assert.equal(postManualRef.json.error, 'RECONCILIATION_ALREADY_RESOLVED');
  }

  // REV-06: Normalized reconciliation returned in GET /api/admin/payments/:id & status-filtered paginated list
  const payDetail = await invokeHandler(adminPaymentDetail, {
    method: 'GET',
    url: `/api/admin/payments/${payLate2.json.payment.paymentId}`,
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(payDetail.status, 200);
  assert.equal(payDetail.json.reconciliation.reconciliationId, recId2);
  assert.ok('createdAtIso' in payDetail.json.reconciliation);

  // REV-02: Verify exact payment summary math on controlled snapshot (normal + recon + pending + partial + full + failed + unverified)
  const acctDb = new MockFirestore({
    payments: {
      p_norm: { amountPaise: 100000, refundedAmountPaise: 0, pendingRefundsPaise: 0, paymentStatus: 'SUCCESS', gatewayPaymentVerified: true, createdAt: { seconds: 100, toMillis: () => 100000 } },
      p_rec: { amountPaise: 200000, refundedAmountPaise: 0, pendingRefundsPaise: 0, paymentStatus: 'RECONCILIATION_REQUIRED', reconciliationRequired: true, gatewayPaymentVerified: true, createdAt: { seconds: 90, toMillis: () => 90000 } },
      p_pend: { amountPaise: 150000, refundedAmountPaise: 0, pendingRefundsPaise: 50000, paymentStatus: 'REFUND_PENDING', gatewayPaymentVerified: true, createdAt: { seconds: 80, toMillis: () => 80000 } },
      p_part: { amountPaise: 120000, refundedAmountPaise: 40000, pendingRefundsPaise: 0, paymentStatus: 'PARTIALLY_REFUNDED', createdAt: { seconds: 70, toMillis: () => 70000 } },
      p_full: { amountPaise: 80000, refundedAmountPaise: 80000, pendingRefundsPaise: 0, paymentStatus: 'REFUNDED', createdAt: { seconds: 60, toMillis: () => 60000 } },
      p_fail: { amountPaise: 90000, refundedAmountPaise: 0, pendingRefundsPaise: 0, paymentStatus: 'FAILED', createdAt: { seconds: 50, toMillis: () => 50000 } },
      p_unv: { amountPaise: 50000, refundedAmountPaise: 0, pendingRefundsPaise: 0, paymentStatus: 'CREATED', createdAt: { seconds: 40, toMillis: () => 40000 } }
    }
  });
  const acctList = await invokeHandler(createAdminPaymentsHandler({ ...deps, db: acctDb }), {
    method: 'GET',
    url: '/api/admin/payments?paymentStatus=RECONCILIATION_REQUIRED',
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(acctList.status, 200);
  assert.equal(acctList.json.items.length, 1);
  assert.equal(acctList.json.summary.grossCapturedInr, 6500);
  assert.equal(acctList.json.summary.completedRefundedInr, 1200);
  assert.equal(acctList.json.summary.pendingRefundsInr, 500);
  assert.equal(acctList.json.summary.reconciliationHeldInr, 2000);
  assert.equal(acctList.json.summary.netCollectedInr, 5300);
});
