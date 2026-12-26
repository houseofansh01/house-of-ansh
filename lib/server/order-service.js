/**
 * Server-side order management service: authoritative order creation,
 * idempotency protection, legacy-compatible customer order lookup, manual admin
 * fulfilment workflow with immutable status history, and admin audit logging.
 */
import crypto from 'node:crypto';
import { HttpError } from './auth-middleware.js';
import {
  CURRENCY,
  FULFILMENT_STATUSES,
  IN_STOCK_DISPATCH_TEXT,
  calculateServerOrderTotals,
  getApprovedFounderPins,
  isAllowedFulfilmentTransition,
  normalizeFulfilmentStatus,
  normalizePaymentStatus
} from './business-rules.js';
import {
  cleanText,
  validateAdminOrderUpdate,
  validateCreateOrderPayload,
  validateReturnPayload
} from './validators.js';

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

/**
 * Append an immutable administrative audit entry. Never includes secrets.
 */
export async function writeAuditLog({
  db,
  FieldValue,
  adminUser,
  action,
  targetType,
  targetId,
  summary = {}
}) {
  await db.collection('adminAuditLogs').add({
    action,
    targetType,
    targetId,
    adminUid: adminUser.uid,
    adminEmail: adminUser.email || '',
    summary,
    timestamp: FieldValue.serverTimestamp(),
    timestampIso: new Date().toISOString()
  });
}

/**
 * Normalize legacy pre-Phase-2 and Phase-2 order records into a uniform read shape
 * while preserving historical discount, coupon, and payment fields.
 */
export function normalizeOrderRecord(id, raw = {}) {
  const fulfilmentStatus =
    normalizeFulfilmentStatus(raw.fulfilmentStatus || raw.status) || 'New Order';
  const paymentStatus =
    normalizePaymentStatus(raw.paymentStatus) || 'Pending';

  const items =
    Array.isArray(raw.items) && raw.items.length > 0
      ? raw.items.map(it => {
          const qty = Number(it.qty || 1);
          const unitPrice = Number(it.unitPrice ?? it.price ?? 0);
          return {
            productId: it.productId || it.id || '',
            name: it.name || raw.item || 'House of Ansh Jewellery',
            variant: it.variant || '',
            size: it.size || '',
            qty,
            unitPrice,
            lineSubtotal: Number(it.lineSubtotal ?? unitPrice * qty),
            availability: it.availability || raw.availability || 'in-stock',
            category: it.category || raw.category || ''
          };
        })
      : [
          {
            productId: raw.productId || '',
            name: raw.item || 'House of Ansh Jewellery',
            variant: '',
            size: '',
            qty: 1,
            unitPrice: Number(raw.merchandiseSubtotal ?? raw.amount ?? raw.totalAmount ?? 0),
            lineSubtotal: Number(raw.merchandiseSubtotal ?? raw.amount ?? raw.totalAmount ?? 0),
            availability: raw.availability || 'in-stock',
            category: raw.category || ''
          }
        ];

  const merchandiseSubtotal = Number(raw.merchandiseSubtotal ?? raw.amount ?? 0);
  const shippingCharge = Number(
    raw.shippingCharge ?? raw.deliveryCharge ?? 0
  );
  const discount = Number(raw.discount || 0);
  const totalAmount = Number(
    raw.totalAmount ?? Math.max(0, merchandiseSubtotal - discount + shippingCharge)
  );

  return {
    id,
    displayId: id.slice(-8).toUpperCase(),
    customerUid: raw.customerUid || null,
    customerName: raw.customerName || '',
    email: raw.email || '',
    phone: raw.phone || '',
    address: raw.address || '',
    shippingAddress: raw.shippingAddress || {
      addr1: raw.address || '',
      city: raw.city || '',
      state: raw.state || '',
      pin: raw.pin || '',
      country: raw.country || 'India'
    },
    billingAddress: raw.billingAddress || null,
    items,
    item:
      raw.item ||
      items.map(i => (i.qty > 1 ? `${i.name} × ${i.qty}` : i.name)).join(', '),
    productId: raw.productId || items[0]?.productId || '',
    category: raw.category || items[0]?.category || '',
    merchandiseSubtotal,
    amount: merchandiseSubtotal,
    discount,
    couponCode: raw.couponCode || '',
    shippingCharge,
    deliveryCharge: shippingCharge,
    founderDelivery: Boolean(raw.founderDelivery),
    founderDeliveryCharge: Number(raw.founderDeliveryCharge || 0),
    totalAmount,
    currency: raw.currency || CURRENCY,
    cost: Number(raw.cost || 0),
    source: raw.source || 'online',
    availability: raw.availability || 'in-stock',
    advancePaymentRequired: raw.advancePaymentRequired ?? true,
    paymentMethod: raw.paymentMethod || 'Online (Pending Razorpay)',
    paymentStatus,
    paymentReference: raw.paymentReference || raw.razorpayPaymentId || '',
    razorpayOrderId: raw.razorpayOrderId || '',
    razorpayPaymentId: raw.razorpayPaymentId || '',
    fulfilmentStatus,
    status: fulfilmentStatus,
    courier: raw.courier || '',
    tracking: raw.tracking || '',
    dispatchDate: raw.dispatchDate || '',
    estimatedDeliveryDate: raw.estimatedDeliveryDate || '',
    deliveryNotes: raw.deliveryNotes || '',
    deliveryInstructions: raw.deliveryInstructions || raw.notes || '',
    notes: raw.notes || '',
    adminNotes: raw.adminNotes || '',
    giftMode: Boolean(raw.giftMode),
    statusHistory: Array.isArray(raw.statusHistory) ? raw.statusHistory : [],
    createdAtMs: toMillis(raw.createdAt),
    createdAtIso: toIso(raw.createdAt) || raw.createdAtIso || null,
    updatedAtIso: toIso(raw.updatedAt) || raw.updatedAtIso || null
  };
}

