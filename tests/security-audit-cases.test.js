import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MockAdminAuth, MockFieldValue, MockFirestore } from './helpers/mock-firebase.js';
import { invokeHandler } from './helpers/mock-http.js';
import { createOrdersCreateHandler } from '../api/orders/create.js';
import { createMyOrdersHandler } from '../api/orders/my.js';
import { createCustomerProfileHandler } from '../api/customers/profile.js';
import { createCustomerReturnsHandler } from '../api/returns/index.js';
import { createAdminOrdersHandler } from '../api/admin/orders/index.js';
import { createAdminOrderByIdHandler } from '../api/admin/orders/[id].js';
import {
  escHtml,
  safeTrackingHref,
  sanitizeRedirectTarget
} from '../lib/shared/security-helpers.js';

function createSecurityFixture() {
  const adminAuth = new MockAdminAuth({
    'cust1-verified': {
      uid: 'uid_c1',
      email: 'priya@example.com',
      email_verified: true
    },
    'cust1-unverified': {
      uid: 'uid_unverified',
      email: 'priya@example.com',
      email_verified: false
    },
    'cust2-verified': {
      uid: 'uid_c2',
      email: 'other@example.com',
      email_verified: true
    },
    'admin-token': {
      uid: 'uid_admin',
      email: 'House.of.ansh01@gmail.com',
      email_verified: true,
      admin: true
    }
  });

  const db = new MockFirestore({
    customers: {
      legacy_priya: {
        name: 'Priya Legacy',
        email: 'priya@example.com',
        phone: '+919876500001',
        addr1: '10 Park Street',
        city: 'Kolkata',
        state: 'West Bengal',
        pin: '700016',
        firebaseSecret: 'EXPOSED_LEGACY_SECRET'
      }
    },
    products: {
      prod_limited: {
        name: 'Limited Silver Kada',
        price: 3500,
        availability: 'in-stock',
        stock: 1,
        categories: ['virasat']
      },
      prod_unlimited: {
        name: 'Crafted Silver Studs',
        price: 2200,
        availability: 'made-to-order',
        categories: ['forher']
      }
    },
    orders: {
      ord_legacy_email_only: {
        customerName: 'Priya Legacy',
        email: 'priya@example.com',
        phone: '+919876500001',
        address: '10 Park Street, Kolkata',
        item: 'Heritage Payal',
        amount: 3200,
        totalAmount: 3200,
        status: 'Delivered',
        paymentStatus: 'Paid',
        adminNotes: 'SECRET_MARGIN_42_PERCENT',
        cost: 1400,
        createdAt: { seconds: 1730000000, toMillis: () => 1730000000000 }
      },
      ord_uid_only_c1: {
        customerUid: 'uid_unverified',
        customerName: 'UID Bound Order',
        email: 'other@example.com',
        phone: '+919876500099',
        item: 'UID Bracelet',
        amount: 1999,
        totalAmount: 2298,
        status: 'New Order',
        paymentStatus: 'Pending',
        createdAt: { seconds: 1730000500, toMillis: () => 1730000500000 }
      },
      ord_c2: {
        customerUid: 'uid_c2',
        customerName: 'Other Buyer',
        email: 'other@example.com',
        phone: '+919876500002',
        item: 'Silver Ring',
        amount: 2000,
        shippingCharge: 299,
        totalAmount: 2299,
        status: 'New Order',
        paymentStatus: 'Pending',
        adminNotes: 'INTERNAL_VIP_FLAG',
        cost: 700,
        createdAt: { seconds: 1730001000, toMillis: () => 1730001000000 }
      }
    },
    returnRequests: {
      ret_legacy_priya: {
        orderId: 'ord_legacy_email_only',
        email: 'priya@example.com',
        orderDisplayId: 'LEGACY_P',
        item: 'Heritage Payal',
        reason: 'Polish',
        status: 'pending',
        createdAt: { seconds: 1730001500, toMillis: () => 1730001500000 }
      },
      ret_c2: {
        uid: 'uid_c2',
        orderId: 'ord_c2',
        orderDisplayId: 'ORD_C2',
        item: 'Silver Ring',
        reason: 'Wrong item',
        status: 'pending',
        createdAt: { seconds: 1730002000, toMillis: () => 1730002000000 }
      }
    }
  });

  return { adminAuth, db, FieldValue: MockFieldValue, allowUnconfiguredOrderForTest: true };
}

