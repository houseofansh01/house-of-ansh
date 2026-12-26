# HOUSE OF ANSH — PHASE 2 FINAL SECURITY REVIEW & REMEDIATION REPORT

**Review Date:** 2026-12-26  
**Repository:** `houseofansh01/house-of-ansh` (`payment-integration` branch)  
**Scope:** Independent pre-staging review and security remediation verification covering SEC-01 through SEC-11.  
**Live Deployment Status:** Production Firebase rules/indexes and custom claims remain **UNVERIFIED / UNKNOWN** (no Firebase CLI authentication or Admin SDK credentials present in this workspace). Zero changes were deployed, pushed to GitHub, merged to `main`, or written to live Firebase records.

---

## Executive Recommendation

**Recommendation: `1. Ready for staging.`**

All eight targeted security and functional findings (`SEC-01` through `SEC-08`) plus both low-severity cleanups (`SEC-10`, `SEC-11`) have been remediated and verified locally across **`24/24` passing automated tests**. Staging deployment on Vercel Preview + authenticated Firebase setup should proceed next, subject to resolving the live Firebase/Vercel environment configuration blockers listed in the final section before customer traffic.

---

## Summary Remediation Matrix (SEC-01 through SEC-11)

| ID | Severity | Status After Remediation | Tests Verified | Remaining Limitation |
| :--- | :--- | :--- | :--- | :--- |
| `SEC-01` | **High** | **Resolved** | `SEC-01` in `security-audit-cases.test.js` (**Passed**) | Existing customers must verify email once before claiming legacy unlinked records |
| `SEC-02` | **High** | **Resolved** | `SEC-02` in `security-audit-cases.test.js` (**Passed**) | Verified with `MockFirestore` optimistic tx contention; live Firestore contention awaits staging |
| `SEC-03` | **High** | **Resolved** | `SEC-03` in `security-audit-cases.test.js` (**Passed**) | Static `innerHTML` callers verified; live DOM Playwright XSS check requires staging |
| `SEC-04` | **High** | **Resolved** (Local Rules) | `Static security audit` in `auth-and-security.test.js` (**Passed**) | `firestore.rules` is not yet deployed to Firebase `house-of-ansh` |
| `SEC-05` | **Medium** | **Resolved** | `SEC-05 & SEC-06` in `security-audit-cases.test.js` (**Passed**) | Verified via API handler mocks |
| `SEC-06` | **Medium** | **Resolved** | `SEC-05 & SEC-06` + `Manual fulfilment` (**Passed**) | Exceptional `PUT` overrides require Staging UI button if desired later |
| `SEC-07` | **Medium** | **Resolved** | `SEC-07` in `security-audit-cases.test.js` (**Passed**) | Tested `sanitizeRedirectTarget` directly in Node |
| `SEC-08` | **Medium** | **Resolved** | `SEC-08` in `security-audit-cases.test.js` (**Passed**) | `checkout.html` always supplies `idempotencyKey`; custom API callers must include it |
| `SEC-09` | **Medium** | **Deployment Blocker** (Pending Live Access) | — | Live prod rules/indexes remain `UNKNOWN`; `enquiries`/`reviews` rely on `isAdmin()` rule deployment |
| `SEC-10` | **Low** | **Resolved** | `SEC-10 & SEC-11` (**Passed**) | None |
| `SEC-11` | **Low** | **Resolved** | `Static security audit` + `SEC-10 & SEC-11` (**Passed**) | `limit=all` loads orders via server; consider cursor pagination only at high scale |

---

## Detailed Remediation Log (SEC-01 through SEC-11)

### `SEC-01` — Legacy Email Ownership Verification (High)
- **Original Issue:** Email-based fallback queries in `listCustomerOrders`, `submitCustomerReturn`, `createCustomerProfileHandler`, and `createCustomerReturnsHandler` matched unlinked legacy records against `user.email` without checking `user.email_verified === true`. `login.html` also registered Email/Password accounts without calling `sendEmailVerification()`.
- **Fix Implemented:**
  - Enforced `user.email_verified === true` on every email-fallback query/association path while keeping UID-based (`customerUid == user.uid`, `customers/{uid}`, `uid == user.uid`) access intact.
  - Added `sendEmailVerification(cred.user)` inside `doSignUp` in `login.html` and surfaced an explicit email-verification notice before redirecting.