/**
 * Strip internal admin fields (`adminNotes`, `cost`, `adminUid`, `adminEmail`)
 * before sending order details to the owning customer.
 */
export function sanitizeOrderForCustomer(normalized) {
  return {
    id: normalized.id,
    displayId: normalized.displayId,
    customerName: normalized.customerName,
    email: normalized.email,
    phone: normalized.phone,
    address: normalized.address,
    shippingAddress: normalized.shippingAddress,
    items: normalized.items,
    item: normalized.item,
    merchandiseSubtotal: normalized.merchandiseSubtotal,
    shippingCharge: normalized.shippingCharge,
    founderDelivery: normalized.founderDelivery,
    founderDeliveryCharge: normalized.founderDeliveryCharge,
    discount: normalized.discount,
    couponCode: normalized.couponCode,
    totalAmount: normalized.totalAmount,
    currency: normalized.currency,
    availability: normalized.availability,
    advancePaymentRequired: normalized.advancePaymentRequired,
    paymentMethod: normalized.paymentMethod,
    paymentStatus: normalized.paymentStatus,
    paymentReference: normalized.paymentReference,
    fulfilmentStatus: normalized.fulfilmentStatus,
    courier: normalized.courier,
    tracking: normalized.tracking,
    dispatchDate: normalized.dispatchDate,
    estimatedDeliveryDate: normalized.estimatedDeliveryDate,
    deliveryNotes: normalized.deliveryNotes,
    deliveryInstructions: normalized.deliveryInstructions,
    statusHistory: normalized.statusHistory.map(h => ({
      previousStatus: h.previousStatus || null,
      newStatus: h.newStatus,
      timestamp: h.timestamp,
      note: h.note || ''
    })),
    createdAtMs: normalized.createdAtMs,
    createdAtIso: normalized.createdAtIso
  };
}

function buildCreateOrderHash(input) {
  const canonical = {
    items: [...input.items].sort((a, b) =>
      `${a.productId}:${a.variant}:${a.size}`.localeCompare(`${b.productId}:${b.variant}:${b.size}`)
    ),
    customerName: input.customerName,
    phone: input.phone,
    email: input.email,
    shippingAddress: input.shippingAddress,
    billingAddress: input.billingAddress,
    giftMode: input.giftMode,
    founderDelivery: input.founderDelivery,
    notes: input.notes
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

const cleanupCooldownByDb = new WeakMap();
const CLEANUP_COOLDOWN_MS = 30000;
const SETTLED_GATEWAY_STATUSES = Object.freeze([
  'SUCCESS',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED'
]);

async function isOrderPaidInTx(tx, db, order) {
  const payStatus = normalizePaymentStatus(order.paymentStatus) || 'Pending';
  if (payStatus === 'Paid' || payStatus === 'Refunded') return true;
  if (order.activePaymentId) {
    const activePaySnap = await tx.get(db.collection('payments').doc(order.activePaymentId));
    if (activePaySnap.exists && SETTLED_GATEWAY_STATUSES.includes(activePaySnap.data()?.paymentStatus)) {
      return true;
    }
  }
  return false;
}

async function planOrderInventoryRestore(tx, { db, order }) {
  const qtyByProduct = new Map();
  for (const item of order.items || []) {
    if (item.productId) {
      qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) || 0) + Number(item.qty || 1));
    }
  }
  const prodEntries = [];
  for (const [pid, qty] of qtyByProduct.entries()) {
    const pRef = db.collection('products').doc(pid);
    const pSnap = await tx.get(pRef);
    if (pSnap.exists && typeof pSnap.data()?.stock === 'number') {
      prodEntries.push({ pRef, data: pSnap.data(), qty });
    }
  }
  return prodEntries;
}

function applyOrderInventoryRestore(tx, { FieldValue, prodEntries }) {
  for (const entry of prodEntries) {
    const nextStock = Number(entry.data.stock) + entry.qty;
    tx.update(entry.pRef, {
      stock: nextStock,
      availability:
        nextStock > 0 && entry.data.availability === 'out-of-stock'
          ? 'in-stock'
          : entry.data.availability,
      updatedAt: FieldValue.serverTimestamp()
    });
  }
}

/**
 * Opportunistic/scheduled batch cleanup for expired unpaid or stale cancelled reservations.
 * Uses only single-field equality on `inventoryReserved` (no extra composite index needed),
 * skips legacy orders without numeric reservation metadata, and delegates each release to
 * transaction-safe `releaseExpiredUnpaidReservation`.
 */
