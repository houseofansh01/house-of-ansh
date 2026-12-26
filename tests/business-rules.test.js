import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COD_ENABLED,
  COUPONS_ENABLED,
  CURRENCY,
  FOUNDER_DELIVERY_FEE,
  FREE_SHIPPING_THRESHOLD,
  IN_STOCK_DISPATCH_TEXT,
  STANDARD_SHIPPING_FEE,
  calculateServerOrderTotals,
  getApprovedFounderPins
} from '../lib/server/business-rules.js';
import { createHealthHandler } from '../api/health.js';
import { invokeHandler } from './helpers/mock-http.js';

test('Business rules: shipping below ₹2,999 charges ₹299', () => {
  const res = calculateServerOrderTotals({
    lineItems: [{ unitPrice: 2998, qty: 1, availability: 'in-stock' }],
    founderDeliveryRequested: false,
    shippingPin: '700001'
  });
  assert.equal(res.merchandiseSubtotal, 2998);
  assert.equal(res.shippingCharge, 299);
  assert.equal(res.totalAmount, 3297);
  assert.equal(res.discount, 0);
  assert.equal(res.currency, 'INR');
});

test('Business rules: shipping at ₹2,999 threshold is free (₹0)', () => {
  const res = calculateServerOrderTotals({
    lineItems: [{ unitPrice: 2999, qty: 1, availability: 'in-stock' }]
  });
  assert.equal(res.merchandiseSubtotal, 2999);
  assert.equal(res.shippingCharge, 0);
  assert.equal(res.totalAmount, 2999);
});

test('Business rules: shipping above ₹2,999 is free (₹0)', () => {
  const res = calculateServerOrderTotals({
    lineItems: [{ unitPrice: 4500, qty: 2, availability: 'made-to-order' }]
  });
  assert.equal(res.merchandiseSubtotal, 9000);
  assert.equal(res.shippingCharge, 0);
  assert.equal(res.totalAmount, 9000);
  assert.equal(res.hasMadeToOrder, true);
  assert.equal(res.advancePaymentRequired, true);
});

test('Business rules: Founder Delivery rejected when approved PIN list is unconfigured', () => {
  const emptyPins = getApprovedFounderPins('');
  assert.equal(emptyPins.size, 0);
  assert.throws(
    () =>
      calculateServerOrderTotals({
        lineItems: [{ unitPrice: 1500, qty: 1, availability: 'in-stock' }],
        founderDeliveryRequested: true,
        shippingPin: '700001',
        approvedFounderPins: emptyPins
      }),
    err => err.code === 'FOUNDER_PINS_UNCONFIGURED' && err.statusCode === 400
  );
});

test('Business rules: Founder Delivery rejected for unapproved PIN, accepted for approved PIN without stacking ₹299', () => {
  const configured = getApprovedFounderPins('700001, 700019');
  assert.throws(
    () =>
      calculateServerOrderTotals({
        lineItems: [{ unitPrice: 1500, qty: 1, availability: 'in-stock' }],
        founderDeliveryRequested: true,
        shippingPin: '110001',
        approvedFounderPins: configured
      }),
    err => err.code === 'FOUNDER_PIN_NOT_ELIGIBLE' && err.statusCode === 400
  );

  // Below ₹2,999 with approved PIN: Founder Delivery ₹1,499 replaces ₹299 (never ₹1,798)
  const ok = calculateServerOrderTotals({
    lineItems: [{ unitPrice: 1500, qty: 1, availability: 'in-stock' }],
    founderDeliveryRequested: true,
    shippingPin: '700001',
    approvedFounderPins: configured
  });
  assert.equal(ok.founderDelivery, true);
  assert.equal(ok.founderDeliveryCharge, 1499);
  assert.equal(ok.shippingCharge, 1499);
  assert.equal(ok.totalAmount, 2999);
});

test('Business rules: COD disabled, Coupons disabled, Health endpoint reflects unconfigured PINs', async () => {
  assert.equal(COD_ENABLED, false);
  assert.equal(COUPONS_ENABLED, false);
  assert.equal(CURRENCY, 'INR');
  assert.equal(FREE_SHIPPING_THRESHOLD, 2999);
  assert.equal(STANDARD_SHIPPING_FEE, 299);
  assert.equal(FOUNDER_DELIVERY_FEE, 1499);
  assert.equal(IN_STOCK_DISPATCH_TEXT, '2–3 business days');

  const prevPins = process.env.FOUNDER_DELIVERY_PIN_CODES;
  delete process.env.FOUNDER_DELIVERY_PIN_CODES;
  try {
    const res = await invokeHandler(createHealthHandler(), { method: 'GET', url: '/api/health' });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.rules.codEnabled, false);
    assert.equal(res.json.rules.couponsEnabled, false);
    assert.equal(res.json.rules.founderDeliveryConfigured, false);
    assert.deepEqual(res.json.rules.founderEligiblePins, []);
    assert.equal(res.json.rules.madeToOrderAdvanceRequired, true);
  } finally {
    if (prevPins !== undefined) process.env.FOUNDER_DELIVERY_PIN_CODES = prevPins;
  }
});
