# HOUSE OF ANSH — PAYU INTEGRATION READINESS GUIDE

**Current State:** Gateway-independent infrastructure is complete (`paymentProvider.status === 'NOT_CONFIGURED'`). **Zero PayU-specific code, hashes, or merchant credentials exist in this phase.**

---

## 1. PayU Credentials Needed Later (Vercel Environment Variables Only)

When the House of Ansh PayU merchant account is approved, add these strictly in **Vercel Project Settings -> Environment Variables** (never commit to Git or client HTML):

- `PAYMENT_PROVIDER=payu`
- `PAYU_ENV=test` (then `production` after live sign-off)
- `PAYU_MERCHANT_KEY=<merchant_key>`
- `PAYU_MERCHANT_SALT=<merchant_salt_v1_or_v2>` (server-only cryptographic secret)
- `PAYU_BASE_URL=https://test.payu.in/_payment` (staging) / `https://secure.payu.in/_payment` (production)
- `PAYU_WEBHOOK_SECRET=<configured_webhook_secret_or_salt>`

*(Only `PAYU_MERCHANT_KEY` and PayU checkout POST URL are ever used in browser form handoff if hosted checkout is chosen — **never** expose `PAYU_MERCHANT_SALT` to browser JS.)*

---

## 2. Future PayU Adapter Implementation (`lib/server/payments/adapters/payu-provider.js`)

Create an adapter implementing the contract defined in `lib/server/payments/payment-provider.js` and wire it cleanly inside `getPaymentProviderAdapter()` / `getPaymentProviderStatus()` when `PAYMENT_PROVIDER === 'payu'` and key+salt are configured:

### A. Server-Side Payment Initiation (`initiatePayment`)
1. Customer clicks Pay in `checkout.html` -> `POST /api/orders/create` (unpaid order) -> `POST /api/payments/create`.
2. Backend fetches verified `orders/{orderId}` (`amount`, `customerName`, `email`, `phone`) and transitions payment `CREATED -> INITIATED` (`initiatedAt` recorded).
3. Server computes the authoritative PayU **request SHA-512 hash**:
   `sha512(key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||SALT)`
   - Use canonical `paymentId` as PayU `txnid`.
   - Use `amount` formatted consistently (e.g. `.toFixed(2)` matching integer `amountPaise`).
4. Return signed form parameters (`key`, `txnid`, `amount`, `productinfo`, `firstname`, `email`, `phone`, `surl`, `furl`, `hash`, `actionUrl`) cleanly to checkout so browser submits directly to PayU Hosted Checkout (no sensitive keys sent).

### B. PayU Hash Verification & Success/Failure Callbacks (`verifyCallback`)
1. PayU redirects POST to Vercel callback handlers (`/api/payments/payu/callback` -> delegates to `verifyCustomerPayment`) with `status`, `txnid`, `amount`, `mihpayid`, `hash`, `additional_charges`.
2. Server MUST recompute PayU's **reverse SHA-512 hash** strictly inside `verifyCallback`:
   `sha512(SALT|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)` (including `additional_charges` prefix if returned by PayU).
3. Compare hashes using constant-time comparison (`crypto.timingSafeEqual`), check verified `amountPaise === payment.amountPaise`, and verify status via PayU server-to-server `verify_payment` API before marking `paymentStatus: 'SUCCESS'`.
4. Never trust callback redirect parameters without hash + amount validation. On failure (`FAILED` / `CANCELLED`), redirect customer gracefully to `/checkout` / `/my-orders` with retry option and trigger reservation release if expired.

### C. Webhook Verification & Deduplication (`verifyWebhook` + `webhook-service.js`)
1. Configure PayU Webhook URL to `https://www.houseofansh.in/api/payments/webhook/payu`.
2. Implement `verifyWebhook` validating PayU's webhook HMAC/SHA-512 signature using `PAYU_WEBHOOK_SECRET` / merchant salt before reading body fields.
3. Existing `processProviderWebhook()` already deduplicates event IDs atomically in `paymentWebhookEvents/payu_<eventId>` inside `db.runTransaction` and handles concurrent `callback` + `webhook` races safely (`isAllowedPaymentTransition` + idempotent `SUCCESS` guard).

### D. Payment Reconciliation
- Schedule a lightweight reconciliation check or admin trigger calling PayU's `verify_payment` Server API for `INITIATED` / `PENDING` payments older than 10–15 minutes.
- Reconcile abandoned unpaid orders after `paymentReservationExpiresAtIso` (30 minutes) via `releaseExpiredUnpaidReservation()` (`lib/server/order-service.js`) so numeric `stock` is safely restored.
- Late PayU callback or webhook successes arriving after order cancellation or reservation release automatically route into `paymentReconciliations` (`RECONCILIATION_REQUIRED`) inside `applyLateSettlementReconciliationInTx()`, preserving PayU `mihpayid`/`txnid` evidence for admin refund resolution (`Refund` via PayU `cancel_refund_transaction` or manual review) without ever reactivating cancelled orders.

### E. Refunds Processing (`createRefund`)
- Extend `createAdminRefundRecord()` to invoke PayU's `cancel_refund_transaction` Server API (using `mihpayid`, `txnid`, and `amount`), storing PayU's returned `request_id` in `refunds.providerRefundReference` and reconciling completion via PayU Refund Webhook / polling into `updateAdminRefundStatus()`.

---

## 3. Mandatory Pre-Activation Verification Tests (Before Enabling Live PayU)
1. **Hash Vector Tests:** Unit tests verifying outbound PayU SHA-512 request hash + inbound reverse SHA-512 response hash (both with and without `additional_charges`) and constant-time rejection of tampered amounts/txnid/status.
2. **Callback vs Webhook Race Test:** Concurrent `POST /api/payments/verify` + `POST /api/payments/webhook/payu` for same `paymentId` settle `SUCCESS` exactly once with zero order duplicate side effects.
3. **PayU Test Sandbox End-to-End Test:** Complete INR test payment -> verify `payments.paymentStatus === 'SUCCESS'` & `orders.paymentStatus === 'Paid'` while `orders.fulfilmentStatus` remains `'New Order'`; test failed/abandoned payment -> verify `FAILED` + stock release; test partial & full refund on PayU sandbox.
4. **Live Rules, Emulator & Staging Smoke Test:** Install `firebase-tools` and `@firebase/rules-unit-testing` (Java 25 already present on workstation) to run Firebase Firestore Emulator security-rules & distributed transaction contention tests (`paymentReconciliations`, `providerTransactions`, `refunds`), deploy `firestore.rules` + `firestore.indexes.json` cleanly to `house-of-ansh`, and verify `admin: true` provisioning on `House.of.ansh01@gmail.com`.