export async function releaseAllExpiredUnpaidReservations({
  db,
  FieldValue,
  maxOrders = 25,
  nowMs = Date.now(),
  force = false
}) {
  if (!force) {
    const lastRun = cleanupCooldownByDb.get(db) || 0;
    if (nowMs - lastRun < CLEANUP_COOLDOWN_MS) {
      return { throttled: true, checked: 0, releasedCount: 0, releasedOrderIds: [] };
    }
    cleanupCooldownByDb.set(db, nowMs);
  }

  const snap = await db
    .collection('orders')
    .where('inventoryReserved', '==', true)
    .limit(Math.min(100, Math.max(1, Number(maxOrders) || 25)))
    .get();

  let checked = 0;
  const releasedOrderIds = [];

  for (const doc of snap.docs) {
    checked++;
    const d = doc.data();
    if (!d.inventoryReserved || d.inventoryReleasedAtIso) continue;
    const paySt = normalizePaymentStatus(d.paymentStatus) || 'Pending';
    if (paySt === 'Paid' || paySt === 'Refunded') continue;
    const fulfSt = normalizeFulfilmentStatus(d.fulfilmentStatus || d.status) || 'New Order';
    const expMs = Date.parse(d.paymentReservationExpiresAtIso || '');
    const isDue = fulfSt === 'Cancelled' || paySt === 'Failed' || (Number.isFinite(expMs) && nowMs >= expMs);
    if (!isDue) continue;

    const res = await releaseExpiredUnpaidReservation({ db, FieldValue, orderId: doc.id, nowMs });
    if (res.released) releasedOrderIds.push(doc.id);
  }

  return { throttled: false, checked, releasedCount: releasedOrderIds.length, releasedOrderIds };
}

/**
 * Server-authoritative order creation with transactional product & inventory checks,
 * server shipping rules, durable idempotency key + payload conflict protection,
 * duplicate active unpaid order guard, and UID ownership association.
 */