- **Files Changed:** `lib/server/order-service.js` (`listCustomerOrders`, `submitCustomerReturn`), `api/customers/profile.js`, `api/returns/index.js`, `login.html`.
- **Tests Added:** `SEC-01: unverified email blocked from claiming legacy orders/profiles/returns; verified & UID access preserved` in `tests/security-audit-cases.test.js`.
- **Test Result:** **Passed.** Verified unverified email (`email_verified: false`) cannot read legacy email-only orders, cannot merge legacy `customers` profile, and receives `403 FORBIDDEN` when filing a return against a legacy email-only order, while still accessing its own `customerUid`-bound orders; verified email (`email_verified: true`) succeeds cleanly.
- **Remaining Limitation:** Unlinked pre-Phase-2 customers who verify their email regain historical access smoothly; unverified accounts are restricted to UID-owned data until verified. Live Firebase email delivery requires Firebase Auth testing on staging.

### `SEC-02` — Atomic Inventory Validation & Transactional Product Reads (High)
- **Original Issue:** `createServerOrder` fetched `products/{pid}` outside `db.runTransaction(...)` and lacked numeric inventory validation or atomic stock decrement under concurrent requests.
- **Fix Implemented:**
  - Moved all product reads (`tx.get(prodRef)`) strictly inside `db.runTransaction(...)` before any writes (`Phase 1 reads`, `Phase 2 writes`).
  - Re-checked `availability !== 'out-of-stock'` and aggregated per-product quantities inside the transaction.
  - When numeric `prod.stock` exists (`typeof prod.stock === 'number'`), validated `prod.stock >= totalQty` (`409 INSUFFICIENT_STOCK`) and atomically decremented stock (auto-setting `availability: 'out-of-stock'` when reaching `0`). Preserved existing stockless products without inventing numeric stock.
  - Kept customer profile/orderCount writes strictly outside the transaction callback after commit (and skipped on idempotent replay).
- **Files Changed:** `lib/server/order-service.js` (`createServerOrder`).
- **Tests Added:** `SEC-02: concurrent orders against stock=1 allow only 1 winner, keep stock >= 0, skip decrement on replay, and preserve stockless products` in `tests/security-audit-cases.test.js`.
- **Test Result:** **Passed.** Under `Promise.all` contention against `stock: 1`, `MockFirestore` optimistic locking permitted exactly one `201` order (`stock === 0`, `availability === 'out-of-stock'`) and returned `409` (`INSUFFICIENT_STOCK`/`PRODUCT_OUT_OF_STOCK`) for the second; idempotent replay returned `200 deduplicated: true` without touching stock; stockless product orders left `stock === undefined`.
- **Remaining Limitation:** Concurrency tested with upgraded optimistic-locking `MockFirestore`; live Cloud Firestore contention should be smoke-tested on staging.

### `SEC-03` — Stored XSS Prevention (High)
- **Original Issue:** `my-orders.html`, `my-account.html`, and `index.html` interpolated order items, variants, sizes, tracking numbers, courier names, return notes, queries, and admin replies raw into `innerHTML` and `href` attributes. `index.html:renderReviews` only escaped `<`.
- **Fix Implemented:**
  - Added shared browser+Node module `lib/shared/security-helpers.js` exporting `escHtml()` (escapes `& < > " '`) and `safeTrackingHref()` (encodes tracking codes including `()` and validates HTTPS protocol from courier allowlist).
  - Updated `loadOrders` (`my-orders.html`), `loadReturns` & `loadQueries` (`my-account.html`), `window.doTrack` (`index.html`), and `renderReviews` (`index.html`) to escape all untrusted fields, validate tracking URLs, and use DOM `textContent` for error rendering.
- **Files Changed:** `lib/shared/security-helpers.js`, `my-orders.html`, `my-account.html`, `index.html`.
- **Tests Added:** `SEC-03: escHtml & safeTrackingHref sanitize XSS payloads, attribute quotes, and javascript URLs` in `tests/security-audit-cases.test.js` (testing `<img src=x onerror=alert(1)>`, `<script>alert(1)</script>`, attribute quote breakouts, and `javascript:` tracking inputs).
- **Test Result:** **Passed.**
- **Remaining Limitation:** Browser DOM rendering should be spot-checked in Vercel Preview (`Playwright` / DevTools).

### `SEC-04` — Direct Client `returnRequests` Creation Disabled (High)
- **Original Issue:** `firestore.rules` still allowed direct client `create` on `returnRequests` via the Firebase Web SDK, bypassing `POST /api/returns` order ownership validation.
- **Fix Implemented:** Set `allow create: if false;` on `match /returnRequests/{reqId}` while preserving owner/admin reads (`isAdmin() || (isSignedIn() && resource.data.uid == request.auth.uid)`) and admin update/delete.
- **Files Changed:** `firestore.rules`.
- **Tests Added:** Updated `Static security audit` in `tests/auth-and-security.test.js` verifying `allow create: if false;` in `firestore.rules`, plus cross-customer `/api/returns` checks.
- **Test Result:** **Passed.**
- **Remaining Limitation:** `firestore.rules` has **not** been deployed to live Firebase `house-of-ansh` yet.

