# HOUSE OF ANSH — GATEWAY-INDEPENDENT PAYMENT ARCHITECTURE

**Status:** Implemented cleanly in Phase 3 on `payment-integration` branch (PayU adapter intentionally **NOT** integrated yet; provider state reports `NOT_CONFIGURED`).  
**Stack:** Vercel Serverless Functions (`Node ESM`) + Firebase Admin SDK + Cloud Firestore (`house-of-ansh`, Spark plan) + Firebase Auth (`admin: true` claims).

---

## 1. Design Principles

1. **Gateway Independence:** Core payment creation, state transitions, verification orchestration, webhook deduplication, and refund ledgers live under `lib/server/payments/` and depend strictly on a provider adapter interface (`lib/server/payments/payment-provider.js`), never on PayU or Razorpay internals.
2. **Server-Authoritative Pricing & Paise Precision:** Every payable amount is fetched server-side from Firestore `orders/{orderId}` (`totalAmount`) and tracked in integer paise (`amountPaise = Math.round(amount * 100)`), eliminating floating-point drift and ignoring/rejecting mismatched client-supplied amounts.
3. **Strict Payment vs Fulfilment Separation:** Orders maintain two independent lifecycles:
   - **Order Fulfilment Status:** `New Order`, `Confirmed`, `Processing`, `Ready to Ship`, `Shipped`, `Out for Delivery`, `Delivered`, `Cancelled`, `Return Requested`, `Returned`.
   - **Payment Status (`payments`):** `CREATED`, `INITIATED`, `PENDING`, `SUCCESS`, `RECONCILIATION_REQUIRED`, `FAILED`, `CANCELLED`, `REFUND_PENDING`, `PARTIALLY_REFUNDED`, `REFUNDED`.
   - **Reconciliation Status (`paymentReconciliations`):** `PENDING_REVIEW`, `REFUND_PENDING`, `REFUNDED`, `MANUALLY_RESOLVED`.
   Shipping/delivering an order never marks payment successful, verified payment never alters fulfilment transitions automatically, and a verified late payment arriving after order cancellation/inventory release never reactivates the order (`orders.paymentStatus` stays unpaid; `payments.paymentStatus` becomes `RECONCILIATION_REQUIRED`).
4. **No Fake Payment Success:** While `UnconfiguredPaymentProvider` is active, customer verification (`POST /api/payments/verify`) returns `503 PAYMENT_PROVIDER_NOT_CONFIGURED`, checkout displays *"Online payments are temporarily unavailable. Please try again later."*, and unpaid orders stay explicitly `Pending` (`Unpaid`).

---

## 2. Backend Module Map (`lib/server/payments/`)

| Module | Responsibility |
| :--- | :--- |
| `lib/server/payments/payment-status.js` | Canonical `PAYMENT_GATEWAY_STATUSES` & `REFUND_STATUSES`, explicit state transition maps (`ALLOWED_PAYMENT_TRANSITIONS`, `ALLOWED_REFUND_TRANSITIONS`), `toPaise()` / `fromPaise()`, and order `paymentStatus` projection. |
| `lib/server/payments/payment-provider.js` | Provider adapter interface (`initiatePayment`, `verifyCallback`, `verifyWebhook`, `createRefund`) and `UnconfiguredPaymentProvider` returning explicit `NOT_CONFIGURED` state. |
| `lib/server/payments/payment-repository.js` | Firestore normalization and customer-safe sanitization helpers (`normalizePaymentRecord`, `sanitizePaymentForCustomer`, `normalizeRefundRecord`, `sanitizeProviderReference`) ensuring secrets/raw payloads are never stored or leaked. |
| `lib/server/payments/payment-service.js` | `createCustomerPayment`, `getCustomerPayment`, paginated/searchable `listAdminPayments`, and `getAdminPaymentDetail`. |
| `lib/server/payments/payment-verification.js` | `verifyCustomerPayment` enforcing ownership, `provider.isConfigured()`, cryptographic verification outside Firestore transactions, amount verification, and atomic state update. |
| `lib/server/payments/webhook-service.js` | `processProviderWebhook` enforcing provider config, origin check, cryptographic signature verification, and deterministic `paymentWebhookEvents` deduplication inside `db.runTransaction`. |
| `lib/server/payments/refund-service.js` | `createAdminRefundRecord` and `updateAdminRefundStatus` enforcing `admin === true`, integer-paise refundable balance bounds, concurrent over-refund prevention, reconciliation status sync, and `adminAuditLogs`. |
| `lib/server/payments/reconciliation-service.js` | `detectLateSettlementConflict`, `applyLateSettlementReconciliationInTx`, paginated `listAdminReconciliations`, `getAdminReconciliationDetail`, `addReconciliationAdminNote`, and audited `resolveReconciliationManually`. |