export async function createServerOrder({
  db,
  FieldValue,
  user,
  body,
  approvedFounderPins = getApprovedFounderPins(),
  nowMs = Date.now()
}) {
  const input = validateCreateOrderPayload(body);
  const requestHash = buildCreateOrderHash(input);
  const idemId = `${user.uid}_${input.idempotencyKey}`;
  const idemRef = db.collection('orderIdempotencies').doc(idemId);
  const orderRef = db.collection('orders').doc();
  const uniqueIds = [...new Set(input.items.map(i => i.productId))];
  const nowIso = new Date(nowMs).toISOString();

  // Opportunistically release expired unpaid holds before checking product stock (never fails checkout)
  try {
    await releaseAllExpiredUnpaidReservations({ db, FieldValue, nowMs, force: true });
  } catch (_) {}

  // Pre-check existing active unpaid order fingerprint outside tx to prevent repeated unpaid order spam
  // (idempotent retries with the same `idempotencyKey` are still returned cleanly below)
  const existingUserOrdersSnap = await db.collection('orders').where('customerUid', '==', user.uid).get();

  let txOutcome = null;

  await db.runTransaction(async tx => {
    // ── PHASE 1: ALL READS BEFORE ANY WRITES ──
    const existingIdem = await tx.get(idemRef);
    if (existingIdem.exists) {
      const idemData = existingIdem.data() || {};
      if (idemData.requestHash && idemData.requestHash !== requestHash) {
        throw new HttpError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'This idempotencyKey was already used for a different order payload.'
        );
      }
      if (idemData.orderId) {
        const existingOrderSnap = await tx.get(db.collection('orders').doc(idemData.orderId));
        if (existingOrderSnap.exists) {
          txOutcome = {
            deduplicated: true,
            order: sanitizeOrderForCustomer(
              normalizeOrderRecord(existingOrderSnap.id, existingOrderSnap.data())
            )
          };
          return;
        }
      }
    }

    // Reject duplicate distinct unpaid submissions for identical active unpaid cart within reservation window
    for (const oDoc of existingUserOrdersSnap.docs) {
      const o = oDoc.data();
      const oFulfil = normalizeFulfilmentStatus(o.fulfilmentStatus || o.status) || 'New Order';
      const oPay = normalizePaymentStatus(o.paymentStatus) || 'Pending';
      if (o.requestHash === requestHash && oFulfil === 'New Order' && oPay === 'Pending' && !o.inventoryReleasedAtIso) {
        throw new HttpError(
          409,
          'DUPLICATE_UNPAID_ORDER',
          'An active unpaid order with these exact items already exists in your account.'
        );
      }
    }

    const productRefs = new Map();
    const productMap = new Map();
    for (const pid of uniqueIds) {
      const pRef = db.collection('products').doc(pid);
      const pSnap = await tx.get(pRef);
      if (!pSnap.exists) {
        throw new HttpError(404, 'PRODUCT_NOT_FOUND', `Product "${pid}" was not found.`);
      }
      productRefs.set(pid, pRef);
      productMap.set(pid, { id: pSnap.id, ...pSnap.data() });
    }

    // Aggregate quantities per productId so multi-line duplicates cannot bypass stock
    const qtyByProduct = new Map();
    for (const reqItem of input.items) {
      qtyByProduct.set(reqItem.productId, (qtyByProduct.get(reqItem.productId) || 0) + reqItem.qty);
    }

    for (const [pid, totalQty] of qtyByProduct.entries()) {
      const prod = productMap.get(pid);
      if (prod.availability === 'out-of-stock') {
        throw new HttpError(
          409,
          'PRODUCT_OUT_OF_STOCK',
          `"${prod.name || pid}" is currently sold out.`
        );
      }
      if (typeof prod.stock === 'number') {
        if (!Number.isFinite(prod.stock) || prod.stock < totalQty) {
          throw new HttpError(
            409,
            'INSUFFICIENT_STOCK',
            `"${prod.name || pid}" only has ${Math.max(0, Math.floor(prod.stock || 0))} unit(s) remaining.`
          );
        }
      }
    }

    const snapshotItems = input.items.map(reqItem => {
      const prod = productMap.get(reqItem.productId);
      const unitPrice = Number(prod.price);
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
        throw new HttpError(
          400,
          'INVALID_PRODUCT_PRICE',
          `"${prod.name || reqItem.productId}" does not have a valid purchasable price.`
        );
      }
      if (Array.isArray(prod.variants) && prod.variants.length > 0 && reqItem.variant) {
        const allowedVariants = prod.variants.map(v => String(v).trim().toLowerCase());
        if (!allowedVariants.includes(reqItem.variant.toLowerCase())) {
          throw new HttpError(400, 'INVALID_VARIANT', `Invalid variant selected for "${prod.name}".`);
        }
      }
      if (Array.isArray(prod.sizes) && prod.sizes.length > 0 && reqItem.size) {
        const allowedSizes = prod.sizes.map(s => String(s).trim().toLowerCase());
        if (!allowedSizes.includes(reqItem.size.toLowerCase())) {
          throw new HttpError(400, 'INVALID_SIZE', `Invalid size selected for "${prod.name}".`);
        }
      }

      const categories = Array.isArray(prod.categories)
        ? prod.categories
        : prod.category
        ? [prod.category]
        : [];

      return {
        productId: prod.id,
        name: prod.name || 'House of Ansh Jewellery',
        variant: reqItem.variant,
        size: reqItem.size,
        qty: reqItem.qty,
        unitPrice,
        lineSubtotal: Math.round(unitPrice * reqItem.qty),
        availability: prod.availability || 'in-stock',
        category: categories.join(', ')
      };
    });

    const totals = calculateServerOrderTotals({
      lineItems: snapshotItems,
      founderDeliveryRequested: input.founderDelivery,
      shippingPin: input.shippingAddress.pin,
      approvedFounderPins
    });

    const formattedAddress = `${input.shippingAddress.addr1}, ${input.shippingAddress.city}, ${input.shippingAddress.state} — ${input.shippingAddress.pin}, ${input.shippingAddress.country}`;
    const itemSummary = snapshotItems
      .map(i => (i.qty > 1 ? `${i.name} × ${i.qty}` : i.name))
      .join(', ');

    const hasReservedNumericStock = Array.from(qtyByProduct.keys()).some(
      pid => typeof productMap.get(pid)?.stock === 'number'
    );
    const reservationExpiryIso = hasReservedNumericStock
      ? new Date(Date.now() + 30 * 60 * 1000).toISOString()
      : null;

    const orderDoc = {
      customerUid: user.uid,
      customerName: input.customerName,
      phone: input.phone,
      email: input.email,
      authEmail: (user.email || '').toLowerCase(),
      address: formattedAddress,
      shippingAddress: input.shippingAddress,
      billingAddress: input.billingAddress,
      pin: input.shippingAddress.pin,
      city: input.shippingAddress.city,
      state: input.shippingAddress.state,
      country: input.shippingAddress.country,
      items: snapshotItems,
      item: itemSummary,
      productId: snapshotItems[0].productId,
      category: snapshotItems[0].category,
      amount: totals.merchandiseSubtotal,
      merchandiseSubtotal: totals.merchandiseSubtotal,
      discount: 0,
      couponCode: '',
      shippingCharge: totals.shippingCharge,
      deliveryCharge: totals.shippingCharge,
      founderDelivery: totals.founderDelivery,
      founderDeliveryCharge: totals.founderDeliveryCharge,
      totalAmount: totals.totalAmount,
      currency: CURRENCY,
      availability: totals.hasMadeToOrder ? 'made-to-order' : 'in-stock',
      dispatchTimeline: totals.hasMadeToOrder ? 'Made-to-Order (pending confirmation)' : IN_STOCK_DISPATCH_TEXT,
      advancePaymentRequired: true,
      paymentMethod: 'Online Payment (Gateway Pending)',
      paymentStatus: 'Pending',
      paymentReference: '',
      requestHash,
      inventoryReserved: hasReservedNumericStock,
      paymentReservationExpiresAtIso: reservationExpiryIso,
      fulfilmentStatus: 'New Order',
      status: 'New Order',
      courier: '',
      tracking: '',
      dispatchDate: '',
      estimatedDeliveryDate: '',
      deliveryNotes: '',
      deliveryInstructions: input.deliveryInstructions,
      notes: input.notes,
      adminNotes: '',
      giftMode: input.giftMode,
      source: 'online',
      statusHistory: [
        {
          previousStatus: null,
          newStatus: 'New Order',
          timestamp: nowIso,
          adminUid: null,
          adminEmail: null,
          actor: 'customer',
          note: 'Order created via secure checkout API'
        }
      ],
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    };

    // ── PHASE 2: ALL ATOMIC WRITES AFTER ALL READS ──
    for (const [pid, totalQty] of qtyByProduct.entries()) {
      const prod = productMap.get(pid);
      if (typeof prod.stock === 'number') {
        const nextStock = Math.max(0, prod.stock - totalQty);
        tx.update(productRefs.get(pid), {
          stock: nextStock,
          availability: nextStock === 0 ? 'out-of-stock' : (prod.availability || 'in-stock'),
          updatedAt: FieldValue.serverTimestamp()
        });
      }
    }

    tx.set(idemRef, {
      uid: user.uid,
      orderId: orderRef.id,
      requestHash,
      createdAt: FieldValue.serverTimestamp()
    });
    tx.set(orderRef, orderDoc);

    txOutcome = {
      deduplicated: false,
      formattedAddress,
      order: sanitizeOrderForCustomer(
        normalizeOrderRecord(orderRef.id, { ...orderDoc, createdAt: nowIso })
      )
    };
  });

  if (txOutcome?.deduplicated) {
    return {
      deduplicated: true,
      order: txOutcome.order
    };
  }

  // Side effects strictly outside Firestore transaction so retries never duplicate profile mutations
  if (!input.giftMode) {
    await db.collection('customers').doc(user.uid).set(
      {
        name: input.customerName,
        email: (user.email || input.email).toLowerCase(),
        phone: input.phone,
        addr1: input.shippingAddress.addr1,
        city: input.shippingAddress.city,
        state: input.shippingAddress.state,
        pin: input.shippingAddress.pin,
        address: txOutcome.formattedAddress,
        orderCount: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp()
      },
      { merge: true }
    );
  }

  return {
    deduplicated: false,
    order: txOutcome.order
  };
}

