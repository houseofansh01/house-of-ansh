import test from 'node:test';
import assert from 'node:assert/strict';
import { MockAdminAuth, MockFieldValue, MockFirestore } from './helpers/mock-firebase.js';
import { invokeHandler } from './helpers/mock-http.js';
import { createOrdersCreateHandler } from '../api/orders/create.js';
import { createMyOrdersHandler } from '../api/orders/my.js';
import { createCustomerReturnsHandler } from '../api/returns/index.js';
import { createAdminOrdersHandler } from '../api/admin/orders/index.js';
import { createAdminOrderByIdHandler } from '../api/admin/orders/[id].js';
import { createAdminReturnsHandler } from '../api/admin/returns/index.js';
import { FULFILMENT_STATUSES } from '../lib/server/business-rules.js';

function createOrderTestDeps() {
  const adminAuth = new MockAdminAuth({
    'cust1-token': { uid: 'uid_c1', email: 'priya@example.com', email_verified: true },
    'cust2-token': { uid: 'uid_c2', email: 'other@example.com', email_verified: true },
    'admin-token': { uid: 'uid_admin', email: 'House.of.ansh01@gmail.com', email_verified: true, admin: true }
  });

  const db = new MockFirestore({
    products: {
      prod_ring: {
        name: 'Royal Silver Ring',
        price: 1800,
        availability: 'in-stock',
        categories: ['forher']
      },
      prod_mto: {
        name: 'Virasat Heritage Choker',
        price: 4200,
        availability: 'made-to-order',
        categories: ['virasat']
      },
      prod_oos: {
        name: 'Sold Out Brooch',
        price: 1200,
        availability: 'out-of-stock',
        categories: ['forhim']
      }
    },
    coupons: {
      FESTIVE10: { code: 'FESTIVE10', type: 'percent', value: 10, status: 'active', uses: 4 }
    },
    orders: {
      legacy_ord_1: {
        customerName: 'Priya Sen',
        email: 'priya@example.com',
        phone: '9876500001',
        item: 'Legacy Chain',
        amount: 2500,
        discount: 500,
        couponCode: 'FESTIVE10',
        shippingCharge: 299,
        totalAmount: 2299,
        status: 'delivered',
        paymentStatus: 'paid',
        adminNotes: 'INTERNAL_COST_NOTE',
        cost: 1200,
        createdAt: { seconds: 1730000000, toMillis: () => 1730000000000 }
      },
      other_cust_ord: {
        customerUid: 'uid_c2',
        customerName: 'Other Customer',
        email: 'other@example.com',
        phone: '9876500002',
        item: 'Other Cufflink',
        amount: 3500,
        totalAmount: 3500,
        status: 'confirmed',
        paymentStatus: 'Pending',
        createdAt: { seconds: 1730001000, toMillis: () => 1730001000000 }
      }
    },
    returns: {
      legacy_ret_1: {
        uid: 'uid_c1',
        orderNumber: 'CY_ORD_1',
        itemName: 'Legacy Chain',
        reason: 'Size mismatch',
        details: 'Need resize',
        status: 'open',
        createdAt: { seconds: 1730100000, toMillis: () => 1730100000000 }
      }
    }
  });

  return { adminAuth, db, FieldValue: MockFieldValue, allowUnconfiguredOrderForTest: true };
}

test('Orders: ignores spoofed prices/totals/paymentStatus and calculates totals from Firestore server-side', async () => {
  const deps = createOrderTestDeps();
  const createHandler = createOrdersCreateHandler(deps);

  // COD requests must be explicitly rejected
  const codAttempt = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1, variant: 'Oxidised', size: 'Free' }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      paymentMethod: 'COD'
    }
  });
  assert.equal(codAttempt.status, 400);
  assert.equal(codAttempt.json.error, 'COD_DISABLED');

  const res = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1, price: 1, unitPrice: 1, variant: 'Oxidised', size: 'Free' }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      // Untrusted client tamper attempts (server ignores these financial/status fields):
      totalAmount: 1,
      shippingCharge: 0,
      discount: 1799,
      paymentStatus: 'Paid',
      idempotencyKey: 'idem-order-key-001'
    }
  });

  assert.equal(res.status, 201);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.deduplicated, false);
  const ord = res.json.order;
  assert.equal(ord.merchandiseSubtotal, 1800);
  assert.equal(ord.shippingCharge, 299);
  assert.equal(ord.discount, 0);
  assert.equal(ord.totalAmount, 2099);
  assert.equal(ord.paymentStatus, 'Pending');
  assert.equal(ord.fulfilmentStatus, 'New Order');
  assert.equal(ord.items[0].productId, 'prod_ring');
  assert.equal(ord.items[0].unitPrice, 1800);
  assert.equal(ord.adminNotes, undefined);

  // Idempotency: identical replay returns existing order without duplicating
  const dup = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1, variant: 'Oxidised', size: 'Free' }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'idem-order-key-001'
    }
  });
  assert.equal(dup.status, 200);
  assert.equal(dup.json.deduplicated, true);
  assert.equal(dup.json.order.id, ord.id);

  // Verify Made-to-Order sets advancePaymentRequired and free shipping >= 2999
  const mtoRes = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_mto', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'idem-order-key-002'
    }
  });
  assert.equal(mtoRes.status, 201);
  assert.equal(mtoRes.json.order.merchandiseSubtotal, 4200);
  assert.equal(mtoRes.json.order.shippingCharge, 0);
  assert.equal(mtoRes.json.order.availability, 'made-to-order');
  assert.equal(mtoRes.json.order.advancePaymentRequired, true);
});