---

## 3. Firestore Data Model

### `payments/{paymentId}`
- `paymentId`, `orderId`, `orderDisplayId`, `customerUid`, `customerName`, `customerEmail`
- `amount` (INR), `amountPaise` (integer), `refundedAmountPaise` (integer), `pendingRefundsPaise` (integer), `currency` (`"INR"`)
- `provider` (`"none"` until connected; future `"payu"`), `providerTransactionId`, `paymentMethod`
- `paymentStatus` (`CREATED`..`REFUNDED`)
- `idempotencyKey`, `requestHash` (internal SHA-256 payload digest)
- `createdAt`, `updatedAt`, `initiatedAt`, `verifiedAt`, `failureReason`, `providerResponseReference`

### `refunds/{refundId}`
- `refundId`, `paymentId`, `orderId`, `amount` (INR), `amountPaise` (integer), `currency` (`"INR"`)
- `reason`, `refundStatus` (`PENDING` | `COMPLETED` | `FAILED`), `providerRefundReference`
- `adminUid`, `adminEmail`, `createdAt`, `updatedAt`, `processedAt`

### `paymentReconciliations/{rec_{paymentId}}` (Phase 3.3 Late Payment Reconciliation)
- `reconciliationId` (deterministic `rec_<paymentId>` preventing duplicates), `paymentId`, `orderId`, `orderDisplayId`, `customerUid`, `customerEmail`
- `provider`, `providerTransactionId`, `paymentMethod`, `amount` (INR), `amountPaise` (integer), `currency` (`"INR"`)
- `originalOrderStatus`, `originalPaymentStatus`, `reason` (`ORDER_CANCELLED` / `INVENTORY_ALREADY_RELEASED` / `RESERVATION_NOT_ACTIVE` / `ORDER_TERMINAL_STATUS`), `reasonDetail`, `source`, `webhookEventId`
- `reconciliationStatus` (`PENDING_REVIEW` | `REFUND_PENDING` | `REFUNDED` | `MANUALLY_RESOLVED`)
- `linkedRefundId`, `resolutionType` (`REFUND` | `MANUAL_REVIEW_RESOLUTION`), `resolutionReference`, `resolutionNote`, `resolvedAt`, `resolvedBy`, `adminNotes`, `history`, `verifiedAt`

### Idempotency & Webhook Collections (Server-Only)
- `paymentIdempotencies/{uid}_{idempotencyKey}` — Prevents duplicate concurrent payment creation or key reuse across distinct payloads.
- `refundIdempotencies/{adminUid}_{idempotencyKey}` — Enforces mandatory idempotency (`idempotencyKey` + `requestHash`) on admin refund creation.
- `paymentWebhookEvents/{provider}_{eventId}` — Deterministic webhook deduplication store guaranteeing each gateway event mutates payment/order state at most once.
- `providerTransactions/{provider}_{providerTransactionId}` — Unique transaction lock preventing a single provider transaction ID from settling multiple orders/payments.

---

## 4. Inventory Reservation Expiry & Release Strategy (SEC-12)

When `createServerOrder` reserves numeric `stock` on `products/{productId}`, the order records:
- `inventoryReserved: true`
- `inventoryReservationExpiresAt` / `paymentReservationExpiresAtIso` (default **30 minutes** from creation)

`releaseExpiredUnpaidReservation({ db, FieldValue, orderId, nowMs })` (`lib/server/order-service.js`) runs atomically inside `db.runTransaction` once `paymentStatus === 'Failed'` or `nowMs >= Date.parse(expiresAt)` — strictly skipping orders already marked `Paid`, settled in `payments/{activePaymentId}` (`SUCCESS` / `PARTIALLY_REFUNDED` / `REFUNDED` / `REFUND_PENDING`), transitioned beyond `New Order`, missing valid timestamps, or already released (`inventoryReleasedAtIso`):
1. Restores reserved `item.qty` back to every product in `itemsSnapshot` on `products/{pid}.stock` (and flips `'out-of-stock'` back to `'in-stock'` when `stock > 0`).
2. Transitions the abandoned order cleanly to `Cancelled` with `inventoryReserved: false`, `inventoryReleasedAtIso` timestamp, and `statusHistory` audit entry (`actor: 'system_reservation_expiry'`), preventing double stock restoration on retries.