/**
 * List authenticated customer's own orders (`customerUid == uid`, plus read-only email
 * fallback ONLY when Firebase Auth token email is verified: `user.email_verified === true`).
 */
export async function listCustomerOrders({ db, user, orderIdFilter = '' }) {
  const byId = new Map();

  const uidSnap = await db.collection('orders').where('customerUid', '==', user.uid).get();
  uidSnap.forEach(doc => byId.set(doc.id, normalizeOrderRecord(doc.id, doc.data())));

  if (user.email && user.email_verified === true) {
    const emailLower = user.email.toLowerCase();
    const emailSnap = await db.collection('orders').where('email', '==', emailLower).get();
    emailSnap.forEach(doc => {
      const data = doc.data();
      // Only include email-matched records that are unlinked legacy orders or match this uid
      if (!data.customerUid || data.customerUid === user.uid) {
        byId.set(doc.id, normalizeOrderRecord(doc.id, data));
      }
    });
    if (user.email !== emailLower) {
      const exactSnap = await db.collection('orders').where('email', '==', user.email).get();
      exactSnap.forEach(doc => {
        const data = doc.data();
        if (!data.customerUid || data.customerUid === user.uid) {
          byId.set(doc.id, normalizeOrderRecord(doc.id, data));
        }
      });
    }
  }

  let orders = Array.from(byId.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
  if (orderIdFilter) {
    const needle = orderIdFilter.trim().toLowerCase();
    orders = orders.filter(
      o => o.id.toLowerCase() === needle || o.displayId.toLowerCase() === needle || (o.tracking || '').toLowerCase() === needle
    );
  }
  return orders.map(sanitizeOrderForCustomer);
}

/**
 * Admin Orders dashboard: counts across all 10 fulfilment statuses, search/filtering,
 * and pagination without sending raw database dumps directly to browser Firestore listeners.
 */
export async function listAdminOrders({ db, FieldValue = null, queryParams = {} }) {
  if (FieldValue) {
    try {
      await releaseAllExpiredUnpaidReservations({ db, FieldValue });
    } catch (_) {}
  }
  const snap = await db.collection('orders').orderBy('createdAt', 'desc').get();
  const all = snap.docs.map(doc => normalizeOrderRecord(doc.id, doc.data()));

  // Pending returns count from both collections (read-only)
  const [retReqSnap, retLegacySnap] = await Promise.all([
    db.collection('returnRequests').get(),
    db.collection('returns').get()
  ]);
  const returnRequestsCount = retReqSnap.docs.length + retLegacySnap.docs.length;

  const statusCounts = {};
  for (const st of FULFILMENT_STATUSES) statusCounts[st] = 0;

  let paidOrders = 0;
  let pendingPayments = 0;
  let revenue = 0;
  let cost = 0;
  let founderCount = 0;

  for (const o of all) {
    statusCounts[o.fulfilmentStatus] = (statusCounts[o.fulfilmentStatus] || 0) + 1;
    if (o.paymentStatus === 'Paid') paidOrders++;
    else if (o.paymentStatus === 'Pending' && o.fulfilmentStatus !== 'Cancelled') pendingPayments++;
    if (o.fulfilmentStatus !== 'Cancelled') {
      revenue += Number(o.totalAmount || 0);
      cost += Number(o.cost || 0);
    }
    if (o.founderDelivery) founderCount++;
  }

  let filtered = all;
  const search = cleanText(queryParams.search, 120).toLowerCase();
  if (search) {
    filtered = filtered.filter(o =>
      o.id.toLowerCase().includes(search) ||
      o.displayId.toLowerCase().includes(search) ||
      o.customerName.toLowerCase().includes(search) ||
      o.email.toLowerCase().includes(search) ||
      o.phone.toLowerCase().includes(search) ||
      (o.tracking || '').toLowerCase().includes(search)
    );
  }

  if (queryParams.status) {
    const targetSt = normalizeFulfilmentStatus(queryParams.status);
    if (targetSt) {
      filtered = filtered.filter(o => o.fulfilmentStatus === targetSt);
    }
  }

  if (queryParams.paymentStatus) {
    const targetPay = normalizePaymentStatus(queryParams.paymentStatus);
    if (targetPay) {
      filtered = filtered.filter(o => o.paymentStatus === targetPay);
    }
  }

  if (queryParams.dateFrom) {
    const fromMs = Date.parse(queryParams.dateFrom);
    if (Number.isFinite(fromMs)) filtered = filtered.filter(o => o.createdAtMs >= fromMs);
  }
  if (queryParams.dateTo) {
    const toMs = Date.parse(queryParams.dateTo) + 86399999;
    if (Number.isFinite(toMs)) filtered = filtered.filter(o => o.createdAtMs <= toMs);
  }

  const rawLimit = String(queryParams.limit || '20').trim().toLowerCase();
  const isFullExport = rawLimit === 'all' || String(queryParams.export || '') === '1';
  const page = Math.max(1, parseInt(queryParams.page || '1', 10) || 1);
  const limit = isFullExport
    ? Math.max(1, filtered.length)
    : Math.min(500, Math.max(1, parseInt(rawLimit, 10) || 20));
  const totalFiltered = filtered.length;
  const totalPages = isFullExport ? 1 : Math.max(1, Math.ceil(totalFiltered / limit));
  const safePage = isFullExport ? 1 : Math.min(page, totalPages);
  const items = isFullExport ? filtered : filtered.slice((safePage - 1) * limit, safePage * limit);

  return {
    items,
    pagination: {
      page: safePage,
      limit,
      totalFiltered,
      totalPages
    },
    summary: {
      totalOrders: all.length,
      statusCounts,
      returnRequestsCount,
      paidOrders,
      pendingPayments,
      revenue,
      cost,
      profit: revenue - cost,
      founderCount
    }
  };
}

/**
 * Retrieve complete admin order details including linked return requests from both
 * `returnRequests` and historical `returns`.
 */
export async function getAdminOrderDetail({ db, orderId }) {
  const snap = await db.collection('orders').doc(orderId).get();
  if (!snap.exists) {
    throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
  }
  const order = normalizeOrderRecord(snap.id, snap.data());

  const [retReqSnap, retLegacySnap] = await Promise.all([
    db.collection('returnRequests').where('orderId', '==', orderId).get(),
    db.collection('returns').where('orderNumber', '==', order.displayId).get()
  ]);

  const linkedReturns = [
    ...retReqSnap.docs.map(d => ({ id: d.id, collection: 'returnRequests', ...d.data() })),
    ...retLegacySnap.docs.map(d => ({ id: d.id, collection: 'returns', ...d.data() }))
  ];

  return { order, linkedReturns };
}

/**
 * Manual admin order update. Strictly separates payment status from fulfilment status:
 * updating fulfilment to Shipped/Delivered never marks an order Paid, and online orders
 * cannot be manually verified as Paid without Phase 3 Razorpay verification.
 */
export async function updateAdminOrder({ db, FieldValue, adminUser, orderId, body }) {
  const updates = validateAdminOrderUpdate(body);
  const orderRef = db.collection('orders').doc(orderId);
  const nowIso = new Date().toISOString();

  let updatedRecord = null;
  let auditSummary = {};

  await db.runTransaction(async tx => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) {
      throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    }
    const raw = snap.data();
    const prevFulfilment =
      normalizeFulfilmentStatus(raw.fulfilmentStatus || raw.status) || 'New Order';
    const prevPayment = normalizePaymentStatus(raw.paymentStatus) || 'Pending';

    const patch = {
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    };

    const existingHistory = Array.isArray(raw.statusHistory) ? [...raw.statusHistory] : [];

    if (updates.fulfilmentStatus && updates.fulfilmentStatus !== prevFulfilment) {
      if (!isAllowedFulfilmentTransition(prevFulfilment, updates.fulfilmentStatus)) {
        throw new HttpError(
          400,
          'INVALID_STATUS_TRANSITION',
          `Cannot transition fulfilment status directly from "${prevFulfilment}" to "${updates.fulfilmentStatus}".`
        );
      }

      let prodEntries = [];
      let shouldReleaseInventory = false;
      if (updates.fulfilmentStatus === 'Cancelled' && raw.inventoryReserved === true && !raw.inventoryReleasedAtIso) {
        const alreadyPaid = await isOrderPaidInTx(tx, db, raw);
        if (!alreadyPaid) {
          prodEntries = await planOrderInventoryRestore(tx, { db, order: raw });
          shouldReleaseInventory = true;
        }
      }

      patch.fulfilmentStatus = updates.fulfilmentStatus;
      patch.status = updates.fulfilmentStatus;
      if (shouldReleaseInventory) {
        applyOrderInventoryRestore(tx, { FieldValue, prodEntries });
        patch.inventoryReserved = false;
        patch.inventoryReleasedAtIso = nowIso;
        patch.inventoryReleaseReason = 'admin_cancelled';
        auditSummary.inventoryReleased = true;
      }

      const historyNote = shouldReleaseInventory
        ? [updates.statusNote, 'Unpaid order cancelled; reserved inventory restored'].filter(Boolean).join(' — ')
        : updates.statusNote || '';
      existingHistory.push({
        previousStatus: prevFulfilment,
        newStatus: updates.fulfilmentStatus,
        timestamp: nowIso,
        adminUid: adminUser.uid,
        adminEmail: adminUser.email || '',
        actor: 'admin',
        note: historyNote
      });
      patch.statusHistory = existingHistory;
      auditSummary.fulfilmentTransition = `${prevFulfilment} -> ${updates.fulfilmentStatus}`;
    } else if (updates.statusNote) {
      existingHistory.push({
        previousStatus: prevFulfilment,
        newStatus: prevFulfilment,
        timestamp: nowIso,
        adminUid: adminUser.uid,
        adminEmail: adminUser.email || '',
        actor: 'admin_note',
        note: updates.statusNote
      });
      patch.statusHistory = existingHistory;
    }

    if (updates.paymentStatus !== undefined && updates.paymentStatus !== prevPayment) {
      const isOfflineOrder = raw.source === 'offline';
      if (!isOfflineOrder || !updates.confirmOfflineManualPayment) {
        throw new HttpError(
          400,
          'PAYMENT_VERIFICATION_REQUIRED',
          'Online order payment status cannot be manually marked as Paid; Phase 3 Razorpay verification is required. Only manual offline orders with explicit offline confirmation can record manual payment.'
        );
      }
      patch.paymentStatus = updates.paymentStatus;
      patch.paymentVerifiedManually = true;
      if (updates.paymentReference !== undefined) {
        patch.paymentReference = updates.paymentReference;
      }
      auditSummary.offlinePaymentChange = `${prevPayment} -> ${updates.paymentStatus}`;
    } else if (updates.paymentReference !== undefined && raw.source === 'offline') {
      patch.paymentReference = updates.paymentReference;
    }

    for (const field of ['courier', 'tracking', 'dispatchDate', 'estimatedDeliveryDate', 'deliveryNotes', 'adminNotes']) {
      if (updates[field] !== undefined) {
        patch[field] = updates[field];
        auditSummary[field] = updates[field];
      }
    }

    tx.update(orderRef, patch);
    updatedRecord = normalizeOrderRecord(orderId, { ...raw, ...patch });
  });

  await writeAuditLog({
    db,
    FieldValue,
    adminUser,
    action: 'ORDER_UPDATED',
    targetType: 'orders',
    targetId: orderId,
    summary: auditSummary
  });

  return updatedRecord;
}