### `SEC-05` — Offline Order Fulfilment Status Field Alignment (Medium)
- **Original Issue:** `createAdminOfflineOrder` only read `body?.status`, ignoring `body?.fulfilmentStatus` submitted by `admin.html` (`saveOrder`).
- **Fix Implemented:** Updated `createAdminOfflineOrder` to read `body?.fulfilmentStatus ?? body?.status`, validate non-empty values against `normalizeFulfilmentStatus` (throwing `400 INVALID_STATUS` on invalid values), and default `'New Order'` only when omitted.
- **Files Changed:** `lib/server/order-service.js` (`createAdminOfflineOrder`).
- **Tests Added:** `SEC-05 & SEC-06` regression test verifying offline order with `fulfilmentStatus: 'Processing'` saves `'Processing'` and rejects `'BogusState'`.
- **Test Result:** **Passed.**
- **Remaining Limitation:** None.

### `SEC-06` — Explicit Fulfilment State Transition Map & Audited Override (Medium)
- **Original Issue:** `updateAdminOrder` allowed invalid terminal reversals and arbitrary lifecycle jumps (e.g., `Cancelled -> Delivered`, `Delivered -> Processing`, `Returned -> Shipped`).
- **Fix Implemented:**
  - Added `ALLOWED_FULFILMENT_TRANSITIONS` and `isAllowedFulfilmentTransition()` in `lib/server/business-rules.js`.
  - Enforced transition validation in `updateAdminOrder` (`400 INVALID_STATUS_TRANSITION`) prior to updating `statusHistory` or `adminAuditLogs`, keeping `paymentStatus` independent.
  - Added separately audited `PUT /api/admin/orders/:id` (`overrideAdminOrderStatus` in `api/admin/orders/[id].js` & `lib/server/order-service.js`) requiring a detailed written `reason` (`>= 10` chars) and writing `ORDER_STATUS_EXCEPTION_OVERRIDE` to `adminAuditLogs` + `statusHistory` (`actor: 'admin_override'`) without ever touching `paymentStatus`.
- **Files Changed:** `lib/server/business-rules.js`, `lib/server/order-service.js`, `api/admin/orders/[id].js`.
- **Tests Added:** Positive lifecycle + negative transition suite (`Delivered -> Processing`, `Delivered -> Return Requested -> Delivered -> Returned`, `Returned -> Shipped`, `Cancelled -> Delivered`, audited `PUT` override) in `tests/security-audit-cases.test.js` and updated `tests/orders-and-fulfilment.test.js`.
- **Test Result:** **Passed.**
- **Remaining Limitation:** Admin portal UI (`admin.html`) submits standard `PATCH` transitions cleanly; rare exception overrides use `PUT /api/admin/orders/:id` directly unless an exceptional UI modal is requested later.

### `SEC-07` — Open Redirect Prevention (Medium)
- **Original Issue:** `login.html:redirect()` passed raw `decodeURIComponent(next)` to `window.location.href` without validating origin/path.
- **Fix Implemented:** Implemented `sanitizeRedirectTarget(rawNext, baseOrigin)` in `lib/shared/security-helpers.js` allowing only same-origin relative paths starting with single `/` and rejecting external origins, `//evil.example`, backslashes, control chars, `javascript:`, and `data:` schemes cleanly (`/` fallback). Wired into `login.html`.
- **Files Changed:** `lib/shared/security-helpers.js`, `login.html`.
- **Tests Added:** `SEC-07` positive & malicious redirect tests in `tests/security-audit-cases.test.js`.
- **Test Result:** **Passed.**
- **Remaining Limitation:** None.

### `SEC-08` — Mandatory Idempotency Key, Payload Conflict Check & Mock Transaction Fidelity (Medium)
- **Original Issue:** `idempotencyKey` was optional in `validateCreateOrderPayload`, no payload digest prevented reusing a key for a different order, and `MockFirestore.runTransaction` lacked optimistic concurrency serialization.
- **Fix Implemented:**
  - Made `idempotencyKey` (or `X-Idempotency-Key` header in `api/orders/create.js`) mandatory (`400 MISSING_IDEMPOTENCY_KEY`, `400 INVALID_IDEMPOTENCY_KEY`) in `lib/server/validators.js`.
  - Stored SHA-256 `requestHash` on `orderIdempotencies/{uid}_{key}` inside the transaction; mismatches now fail with `409 IDEMPOTENCY_KEY_CONFLICT`.
  - Upgraded `MockFirestore` in `tests/helpers/mock-firebase.js` with document version counters, strict reads-before-writes enforcement, deferred commit writes, conflict detection, and automatic retry up to 5 attempts.
