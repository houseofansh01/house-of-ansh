import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MockAdminAuth, MockFieldValue, MockFirestore } from './helpers/mock-firebase.js';
import { invokeHandler } from './helpers/mock-http.js';
import { createMyOrdersHandler } from '../api/orders/my.js';
import { createCustomerProfileHandler } from '../api/customers/profile.js';
import { createAdminOrdersHandler } from '../api/admin/orders/index.js';
import { createAdminOrderByIdHandler } from '../api/admin/orders/[id].js';
import { createAdminProductsHandler } from '../api/admin/products/index.js';
import { createAdminCustomersHandler } from '../api/admin/customers/index.js';
import { createAdminSettingsHandler } from '../api/admin/settings/index.js';
import { createAdminReturnsHandler } from '../api/admin/returns/index.js';

function createFixture() {
  const adminAuth = new MockAdminAuth({
    'cust-token': { uid: 'cust_1', email: 'customer@example.com', email_verified: true },
    'spoof-email-no-claim': { uid: 'spoof_uid', email: 'House.of.ansh01@gmail.com', email_verified: true },
    'admin-token': { uid: 'admin_1', email: 'House.of.ansh01@gmail.com', email_verified: true, admin: true }
  });
  const db = new MockFirestore({
    customers: {
      legacy_doc_1: {
        name: 'Aarti Verma',
        email: 'customer@example.com',
        phone: '9876543210',
        addr1: '22 Park Street',
        city: 'Kolkata',
        state: 'West Bengal',
        pin: '700016',
        firebaseSecret: 'OLD_EXPOSED_SECRET_SHOULD_NOT_BE_COPIED',
        pinHash: 'legacy_pin_hash',
        passwordHash: 'legacy_pw_hash'
      }
    },
    products: {
      prod_1: { name: 'Silver Ring', price: 2499, availability: 'in-stock', categories: ['forher'] }
    },
    orders: {
      ord_1: { customerUid: 'cust_1', customerName: 'Aarti', email: 'customer@example.com', amount: 2499, totalAmount: 2798 }
    },
    settings: {
      store: { freeShippingThreshold: 2999, standardShippingFee: 299, codEnabled: false }
    }
  });
  return { adminAuth, db, FieldValue: MockFieldValue };
}

test('Auth: rejects unauthenticated, invalid, and expired tokens with 401', async () => {
  const deps = createFixture();
  const myOrders = createMyOrdersHandler(deps);

  const missing = await invokeHandler(myOrders, { method: 'GET', url: '/api/orders/my' });
  assert.equal(missing.status, 401);
  assert.equal(missing.json.error, 'MISSING_AUTH_TOKEN');

  const invalid = await invokeHandler(myOrders, {
    method: 'GET',
    url: '/api/orders/my',
    headers: { authorization: 'Bearer completely-invalid' }
  });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.json.error, 'INVALID_AUTH_TOKEN');

  const expired = await invokeHandler(myOrders, {
    method: 'GET',
    url: '/api/orders/my',
    headers: { authorization: 'Bearer expired-token' }
  });
  assert.equal(expired.status, 401);
  assert.equal(expired.json.error, 'INVALID_AUTH_TOKEN');
  assert.match(expired.json.message, /expired/i);
});

test('Authorization: rejects non-admin user and email-only spoof without admin: true claim', async () => {
  const deps = createFixture();
  const adminHandlers = [
    [createAdminOrdersHandler(deps), 'GET', '/api/admin/orders'],
    [createAdminOrderByIdHandler(deps), 'GET', '/api/admin/orders/ord_1'],
    [createAdminOrderByIdHandler(deps), 'PATCH', '/api/admin/orders/ord_1'],
    [createAdminProductsHandler(deps), 'GET', '/api/admin/products'],
    [createAdminCustomersHandler(deps), 'GET', '/api/admin/customers'],
    [createAdminSettingsHandler(deps), 'GET', '/api/admin/settings'],
    [createAdminReturnsHandler(deps), 'GET', '/api/admin/returns']
  ];

  for (const [handler, method, url] of adminHandlers) {
    const custRes = await invokeHandler(handler, {
      method,
      url,
      headers: { authorization: 'Bearer cust-token' }
    });
    assert.equal(custRes.status, 403, `Customer should get 403 on ${method} ${url}`);
    assert.equal(custRes.json.error, 'FORBIDDEN_ADMIN_ONLY');

    const spoofRes = await invokeHandler(handler, {
      method,
      url,
      headers: { authorization: 'Bearer spoof-email-no-claim' }
    });
    assert.equal(spoofRes.status, 403, `Email-only user without claim must get 403 on ${method} ${url}`);
    assert.equal(spoofRes.json.error, 'FORBIDDEN_ADMIN_ONLY');
  }

  const adminOk = await invokeHandler(createAdminOrdersHandler(deps), {
    method: 'GET',
    url: '/api/admin/orders',
    headers: { authorization: 'Bearer admin-token' }
  });
  assert.equal(adminOk.status, 200);
  assert.equal(adminOk.json.ok, true);
  assert.equal(adminOk.json.summary.totalOrders, 1);
});