/**
 * Separately audited exceptional status override (`PUT /api/admin/orders/:id`)
 * for rare administrative corrections requiring an explicit written reason (>=10 chars).
 * Never alters `paymentStatus`.
 */
export async function overrideAdminOrderStatus({ db, FieldValue, adminUser, orderId, body }) {
  const targetStatus = normalizeFulfilmentStatus(body?.fulfilmentStatus ?? body?.status);
  const reason = cleanText(body?.reason, 400);
  if (!targetStatus) {
    throw new HttpError(400, 'INVALID_STATUS', 'A valid fulfilmentStatus is required.');
  }
  if (!reason || reason.length < 10) {
    throw new HttpError(
      400,
      'MISSING_OVERRIDE_REASON',
      'Exceptional status override requires a detailed written reason (min 10 characters).'
    );
  }

  const orderRef = db.collection('orders').doc(orderId);
  const nowIso = new Date().toISOString();
  let updatedRecord = null;
  let prevFulfilment = null;

  await db.runTransaction(async tx => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) {
      throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    }
    const raw = snap.data();
    prevFulfilment = normalizeFulfilmentStatus(raw.fulfilmentStatus || raw.status) || 'New Order';
    let prodEntries = [];
    let shouldReleaseInventory = false;
    if (
      targetStatus === 'Cancelled' &&
      prevFulfilment !== 'Cancelled' &&
      raw.inventoryReserved === true &&
      !raw.inventoryReleasedAtIso
    ) {
      const alreadyPaid = await isOrderPaidInTx(tx, db, raw);
      if (!alreadyPaid) {
        prodEntries = await planOrderInventoryRestore(tx, { db, order: raw });
        shouldReleaseInventory = true;
      }
    }

    const history = Array.isArray(raw.statusHistory) ? [...raw.statusHistory] : [];
    history.push({
      previousStatus: prevFulfilment,
      newStatus: targetStatus,
      timestamp: nowIso,
      adminUid: adminUser.uid,
      adminEmail: adminUser.email || '',
      actor: 'admin_override',
      note: shouldReleaseInventory
        ? `EXCEPTION OVERRIDE: ${reason} (Unpaid reserved inventory released)`
        : `EXCEPTION OVERRIDE: ${reason}`
    });

    const patch = {
      fulfilmentStatus: targetStatus,
      status: targetStatus,
      statusHistory: history,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    };
    if (shouldReleaseInventory) {
      applyOrderInventoryRestore(tx, { FieldValue, prodEntries });
      patch.inventoryReserved = false;
      patch.inventoryReleasedAtIso = nowIso;
      patch.inventoryReleaseReason = 'admin_override_cancelled';
    }
    tx.update(orderRef, patch);
    updatedRecord = normalizeOrderRecord(orderId, { ...raw, ...patch });
  });

  await writeAuditLog({
    db,
    FieldValue,
    adminUser,
    action: 'ORDER_STATUS_EXCEPTION_OVERRIDE',
    targetType: 'orders',
    targetId: orderId,
    summary: { previousStatus: prevFulfilment, newStatus: targetStatus, reason }
  });

  return updatedRecord;
}