test('Orders validation: rejects invalid productId, out-of-stock item, and invalid quantity', async () => {
  const deps = createOrderTestDeps();
  const createHandler = createOrdersCreateHandler(deps);

  const missingProd = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'nonexistent_id', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'idem-missing-prod-1'
    }
  });
  assert.equal(missingProd.status, 404);
  assert.equal(missingProd.json.error, 'PRODUCT_NOT_FOUND');

  const oosProd = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_oos', qty: 1 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'idem-oos-prod-1'
    }
  });
  assert.equal(oosProd.status, 409);
  assert.equal(oosProd.json.error, 'PRODUCT_OUT_OF_STOCK');

  const badQty = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: -2 }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'idem-bad-qty-1'
    }
  });
  assert.equal(badQty.status, 400);
  assert.equal(badQty.json.error, 'INVALID_QUANTITY');
});

test('Orders isolation & data preservation: customer reads only own orders + historical records untouched', async () => {
  const deps = createOrderTestDeps();
  const myHandler = createMyOrdersHandler(deps);

  const c1 = await invokeHandler(myHandler, {
    method: 'GET',
    url: '/api/orders/my',
    headers: { authorization: 'Bearer cust1-token' }
  });
  assert.equal(c1.status, 200);
  const ids = c1.json.orders.map(o => o.id);
  assert.ok(ids.includes('legacy_ord_1'), 'Should include historical email-matched order');
  assert.ok(!ids.includes('other_cust_ord'), 'Must NOT include another customer order');

  const legacy = c1.json.orders.find(o => o.id === 'legacy_ord_1');
  assert.equal(legacy.discount, 500);
  assert.equal(legacy.couponCode, 'FESTIVE10');
  assert.equal(legacy.adminNotes, undefined);
  assert.equal(legacy.cost, undefined);

  // Historical coupons collection remains untouched
  const couponDoc = await deps.db.collection('coupons').doc('FESTIVE10').get();
  assert.equal(couponDoc.exists, true);
  assert.equal(couponDoc.data().uses, 4);
});

