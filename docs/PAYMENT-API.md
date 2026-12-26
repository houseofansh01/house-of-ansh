# HOUSE OF ANSH — PAYMENT API SPECIFICATION

All API routes run on Vercel Serverless Functions with `Cache-Control: no-store`. Customer endpoints require `Authorization: Bearer <Firebase ID Token>`; Admin endpoints additionally require custom claim `decoded.admin === true`.

---

## 1. Public Store Capabilities

### `GET /api/health`
Returns centralized shipping, business rules, and live gateway availability under `rules.paymentProvider`:
```json
{
  "ok": true,
  "phase": "3",
  "rules": {
    "currency": "INR",
    "codEnabled": false,
    "couponsEnabled": false,
    "paymentProvider": {
      "configured": false,
      "enabled": false,
      "activeProvider": null,
      "plannedProvider": "payu",
      "status": "NOT_CONFIGURED",
      "message": "Online payments are temporarily unavailable. Please try again later."
    }
  }
}
```

---

## 2. Customer Order & Payment Endpoints (`withAuth`)

### `POST /api/orders/create`
Creates a server-authoritative order from canonical Firestore product prices.
- **Unconfigured Provider Gate (SEC-14):** Rejects public customer checkout with `503 PAYMENT_PROVIDER_NOT_CONFIGURED` while `getPaymentProviderStatus().configured === false` (`checkout.html` simultaneously disables `#place-btn` and renders `"Online payments are temporarily unavailable. Please try again later."`). Controlled test injections or future configured gateway providers still exercise full `createServerOrder` transaction semantics.
- **Duplicate Unpaid Order Protection:** Rejects repeated distinct-idempotency-key submissions by the same UID matching an active unpaid `New Order` + `Pending` with identical canonical item/address fingerprint (`409 DUPLICATE_UNPAID_ORDER`).

### `POST /api/payments/create`
Creates a transaction-safe `payments` record linked to an existing unpaid customer order.
- **Request Body:** `{ orderId, idempotencyKey (required, 8-128 chars), paymentMethod (optional; COD rejected), amount (optional sanity check — rejected if != server order total) }`
- **Security Controls:**
  - Enforces `order.customerUid === user.uid` (or unlinked historical order matching `user.email_verified === true`).
  - Rejects `order` if `Cancelled` (`409 ORDER_CANCELLED`) or already `Paid` (`409 ORDER_ALREADY_PAID`).
  - Enforces single active payment per order (`409 PAYMENT_ALREADY_EXISTS`) unless replaying exact `idempotencyKey` (`200 deduplicated: true`).
  - Rejects key reuse with changed payload (`409 IDEMPOTENCY_KEY_CONFLICT`).
- **Response (`201` created / `200` replayed):** Returns `providerConfigured: false`, `providerStatus: "NOT_CONFIGURED"`, sanitized `payment` (`paymentStatus: "CREATED"`), and explicit unavailability message.

### `GET /api/payments/[id]`
Returns safe customer-facing fields (`sanitizePaymentForCustomer`) for `paymentId`, enforcing `payment.customerUid === user.uid` (`403 FORBIDDEN` otherwise). Omits `requestHash` and internal admin fields.

### `POST /api/payments/verify`
Gateway verification entrypoint (`verifyCustomerPayment`).
- Rejects client-submitted `{ status: "SUCCESS", paid: true }` without real gateway verification.
- Returns `503 PAYMENT_PROVIDER_NOT_CONFIGURED` while no gateway adapter is configured.
- When a future adapter is wired, validates verified amount equals `payment.amountPaise`, enforces `ALLOWED_PAYMENT_TRANSITIONS`, and updates `orders.paymentStatus` independently of `fulfilmentStatus`.

---

## 3. Provider Webhook Route

### `POST /api/payments/webhook/[provider]`
Server-to-server gateway event handler scaffold.
- Blocks browser requests with an `Origin` header (`403 FORBIDDEN_WEBHOOK_ORIGIN`).
- Rejects unsupported providers (`400 UNSUPPORTED_PAYMENT_PROVIDER`).
- Rejects unconfigured providers (`503 PAYMENT_PROVIDER_NOT_CONFIGURED`).
- Requires valid cryptographic signature (`401 MISSING_WEBHOOK_SIGNATURE` / `401 INVALID_WEBHOOK_SIGNATURE`) and deduplicates event IDs atomically in `paymentWebhookEvents/{provider}_{eventId}`.

---

## 4. Admin Payments & Refunds Endpoints (`withAdmin`)