test('SEC-01: unverified email blocked from claiming legacy orders/profiles/returns; verified & UID access preserved', async () => {
  const deps = createSecurityFixture();
  const myOrders = createMyOrdersHandler(deps);
  const profileHandler = createCustomerProfileHandler(deps);
  const returnsHandler = createCustomerReturnsHandler(deps);

  // Unverified user cannot read email-matched legacy order, STILL sees own UID-bound order
  const unvOrders = await invokeHandler(myOrders, {
    method: 'GET',
    url: '/api/orders/my',
    headers: { authorization: 'Bearer cust1-unverified' }
  });
  assert.equal(unvOrders.status, 200);
  assert.equal(unvOrders.json.orders.some(o => o.id === 'ord_legacy_email_only'), false);
  assert.equal(unvOrders.json.orders.some(o => o.id === 'ord_uid_only_c1'), true);

  // Unverified user cannot merge or view legacy customer profile
  const unvProf = await invokeHandler(profileHandler, {
    method: 'GET',
    url: '/api/customers/profile',
    headers: { authorization: 'Bearer cust1-unverified' }
  });
  assert.equal(unvProf.status, 200);
  assert.equal(unvProf.json.profile, null);

  // Unverified user cannot view or file return against email-matched legacy order
  const unvRetList = await invokeHandler(returnsHandler, {
    method: 'GET',
    url: '/api/returns',
    headers: { authorization: 'Bearer cust1-unverified' }
  });
  assert.equal(unvRetList.status, 200);
  assert.equal(unvRetList.json.returns.some(r => r.id === 'ret_legacy_priya'), false);

  const unvRetPost = await invokeHandler(returnsHandler, {
    method: 'POST',
    url: '/api/returns',
    headers: { authorization: 'Bearer cust1-unverified' },
    body: { orderId: 'ord_legacy_email_only', item: 'Heritage Payal', type: 'return', reason: 'Spoof' }
  });
  assert.equal(unvRetPost.status, 403);
  assert.equal(unvRetPost.json.error, 'FORBIDDEN');

  // Verified email user CAN claim legacy records & recover profile cleanly without exposing secrets
  const verOrders = await invokeHandler(myOrders, {
    method: 'GET',
    url: '/api/orders/my',
    headers: { authorization: 'Bearer cust1-verified' }
  });
  assert.equal(verOrders.status, 200);
  assert.equal(verOrders.json.orders.some(o => o.id === 'ord_legacy_email_only'), true);

  const verProf = await invokeHandler(profileHandler, {
    method: 'GET',
    url: '/api/customers/profile',
    headers: { authorization: 'Bearer cust1-verified' }
  });
  assert.equal(verProf.status, 200);
  assert.equal(verProf.json.profile.name, 'Priya Legacy');
  const mergedDoc = (await deps.db.collection('customers').doc('uid_c1').get()).data();
  assert.equal(mergedDoc.firebaseSecret, undefined);
});

test('SEC-02: concurrent orders against stock=1 allow only 1 winner, keep stock >= 0, skip decrement on replay, and preserve stockless products', async () => {
  const deps = createSecurityFixture();
  const createHandler = createOrdersCreateHandler(deps);

  const makePayload = (key, productId = 'prod_limited') => ({
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-verified' },
    body: {
      items: [{ productId, qty: 1 }],
      customerName: 'Priya Legacy',
      phone: '9876500001',
      email: 'priya@example.com',
      shippingAddress: { addr1: '10 Park Street', city: 'Kolkata', state: 'West Bengal', pin: '700016' },
      idempotencyKey: key
    }
  });

  // Two simultaneous orders competing for stock=1
  const [r1, r2] = await Promise.all([
    invokeHandler(createHandler, makePayload('concurrent-stock-1')),
    invokeHandler(createHandler, makePayload('concurrent-stock-2'))
  ]);

  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);
  const loser = r1.status === 409 ? r1 : r2;
  assert.ok(['INSUFFICIENT_STOCK', 'PRODUCT_OUT_OF_STOCK'].includes(loser.json.error));

  const limitedAfter = (await deps.db.collection('products').doc('prod_limited').get()).data();
  assert.equal(limitedAfter.stock, 0);
  assert.equal(limitedAfter.availability, 'out-of-stock');

  // Replaying winner's idempotencyKey must NOT throw out-of-stock or decrement negative
  const winnerKey = r1.status === 201 ? 'concurrent-stock-1' : 'concurrent-stock-2';
  const replay = await invokeHandler(createHandler, makePayload(winnerKey));
  assert.equal(replay.status, 200);
  assert.equal(replay.json.deduplicated, true);
  assert.equal((await deps.db.collection('products').doc('prod_limited').get()).data().stock, 0);

  // Products without numeric `stock` field retain existing supported behavior and do not invent stock
  const stockless = await invokeHandler(createHandler, makePayload('stockless-order-1', 'prod_unlimited'));
  assert.equal(stockless.status, 201);
  const unlimitedDoc = (await deps.db.collection('products').doc('prod_unlimited').get()).data();
  assert.equal(unlimitedDoc.stock, undefined);
});