/**
 * Manual offline order creation by an authorized admin (audited, never touches Razorpay).
 */
export async function createAdminOfflineOrder({ db, FieldValue, adminUser, body }) {
  const customerName = cleanText(body?.customerName, 120);
  const item = cleanText(body?.item, 250);
  if (!customerName || !item) {
    throw new HttpError(400, 'MISSING_FIELDS', 'Customer name and item are required.');
  }

  const email = cleanText(body?.email, 160).toLowerCase();
  const phone = cleanText(body?.phone, 20);
  const amount = Math.max(0, Number(body?.amount) || 0);
  const cost = Math.max(0, Number(body?.cost) || 0);
  const rawFulfilment = body?.fulfilmentStatus ?? body?.status;
  let fulfilmentStatus = 'New Order';
  if (rawFulfilment !== undefined && String(rawFulfilment).trim() !== '') {
    fulfilmentStatus = normalizeFulfilmentStatus(rawFulfilment);
    if (!fulfilmentStatus) {
      throw new HttpError(400, 'INVALID_STATUS', 'Unsupported fulfilment status value.');
    }
  }
  const paymentStatus = normalizePaymentStatus(body?.paymentStatus) || 'Pending';
  const paymentMethod = cleanText(body?.paymentMethod || 'Cash', 60) || 'Cash';
  const address = cleanText(body?.address, 400);
  const notes = cleanText(body?.notes, 600);
  const nowIso = new Date().toISOString();

  const docData = {
    customerName,
    phone,
    email,
    item,
    items: [
      {
        productId: cleanText(body?.productId, 120),
        name: item,
        variant: '',
        size: '',
        qty: Math.max(1, Number(body?.qty) || 1),
        unitPrice: amount,
        lineSubtotal: amount,
        availability: 'in-stock',
        category: ''
      }
    ],
    amount,
    merchandiseSubtotal: amount,
    shippingCharge: 0,
    deliveryCharge: 0,
    discount: 0,
    totalAmount: amount,
    currency: CURRENCY,
    cost,
    paymentMethod,
    paymentStatus,
    fulfilmentStatus,
    status: fulfilmentStatus,
    address,
    notes,
    source: 'offline',
    statusHistory: [
      {
        previousStatus: null,
        newStatus: fulfilmentStatus,
        timestamp: nowIso,
        adminUid: adminUser.uid,
        adminEmail: adminUser.email || '',
        actor: 'admin_offline',
        note: 'Offline order created by administrator'
      }
    ],
    createdAt: FieldValue.serverTimestamp(),
    createdAtIso: nowIso,
    updatedAt: FieldValue.serverTimestamp(),
    updatedAtIso: nowIso
  };

  const ref = await db.collection('orders').add(docData);

  await writeAuditLog({
    db,
    FieldValue,
    adminUser,
    action: 'OFFLINE_ORDER_CREATED',
    targetType: 'orders',
    targetId: ref.id,
    summary: { customerName, item, totalAmount: amount, paymentStatus, fulfilmentStatus }
  });

  return normalizeOrderRecord(ref.id, { ...docData, createdAt: nowIso });
}