### Execution Mechanism (Spark + Hobby Compatible)
- **Throttled opportunistic cleanup (`releaseAllExpiredUnpaidReservations`)**: Runs bounded (`maxOrders: 25`, 30-second per-`db` cooldown unless `force: true`) inside `GET /api/admin/orders` (`listAdminOrders`) regardless of gateway status, and inside `createServerOrder` (`force: true`, error-isolated) when a payment provider is configured. *(Note: while PayU is `NOT_CONFIGURED`, `POST /api/orders/create` returns `503` before `createServerOrder`, so cleanup runs via `listAdminOrders` and the protected internal endpoint below.)*
- **Immediate unpaid cancellation release**: Cancelling an unpaid reserved order via `updateAdminOrder` or `overrideAdminOrderStatus` releases its numeric `stock` atomically inside the same Firestore transaction (`inventoryReserved: false`, `inventoryReleaseReason: 'admin_cancelled'`), while concurrent payment verification/webhooks reject already-cancelled orders (`409 ORDER_ALREADY_CANCELLED`). Settled `Paid` orders never trigger unpaid inventory cleanup.
- **Protected internal cleanup route (`POST /api/internal/cleanup-reservations`)**: Protected by constant-time `Authorization: Bearer <CRON_SECRET>` (or Firebase Admin `admin: true` claim) for optional external/scheduler invocation without requiring paid Firebase Blaze Cloud Functions or paid Vercel cron tiers (`vercel.json` production schedule left untouched).

---

## 5. Financial Accounting, Delayed Replay & Bounded Pagination (Phase 3.3.1)

- **Delayed Gateway Replay (`webhook-service.js` & `payment-verification.js`):** Verified `SUCCESS` notifications arriving for payments already in `SUCCESS`, `RECONCILIATION_REQUIRED`, `REFUND_PENDING`, `PARTIALLY_REFUNDED`, or `REFUNDED` verify that the incoming `providerTransactionId` matches `payment.providerTransactionId` (rejecting mismatched IDs with `409 PROVIDER_TXN_MISMATCH`) and return idempotent `deduplicated: true` without overwriting existing refund balances, reconciliation outcomes, or `providerTransactions` lock `createdAt` timestamps.
- **Captured Cash vs Refund Accounting (`listAdminPayments`):**
  - `grossCapturedInr`: Sum of `amountPaise` across verified captured payments (`SUCCESS`, `RECONCILIATION_REQUIRED`, `PARTIALLY_REFUNDED`, `REFUNDED`, and verified `REFUND_PENDING`).
  - `completedRefundedInr`: Sum of completed `refundedAmountPaise` on captured payments.
  - `pendingRefundsInr`: Outstanding `pendingRefundsPaise` obligation (never subtracted from net collected cash before `COMPLETED`).
  - `reconciliationHeldInr`: Net unrefunded captured cash currently held on reconciliation cases (`RECONCILIATION_REQUIRED`, or `reconciliationRequired` still in refund-pending/partial states).
  - `netCollectedInr`: `grossCapturedInr - completedRefundedInr`.
- **Legacy Payment Compatibility (`normalizePaymentRecord`):** Historical `SUCCESS`, `PARTIALLY_REFUNDED`, and `REFUNDED` documents infer `gatewayPaymentVerified: true` via `isVerifiedCapturedPayment()` without marking unverified records (`CREATED`, `INITIATED`, `PENDING`, `FAILED`, `CANCELLED`) as verified.
- **Bounded Scans & Index Limitations:** `listAdminPayments` and `listAdminReconciliations` apply indexed `.where('paymentStatus' | 'reconciliationStatus', '==', status).orderBy('createdAt', 'desc')` queries when filtering by status and enforce a bounded `.limit(1000)` ceiling (`pagination.truncated`), avoiding unbounded collection scans while documenting that full-text substring searches still operate within that 1,000-record bounded window.