test('SEC-03: escHtml & safeTrackingHref sanitize XSS payloads, attribute quotes, and javascript URLs', () => {
  const xssImg = '<img src=x onerror=alert(1)>';
  const xssScript = '<script>alert(1)</script>';
  const xssAttr = '" onclick="alert(\'xss\')" data-x="';

  assert.equal(escHtml(xssImg), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(escHtml(xssScript), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(escHtml(xssAttr), '&quot; onclick=&quot;alert(&#39;xss&#39;)&quot; data-x=&quot;');
  assert.doesNotMatch(escHtml(xssImg + xssScript), /[<>]/);

  // Tracking URLs encode payloads and reject unsupported / javascript protocols
  assert.equal(safeTrackingHref('javascript', 'alert(1)'), null);
  assert.equal(safeTrackingHref('other', '12345'), null);
  const safeHref = safeTrackingHref('bluedart', 'AWB" onclick="alert(1)&x=1');
  assert.ok(safeHref && safeHref.startsWith('https://www.bluedart.com/'));
  assert.doesNotMatch(safeHref, /["\s<>\(\)]/);

  // Verify storefront files use escHtml & safeTrackingHref
  const root = path.resolve(import.meta.dirname, '..');
  for (const file of ['my-orders.html', 'my-account.html', 'index.html']) {
    const content = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(content, /escHtml\(/, `${file} must escape untrusted strings via escHtml()`);
  }
  const myOrdersHtml = fs.readFileSync(path.join(root, 'my-orders.html'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(myOrdersHtml, /safeTrackingHref\(/);
  assert.match(indexHtml, /safeTrackingHref\(/);
});

test('SEC-05 & SEC-06: offline fulfilmentStatus accepted, forward lifecycle transitions work, invalid jumps blocked, exception override audited', async () => {
  const deps = createSecurityFixture();
  const adminOrders = createAdminOrdersHandler(deps);
  const adminById = createAdminOrderByIdHandler(deps);

  // SEC-05: Offline order with explicit fulfilmentStatus: 'Processing'
  const offRes = await invokeHandler(adminOrders, {
    method: 'POST',
    url: '/api/admin/orders',
    headers: { authorization: 'Bearer admin-token' },
    body: {
      customerName: 'Offline Patron',
      item: 'Bespoke Silver Necklace',
      amount: 4500,
      paymentMethod: 'Cash',
      paymentStatus: 'Pending',
      fulfilmentStatus: 'Processing'
    }
  });
  assert.equal(offRes.status, 201);
  assert.equal(offRes.json.order.fulfilmentStatus, 'Processing');

  // Reject unsupported offline status
  const badOffStatus = await invokeHandler(adminOrders, {
    method: 'POST',
    url: '/api/admin/orders',
    headers: { authorization: 'Bearer admin-token' },
    body: { customerName: 'X', item: 'Y', amount: 1000, fulfilmentStatus: 'BogusState' }
  });
  assert.equal(badOffStatus.status, 400);
  assert.equal(badOffStatus.json.error, 'INVALID_STATUS');

  // SEC-06: Negative transition tests
  // 1) Delivered -> Processing rejected (ord_legacy_email_only is Delivered)
  const delivToProc = await invokeHandler(adminById, {
    method: 'PATCH',
    url: '/api/admin/orders/ord_legacy_email_only',
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Processing' }
  });
  assert.equal(delivToProc.status, 400);
  assert.equal(delivToProc.json.error, 'INVALID_STATUS_TRANSITION');

  // 2) Delivered -> Return Requested -> Delivered (return denied) -> Return Requested -> Returned
  for (const st of ['Return Requested', 'Delivered', 'Return Requested', 'Returned']) {
    const r = await invokeHandler(adminById, {
      method: 'PATCH',
      url: '/api/admin/orders/ord_legacy_email_only',
      headers: { authorization: 'Bearer admin-token' },
      body: { fulfilmentStatus: st, statusNote: `Step ${st}` }
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.order.fulfilmentStatus, st);
    assert.equal(r.json.order.paymentStatus, 'Paid'); // Historical Paid stays untouched
  }

  // 3) Returned -> Shipped blocked without leaving extra history entry
  const retToShip = await invokeHandler(adminById, {
    method: 'PATCH',
    url: '/api/admin/orders/ord_legacy_email_only',
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Shipped', statusNote: 'Should not log' }
  });
  assert.equal(retToShip.status, 400);
  assert.equal(retToShip.json.error, 'INVALID_STATUS_TRANSITION');

  // 4) Cancelled -> Delivered blocked
  const cancelRes = await invokeHandler(adminById, {
    method: 'PATCH',
    url: '/api/admin/orders/ord_c2',
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Cancelled' }
  });
  assert.equal(cancelRes.status, 200);

  const resurrectRes = await invokeHandler(adminById, {
    method: 'PATCH',
    url: '/api/admin/orders/ord_c2',
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Delivered' }
  });
  assert.equal(resurrectRes.status, 400);
  assert.equal(resurrectRes.json.error, 'INVALID_STATUS_TRANSITION');

  // 5) Exceptional override requires PUT + detailed reason >= 10 chars and creates separate audit log
  const weakOverride = await invokeHandler(adminById, {
    method: 'PUT',
    url: '/api/admin/orders/ord_c2',
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Confirmed', reason: 'oops' }
  });
  assert.equal(weakOverride.status, 400);
  assert.equal(weakOverride.json.error, 'MISSING_OVERRIDE_REASON');

  const auditedOverride = await invokeHandler(adminById, {
    method: 'PUT',
    url: '/api/admin/orders/ord_c2',
    headers: { authorization: 'Bearer admin-token' },
    body: { fulfilmentStatus: 'Confirmed', reason: 'Customer reconfirmed order on verified support call' }
  });
  assert.equal(auditedOverride.status, 200);
  assert.equal(auditedOverride.json.order.fulfilmentStatus, 'Confirmed');
  assert.equal(auditedOverride.json.order.paymentStatus, 'Pending');
  const logs = Object.values(deps.db.dumpCollection('adminAuditLogs'));
  assert.ok(logs.some(l => l.action === 'ORDER_STATUS_EXCEPTION_OVERRIDE' && l.targetId === 'ord_c2'));
});

test('SEC-07: sanitizeRedirectTarget permits safe relative paths and rejects external/malicious redirects', () => {
  const origin = 'https://www.houseofansh.in';

  // Legitimate relative paths
  assert.equal(sanitizeRedirectTarget('/checkout?id=prod_1&qty=1', origin), '/checkout?id=prod_1&qty=1');
  assert.equal(sanitizeRedirectTarget(encodeURIComponent('/my-orders#latest'), origin), '/my-orders#latest');
  assert.equal(sanitizeRedirectTarget('/forher', origin), '/forher');

  // Malicious targets fallback cleanly to '/'
  assert.equal(sanitizeRedirectTarget('https://evil.example/phish', origin), '/');
  assert.equal(sanitizeRedirectTarget('//evil.example/phish', origin), '/');
  assert.equal(sanitizeRedirectTarget(encodeURIComponent('//evil.example'), origin), '/');
  assert.equal(sanitizeRedirectTarget('javascript:alert(1)', origin), '/');
  assert.equal(sanitizeRedirectTarget('data:text/html,<script>alert(1)</script>', origin), '/');
  assert.equal(sanitizeRedirectTarget('\\evil.example', origin), '/');
  assert.equal(sanitizeRedirectTarget('relative-without-slash', origin), '/');
});

test('SEC-08: idempotency requires valid key, blocks payload mismatch reuse, and handles concurrent retries safely', async () => {
  const deps = createSecurityFixture();
  const createHandler = createOrdersCreateHandler(deps);

  const baseBody = key => ({
    items: [{ productId: 'prod_limited', qty: 1 }],
    customerName: 'Priya Legacy',
    phone: '9876500001',
    email: 'priya@example.com',
    shippingAddress: { addr1: '10 Park Street', city: 'Kolkata', state: 'West Bengal', pin: '700016' },
    ...(key !== undefined ? { idempotencyKey: key } : {})
  });

  // Missing key rejected
  const missingKey = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-verified' },
    body: baseBody(undefined)
  });
  assert.equal(missingKey.status, 400);
  assert.equal(missingKey.json.error, 'MISSING_IDEMPOTENCY_KEY');

  // Malformed / overly short key rejected
  const shortKey = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-verified' },
    body: baseBody('bad')
  });
  assert.equal(shortKey.status, 400);
  assert.equal(shortKey.json.error, 'INVALID_IDEMPOTENCY_KEY');

  // Concurrent identical idempotencyKey requests -> exactly 1 created order and 1 deduplicated
  const [c1, c2] = await Promise.all([
    invokeHandler(createHandler, {
      method: 'POST',
      url: '/api/orders/create',
      headers: { authorization: 'Bearer cust1-verified' },
      body: baseBody('concurrent-same-key-01')
    }),
    invokeHandler(createHandler, {
      method: 'POST',
      url: '/api/orders/create',
      headers: { authorization: 'Bearer cust1-verified' },
      body: baseBody('concurrent-same-key-01')
    })
  ]);
  const createdStatuses = [c1.status, c2.status].sort((a, b) => a - b);
  assert.deepEqual(createdStatuses, [200, 201]);
  assert.equal(c1.json.order.id, c2.json.order.id);
  assert.equal((await deps.db.collection('products').doc('prod_limited').get()).data().stock, 0);

  // Reusing same key with a DIFFERENT payload is rejected 409 IDEMPOTENCY_KEY_CONFLICT
  const conflict = await invokeHandler(createHandler, {
    method: 'POST',
    url: '/api/orders/create',
    headers: { authorization: 'Bearer cust1-verified' },
    body: {
      ...baseBody('concurrent-same-key-01'),
      notes: 'Tampered different order payload'
    }
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error, 'IDEMPOTENCY_KEY_CONFLICT');
});

test('SEC-10 & SEC-11: provisioning fails fast on mismatched email, returns cross-customer blocked, and export supports >100 orders without truncation', async () => {
  // SEC-10: wrong --confirm-email fails BEFORE trying Firebase Admin initialization
  const scriptPath = path.resolve(import.meta.dirname, '..', 'scripts', 'provision-admin.mjs');
  const res = spawnSync(process.execPath, [scriptPath, '--execute', '--confirm-email=attacker@example.com'], {
    encoding: 'utf8',
    env: { ...process.env, FIREBASE_SERVICE_ACCOUNT_JSON: '', FIREBASE_CLIENT_EMAIL: '', FIREBASE_PRIVATE_KEY: '' }
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /Refusing to execute: --confirm-email must match intended admin/);

  // SEC-04/05/06 cross-customer returns isolation
  const deps = createSecurityFixture();
  const returnsHandler = createCustomerReturnsHandler(deps);
  const crossGet = await invokeHandler(returnsHandler, {
    method: 'GET',
    url: '/api/returns',
    headers: { authorization: 'Bearer cust1-verified' }
  });
  assert.equal(crossGet.status, 200);
  assert.equal(crossGet.json.returns.some(r => r.id === 'ret_c2'), false);

  const crossPost = await invokeHandler(returnsHandler, {
    method: 'POST',
    url: '/api/returns',
    headers: { authorization: 'Bearer cust1-verified' },
    body: { orderId: 'ord_c2', item: 'Silver Ring', type: 'return', reason: 'Spoof attempt' }
  });
  assert.equal(crossPost.status, 403);

  // SEC-11: Export & analytics full dataset beyond 100 orders (105 orders total)
  for (let i = 1; i <= 105; i++) {
    await deps.db.collection('orders').doc(`bulk_${i}`).set({
      customerName: `Buyer ${i}`,
      email: `buyer${i}@example.com`,
      item: 'Chain',
      amount: 1000,
      totalAmount: 1299,
      status: 'Confirmed',
      paymentStatus: 'Pending',
      createdAt: { seconds: 1730000000 + i, toMillis: () => (1730000000 + i) * 1000 }
    });
  }
  const exportRes = await invokeHandler(createAdminOrdersHandler(deps), {
    method: 'GET',
    url: '/api/admin/orders?page=1&limit=all&export=1',
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.json.items.length, 108);
});