test('Manual fulfilment & status separation: all 10 statuses, tracking, history, and blocking manual Paid on online orders', async () => {
  const deps = createOrderTestDeps();
  const createHandler = createOrdersCreateHandler(deps);
  const adminList = createAdminOrdersHandler(deps);
  const adminById = createAdminOrderByIdHandler(deps);

  const created = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1, variant: 'Oxidised', size: 'Free' }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'idem-fulfil-test-1'
    }
  });
  const oid = created.json.order.id;

  // Walk full valid fulfilment + return lifecycle (Cancelled tested separately on a second order)
  const forwardAndReturnPath = [
    'Confirmed',
    'Processing',
    'Ready to Ship',
    'Shipped',
    'Out for Delivery',
    'Delivered',
    'Return Requested',
    'Returned'
  ];
  for (const nextStatus of forwardAndReturnPath) {
    const patch = await invokeHandler(adminById, {
      method: 'PATCH',
      url: `/api/admin/orders/${oid}`,
      headers: { authorization: 'Bearer admin-token' },
      body: {
        fulfilmentStatus: nextStatus,
        courier: 'BlueDart Manual',
        tracking: 'BD123456789',
        dispatchDate: '2026-12-27',
        estimatedDeliveryDate: '2026-12-30',
        deliveryNotes: 'Fragile silver clasp',
        statusNote: `Moved to ${nextStatus}`
      }
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.json.order.fulfilmentStatus, nextStatus);
    assert.equal(patch.json.order.paymentStatus, 'Pending', 'Fulfilment update must NEVER auto-mark online order Paid');
  }

  // Attempting to manually set Paid on an online order MUST fail with 400 PAYMENT_VERIFICATION_REQUIRED
  const illegalPaid = await invokeHandler(adminById, {
    method: 'PATCH',
    url: `/api/admin/orders/${oid}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentStatus: 'Paid', confirmOfflineManualPayment: true }
  });
  assert.equal(illegalPaid.status, 400);
  assert.equal(illegalPaid.json.error, 'PAYMENT_VERIFICATION_REQUIRED');

  // Verify immutable status history + audit logs + customer visibility of tracking (without adminNotes)
  const detail = await invokeHandler(adminById, {
    method: 'GET',
    url: `/api/admin/orders/${oid}`,
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.order.statusHistory.length, forwardAndReturnPath.length + 1);
  assert.equal(detail.json.order.tracking, 'BD123456789');

  const logs = await deps.db.collection('adminAuditLogs').get();
  assert.ok(logs.size >= 8);

  // Also test Cancelled transition cleanly on a dedicated order
  const cancellable = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1, variant: 'Oxidised', size: 'Free' }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      idempotencyKey: 'idem-cancel-test-1'
    }
  });
  const cancelPatch = await invokeHandler(adminById, {
    method: 'PATCH',
    url: `/api/admin/orders/${cancellable.json.order.id}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Cancelled', statusNote: 'Customer cancelled before dispatch' }
  });
  assert.equal(cancelPatch.status, 200);
  assert.equal(cancelPatch.json.order.fulfilmentStatus, 'Cancelled');

  // Offline order creation and explicit manual offline payment recording work cleanly
  const offlineRes = await invokeHandler(adminList, {
    method: 'POST',
    url: '/api/admin/orders',
    headers: { authorization: 'Bearer admin-token' },
    body: {
      customerName: 'Boutique Guest',
      item: 'Bespoke Silver Kadha',
      amount: 5500,
      paymentMethod: 'Cash',
      paymentStatus: 'Pending',
      fulfilmentStatus: 'Confirmed'
    }
  });
  assert.equal(offlineRes.status, 201);
  const offId = offlineRes.json.order.id;

  const offlinePay = await invokeHandler(adminById, {
    method: 'PATCH',
    url: `/api/admin/orders/${offId}`,
    headers: { authorization: 'Bearer admin-token' },
    body: { paymentStatus: 'Paid', paymentReference: 'CASH-RECEIPT-88', confirmOfflineManualPayment: true }
  });
  assert.equal(offlinePay.status, 200);
  assert.equal(offlinePay.json.order.paymentStatus, 'Paid');
  assert.equal(offlinePay.json.order.paymentReference, 'CASH-RECEIPT-88');

  // Unified Returns check: preserves historical `returns` + new `returnRequests`
  const custRetCreate = await invokeHandler(createCustomerReturnsHandler(deps), {
    method: 'POST',
    url: '/api/returns',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: oid, item: 'Royal Silver Ring', type: 'exchange', reason: 'Size issue', notes: 'Need next size' }
  });
  assert.equal(custRetCreate.status, 201);

  const adminRetList = await invokeHandler(createAdminReturnsHandler(deps), {
    method: 'GET',
    url: '/api/admin/returns',
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(adminRetList.status, 200);
  const collections = adminRetList.json.returns.map(r => r.sourceCollection);
  assert.ok(collections.includes('returns'));
  assert.ok(collections.includes('returnRequests'));
});

test('Coupons rejection, cross-customer return guard, and admin search/filter pagination', async () => {
  const deps = createOrderTestDeps();
  const createHandler = createOrdersCreateHandler(deps);
  const returnsHandler = createCustomerReturnsHandler(deps);
  const adminOrdersHandler = createAdminOrdersHandler(deps);

  // Coupon codes rejected cleanly while historical coupons stay untouched
  const couponTry = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-token' },
    body: {
      items: [{ productId: 'prod_ring', qty: 1, variant: 'Oxidised', size: 'Free' }],
      customerName: 'Priya Sen',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Elgin Rd', city: 'Kolkata', state: 'West Bengal', pin: '700020' },
      couponCode: 'FESTIVE10'
    }
  });
  assert.equal(couponTry.status, 400);
  assert.equal(couponTry.json.error, 'COUPONS_DISABLED');

  // Customer 1 cannot file a return against Customer 2's order
  const crossReturn = await invokeHandler(returnsHandler, {
    method: 'POST',
    url: '/api/returns',
    headers: { authorization: 'Bearer cust1-token' },
    body: { orderId: 'other_cust_ord', item: 'Other Cufflink', type: 'return', reason: 'Wrong item' }
  });
  assert.equal(crossReturn.status, 403);
  assert.equal(crossReturn.json.error, 'FORBIDDEN');

  // Admin Orders search & pagination filter
  const searchRes = await invokeHandler(adminOrdersHandler, {
    method: 'GET',
    url: '/api/admin/orders?page=1&limit=1&search=Priya&paymentStatus=Paid',
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.json.items.length, 1);
  assert.equal(searchRes.json.items[0].id, 'legacy_ord_1');
  assert.equal(searchRes.json.pagination.totalFiltered, 1);
});