test('Authorization & Legacy Migration: blocks self-promotion/credential writes and safely merges legacy profile', async () => {
  const deps = createFixture();
  const profileHandler = createCustomerProfileHandler(deps);

  // Attempt self-promotion or credential field tampering via PUT /api/customers/profile
  for (const field of ['admin', 'firebaseSecret', 'pinHash', 'passwordHash', 'orderCount', 'totalSpent']) {
    const res = await invokeHandler(profileHandler, {
      method: 'PUT',
      url: '/api/customers/profile',
      headers: { authorization: 'Bearer cust-token' },
      body: { name: 'Aarti', [field]: true }
    });
    assert.equal(res.status, 403, `Should block field "${field}"`);
    assert.equal(res.json.error, 'FORBIDDEN_FIELD');
  }

  // Legacy customer recovery via GET merges profile into customers/{uid} without copying secrets
  const getRes = await invokeHandler(profileHandler, {
    method: 'GET',
    url: '/api/customers/profile',
    headers: { authorization: 'Bearer cust-token' }
  });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.json.profile.name, 'Aarti Verma');
  assert.equal(getRes.json.profile.pin, '700016');

  const stored = (await deps.db.collection('customers').doc('cust_1').get()).data();
  assert.equal(stored.firebaseSecret, undefined);
  assert.equal(stored.pinHash, undefined);
  assert.equal(stored.passwordHash, undefined);
  assert.equal(stored.migratedFromDocId, 'legacy_doc_1');
});

test('Static security audit: legacy PIN auth, firebaseSecret, CallMeBot, markPaid, coupon apply, and private keys absent', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const htmlFiles = [
    'login.html',
    'signup.html',
    'setpin.html',
    'my-account.html',
    'my-orders.html',
    'checkout.html',
    'admin.html',
    'index.html'
  ];

  for (const file of htmlFiles) {
    const content = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(content, /firebaseSecret/i, `${file} must not reference firebaseSecret`);
    assert.doesNotMatch(content, /callmebot/i, `${file} must not call CallMeBot`);
    assert.doesNotMatch(content, /hoa_pinReset/i, `${file} must not store hoa_pinReset in sessionStorage`);
    assert.doesNotMatch(content, /pinResets/i, `${file} must not actively read/write pinResets`);
    assert.doesNotMatch(content, /BEGIN PRIVATE KEY/, `${file} must never contain a private key`);
  }

  const checkoutHtml = fs.readFileSync(path.join(root, 'checkout.html'), 'utf8');
  assert.doesNotMatch(checkoutHtml, /applyCoupon\s*\(/, 'checkout.html must have coupons disabled');
  assert.doesNotMatch(checkoutHtml, /\/kolkata\/i/, 'checkout.html must not use /kolkata/i free-text matching');

  const adminHtml = fs.readFileSync(path.join(root, 'admin.html'), 'utf8');
  assert.doesNotMatch(adminHtml, /window\.markPaid\s*=/, 'admin.html must remove unsafe window.markPaid');
  assert.doesNotMatch(adminHtml, /window\.saveCoupon\s*=/, 'admin.html must disable active coupon creation');

  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert.match(rules, /rules_version = '2'/);
  assert.match(rules, /request\.auth\.token\.admin == true/);
  assert.match(rules, /match \/orders\/\{orderId\}[\s\S]*?allow create, update, delete: if false;/);
  assert.match(rules, /match \/returnRequests\/\{reqId\}[\s\S]*?allow create: if false;/);

  const myAccountHtml = fs.readFileSync(path.join(root, 'my-account.html'), 'utf8');
  assert.doesNotMatch(myAccountHtml, /querySelectorAll\(['"]\.pin-row['"]\)/, 'my-account.html must remove unused .pin-row JS listener');
});