- **Files Changed:** `lib/server/validators.js`, `api/orders/create.js`, `lib/server/order-service.js`, `tests/helpers/mock-firebase.js`.
- **Tests Added:** `SEC-08` test suite (missing key, malformed key, `Promise.all` concurrent identical keys, mismatched payload conflict) in `tests/security-audit-cases.test.js`.
- **Test Result:** **Passed.**
- **Remaining Limitation:** Validated under `MockFirestore` optimistic locking; live Cloud Firestore contention tested on staging.

### `SEC-09` — Admin `enquiries`/`reviews` Direct Writes & Unknown Live Firestore Rules (Medium — Deployment Dependency)
- **Issue:** Live production `house-of-ansh` rules/indexes are `UNKNOWN` (Firebase CLI unauthenticated locally). `admin.html` continues to use direct Firestore SDK writes for `enquiries` and `reviews` moderation gated by `isAdmin()` in `firestore.rules`.
- **Status:** Open operational prerequisite before customer traffic (inspect live rules, deploy `firestore.rules` & `firestore.indexes.json`, provision `{ admin: true }` custom claim).

### `SEC-10` — Provisioning CLI Flag Validation Order (Low)
- **Original Issue:** `scripts/provision-admin.mjs` initialized Firebase Admin SDK before checking `--confirm-email === INTENDED_ADMIN_EMAIL`.
- **Fix Implemented:** Moved `--confirm-email` verification ahead of `getAdminServices()`.
- **Files Changed:** `scripts/provision-admin.mjs`.
- **Tests Added:** `SEC-10` CLI test in `tests/security-audit-cases.test.js`.
- **Test Result:** **Passed.**

### `SEC-11` — Legacy Listener Cleanup & Non-Truncated Analytics/Export (Low)
- **Original Issue:** `my-account.html` retained an unused `.pin-row`/`.pin-digit` JS listener, and `admin.html` requested `?limit=100` for Analytics & Excel Export (capped at 100 in `listAdminOrders`).
- **Fix Implemented:**
  - Removed `.pin-row`/`.pin-digit` listener from `my-account.html`.
  - Updated `listAdminOrders` (`lib/server/order-service.js`) to support `limit=all` / `export=1` (preserving filters & descending `createdAt` ordering; pagination default remains `20` on Orders view) and updated `admin.html` `loadAnalytics()` and `runExport()` accordingly.
- **Files Changed:** `my-account.html`, `lib/server/order-service.js`, `admin.html`.
- **Tests Added:** `.pin-row` JS listener absence check (`tests/auth-and-security.test.js`) and 108-order bulk export test (`SEC-10 & SEC-11` in `tests/security-audit-cases.test.js`).
- **Test Result:** **Passed.**

---

## Final Automated Test Totals

Command run after all remediations: `npm test` (`node --test tests/**/*.test.js`)  
Environment: Local Node v24.14.1 (`MockFirestore` optimistic tx simulator, `MockAdminAuth`, `MockFieldValue`) — **not** connected to live production Firebase or Vercel.

| Test Suite | Tests Run | Passed | Failed | Skipped |
| :--- | :---: | :---: | :---: | :---: |
| `tests/auth-and-security.test.js` | 4 | 4 | 0 | 0 |
| `tests/business-rules.test.js` | 6 | 6 | 0 | 0 |
| `tests/orders-and-fulfilment.test.js` | 5 | 5 | 0 | 0 |
| `tests/scripts-syntax.test.js` | 2 | 2 | 0 | 0 |
| `tests/security-audit-cases.test.js` | 7 | 7 | 0 | 0 |
| **Total** | **24** | **24** | **0** | **0** |

---

## Git Branch Status & Environment Blockers

- **Active Branch:** `payment-integration` (`main` and `backup/pre-payment-integration-2026-12-25` unchanged at `b1a9998`).
- **Deployment / Push Confirmation:** **Zero** commits, pushes, branch merges, Firebase rule deployments, custom claim modifications, or live database mutations have occurred.
- **Remaining Operational Blockers Before Production Go-Live:**
  1. Authenticate Firebase CLI (`firebase login`, `firebase use house-of-ansh`) and inspect/back up existing production Firestore rules & indexes (`UNKNOWN`).
  2. Configure Vercel environment variables (`FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON` or split keys, `ALLOWED_ORIGINS`, optional `FOUNDER_DELIVERY_PIN_CODES`).
  3. Run `node scripts/provision-admin.mjs --confirm-email=House.of.ansh01@gmail.com --execute` to assign `{ admin: true }` to `House.of.ansh01@gmail.com`.
  4. Deploy `firestore.rules` & `firestore.indexes.json` and run `scripts/inspect-legacy-data.mjs --execute` (order UID backfill) on backup-protected DB before customer traffic.
  5. Confirm Made-to-Order / Return policy timelines and supply approved Kolkata Founder Delivery PIN codes.