### `GET /api/admin/payments`
Bounded (`limit <= 200`, max scan cap `1,000`), composite-indexed on `paymentStatus + createdAt DESC`, searchable (`search` across `paymentId`, `orderId`, `customerEmail`, `customerName`, `providerTransactionId`), and filterable (`paymentStatus`, `dateFrom`, `dateTo`) listing returning gateway status counts plus financial accounting summary: `grossCapturedInr`, `completedRefundedInr`, `pendingRefundsInr`, `reconciliationHeldInr`, and `netCollectedInr` (`grossCapturedInr - completedRefundedInr`).

### `GET /api/admin/payments/[id]`
Returns complete sanitized payment record (`gatewayPaymentVerified` preserved across legacy/refund states), normalized `reconciliation` case (`normalizeReconciliationRecord`), associated order summary, and linked `refunds`. Note: No admin endpoint exists to mark an online payment `SUCCESS`.

### `POST /api/admin/refunds`
Creates a `PENDING` manual-offline refund record (`refunds/{refundId}`, `refundMode: "MANUAL_OFFLINE_RECORD"`, preserving `originalReason`) inside a Firestore transaction after validating strict positive safe-integer `amountPaise` (rejecting decimals, strings, zero/negative values, `NaN`/`Infinity`, or sub-paise INR inputs), verifying `paymentStatus` is `SUCCESS`, `PARTIALLY_REFUNDED`, `REFUND_PENDING`, or `RECONCILIATION_REQUIRED`, remaining refundable paise `>= requestedAmountPaise` (`400 REFUND_EXCEEDS_REMAINING`), blocking refunds on `MANUALLY_RESOLVED`/`REFUNDED` reconciliations (`409`), and enforcing mandatory `idempotencyKey` (`400 MISSING_IDEMPOTENCY_KEY` / `409 IDEMPOTENCY_KEY_CONFLICT`).

### `PATCH /api/admin/refunds/[id]`
Transitions a `PENDING` refund record to `COMPLETED` or `FAILED` cleanly via `ALLOWED_REFUND_TRANSITIONS`. Transitioning to `COMPLETED` requires explicit `confirmManualRefund: true` (`400 MANUAL_REFUND_CONFIRMATION_REQUIRED`) and a meaningful external `providerRefundReference` (>= 4 chars, `400 MISSING_REFUND_REFERENCE`), records `confirmedByUid`/`confirmedByEmail`/`confirmedAtIso`, preserves `originalReason`, appends immutable `statusHistory`, reconciles `payments.refundedAmountPaise`/`pendingRefundsPaise`/`paymentStatus` (`PARTIALLY_REFUNDED` / `REFUNDED` / `SUCCESS` / `RECONCILIATION_REQUIRED`) and `orders.paymentStatus` (`"Refunded"` on full refund), synchronizes linked `paymentReconciliations` (`REFUNDED` on full completion, `PENDING_REVIEW` on partial completion or failure), and logs `ADMIN_REFUND_MANUAL_COMPLETED` / `RECONCILIATION_REFUND_COMPLETED` in `adminAuditLogs`.

### `GET /api/admin/reconciliations` (`withAdmin`)
Paginated (`page`, `limit` up to `200`), searchable (`search` across `reconciliationId`, `paymentId`, `orderId`, `orderDisplayId`, `customerEmail`, `providerTransactionId`), and filterable (`reconciliationStatus`, `dateFrom`, `dateTo`) listing returning summary status counts (`PENDING_REVIEW`, `REFUND_PENDING`, `REFUNDED`, `MANUALLY_RESOLVED`) and open exposure in INR/paise.

### `GET / PATCH / POST /api/admin/reconciliations/[id]` (`withAdmin`)
- `GET`: returns reconciliation case details, sanitized payment, order summary (`Cancelled` / release metadata), and linked refunds (`?markReviewed=1` records an audited `RECONCILIATION_REVIEWED` entry).
- `PATCH` / `POST`: requires explicit `action`:
  - `ADD_NOTE`: stores admin-only internal notes (`adminNotes`, never returned on customer endpoints) and appends `ADMIN_NOTE_ADDED` to `history` & `adminAuditLogs`.
  - `REFUND`: validates `idempotencyKey`, remaining balance bounds, and duplicate pending/resolved guard (`409`), creating a linked offline refund record in `REFUND_PENDING`.
  - `MANUAL_REVIEW_RESOLUTION`: requires `confirmManualResolution: true` and `reason` >= 10 characters; marks `MANUALLY_RESOLVED` cleanly without reactivating cancelled orders or inventing customer credits.

---

## 5. Protected Internal Maintenance Route (`CRON_SECRET` / `withAdmin`)

### `POST /api/internal/cleanup-reservations`
Requires `Authorization: Bearer <CRON_SECRET>` (constant-time timing-safe comparison, minimum 16 characters) OR Firebase Admin ID token (`decoded.admin === true`). Invokes `releaseAllExpiredUnpaidReservations({ force: true })` to transactionally cancel expired unpaid orders and restore stock once.