/**
 * Create a return request securely in `returnRequests` tied to owning `uid` + `orderId`
 * (without altering historical `returns` records or allowing customer status spoofing).
 */
export async function submitCustomerReturn({ db, FieldValue, user, body }) {
  const input = validateReturnPayload(body);

  const orderSnap = await db.collection('orders').doc(input.orderId).get();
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
    throw new HttpError(403, 'FORBIDDEN', 'You can only submit return requests for your own orders.');
  }

  const reqDoc = {
    uid: user.uid,
    orderId: orderSnap.id,
    orderDisplayId: orderSnap.id.slice(-8).toUpperCase(),
    name: order.customerName || user.name || '',
    email: user.email || order.email || '',
    phone: order.phone || '',
    item: input.item || order.item || '',
    type: input.type,
    reason: input.reason,
    notes: input.notes,
    status: 'pending',
    createdAt: FieldValue.serverTimestamp(),
    createdAtIso: new Date().toISOString()
  };

  const ref = await db.collection('returnRequests').add(reqDoc);
  return { id: ref.id, ...reqDoc, createdAt: reqDoc.createdAtIso };
}

/**
 * Release reserved numeric product inventory when an unpaid online order expires
 * or has failed/abandoned payment without double-restoring stock.
 */
export async function releaseExpiredUnpaidReservation({ db, FieldValue, orderId, nowMs = Date.now() }) {
  const orderRef = db.collection('orders').doc(orderId);
  const nowIso = new Date(nowMs).toISOString();
  let result = { released: false, reason: 'not_applicable' };

  await db.runTransaction(async tx => {
    const oSnap = await tx.get(orderRef);
    if (!oSnap.exists) {
      throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    }
    const order = oSnap.data();
    if (!order.inventoryReserved || order.inventoryReleasedAtIso) {
      result = { released: false, reason: 'already_released_or_unreserved' };
      return;
    }
    const prevStatus = normalizeFulfilmentStatus(order.fulfilmentStatus || order.status) || 'New Order';
    if (prevStatus !== 'New Order' && prevStatus !== 'Cancelled') {
      result = { released: false, reason: `order_status_${prevStatus}` };
      return;
    }
    const alreadyPaid = await isOrderPaidInTx(tx, db, order);
    if (alreadyPaid) {
      result = { released: false, reason: 'payment_settled' };
      return;
    }
    const payStatus = normalizePaymentStatus(order.paymentStatus) || 'Pending';
    const expMs = Date.parse(order.paymentReservationExpiresAtIso || '');
    const eligible =
      prevStatus === 'Cancelled' || payStatus === 'Failed' || (Number.isFinite(expMs) && nowMs >= expMs);
    if (!eligible) {
      result = { released: false, reason: 'reservation_active' };
      return;
    }

    const prodEntries = await planOrderInventoryRestore(tx, { db, order });
    applyOrderInventoryRestore(tx, { FieldValue, prodEntries });

    const releaseReason =
      prevStatus === 'Cancelled'
        ? 'cancelled_unpaid_cleanup'
        : payStatus === 'Failed'
        ? 'payment_failed'
        : 'reservation_expired';
    const history = Array.isArray(order.statusHistory) ? [...order.statusHistory] : [];
    history.push({
      previousStatus: prevStatus,
      newStatus: 'Cancelled',
      timestamp: nowIso,
      adminUid: null,
      adminEmail: null,
      actor: 'system_reservation_expiry',
      note:
        prevStatus === 'Cancelled'
          ? 'Unpaid cancelled order stock released atomically'
          : 'Unpaid payment reservation expired; numeric stock released'
    });

    tx.update(orderRef, {
      fulfilmentStatus: 'Cancelled',
      status: 'Cancelled',
      inventoryReserved: false,
      inventoryReleasedAtIso: nowIso,
      inventoryReleaseReason: releaseReason,
      statusHistory: history,
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso
    });
    result = { released: true, releasedAtIso: nowIso, reason: releaseReason };
  });

  return result;
}
