# HOUSE OF ANSH — PHASE 2 IMPLEMENTATION REPORT

**Repository:** `houseofansh01/house-of-ansh`  
**Branch:** `payment-integration` (base `main` & backup `backup/pre-payment-integration-2026-12-25` unchanged)  
**Target Architecture:** Vercel Serverless Functions (`api/`) + Firebase Admin SDK (`lib/server/`) + Firebase Auth (`admin: true` custom claims) + Cloud Firestore (`house-of-ansh`, Spark plan)  
**Razorpay / Courier APIs:** Not integrated in Phase 2 (prepared for Phase 3; zero courier/delivery partner APIs added)

---

## 1. Executive Summary

Phase 2 transitions House of Ansh from client-trusted Firestore writes and PIN/password secret storage to a server-authoritative backend using Vercel Serverless Functions and Firebase Admin SDK while preserving historical customer accounts, orders, coupons, and return requests intact.

All locally testable implementation stages (Phase 2A–2D) are implemented and verified with automated mocked/local tests (`npm test`: 17/17 passing). Production deployment, Firebase CLI authentication, live Firestore rules/index deployment, and admin custom claim provisioning remain **PENDING owner action / credentials**.

---

## 2. Implemented Changes by Component

### A. Backend & Business Rules (`lib/server/`, `api/`)
- **Firebase Admin SDK (`lib/server/firebase-admin.js`)**: Lazy singleton initialization from `FIREBASE_SERVICE_ACCOUNT_JSON` or split `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` env vars, with dependency-override injection for isolated testing.
- **Auth & Admin Middleware (`lib/server/auth-middleware.js`)**:
  - `verifyFirebaseToken`: Verifies `Authorization: Bearer <idToken>` with `adminAuth.verifyIdToken(token, true)`.
  - `verifyAdminAccess`: Enforces `decoded.admin === true` custom claim; never trusts email string alone or client headers.
  - `withAuth` / `withAdmin`: Reusable wrappers applying CORS allowlists, `Cache-Control: no-store`, method enforcement, and normalized JSON error responses (`handleApiError`).
- **Centralized Business Rules (`lib/server/business-rules.js`)**:
  - Currency: `INR`
  - Free shipping threshold: `₹2,999` (`STANDARD_SHIPPING_FEE = 299` below threshold)
  - Founder Delivery: `₹1,499` total (replaces `₹299`), gated strictly by `FOUNDER_DELIVERY_PIN_CODES` env var (empty/unavailable until owner supplies approved Kolkata PINs)
  - COD disabled (`COD_ENABLED = false`)
  - Coupons disabled (`COUPONS_ENABLED = false`)
  - Made-to-Order: 100% advance payment (`advancePaymentRequired: true`)
  - Canonical 10 fulfilment statuses (`New Order` through `Returned`) and 4 payment statuses (`Pending`, `Paid`, `Failed`, `Refunded`).
- **Request Validation & Order Service (`lib/server/validators.js`, `lib/server/order-service.js`)**:
  - `createServerOrder`: Looks up every cart/Buy-Now `productId` in Firestore `products`, rejects missing or `out-of-stock` products, ignores spoofed prices/totals/discounts/payment statuses, enforces transactional idempotency via `orderIdempotencies/{uid}_{key}`, captures order-time item snapshots, and associates `customerUid`.
  - `listCustomerOrders`: Queries own `customerUid == uid` orders plus read-only unlinked email fallback for historical orders; strips internal fields (`adminNotes`, `cost`, admin UIDs).
  - `listAdminOrders`, `getAdminOrderDetail`, `updateAdminOrder`, `createAdminOfflineOrder`: Paginated/filterable admin listing, 10-status manual workflow with immutable `statusHistory`, manual courier/tracking/dispatch/ETA/notes, strict block on marking online orders `Paid` (`400 PAYMENT_VERIFICATION_REQUIRED`), and `adminAuditLogs` entries.
- **API Endpoints**:
  - `GET /api/health` (`api/health.js`)
  - `POST /api/orders/create` (`api/orders/create.js`)
  - `GET /api/orders/my` (`api/orders/my.js`)
  - `GET`, `PUT /api/customers/profile` (`api/customers/profile.js`)
  - `GET`, `POST /api/returns` (`api/returns/index.js`)
  - `GET`, `POST /api/admin/orders` (`api/admin/orders/index.js`)
  - `GET`, `PATCH /api/admin/orders/[id]` (`api/admin/orders/[id].js`)
  - `GET`, `PATCH /api/admin/returns` (`api/admin/returns/index.js`)
  - `GET`, `POST /api/admin/products` (`api/admin/products/index.js`)
  - `PATCH`, `DELETE /api/admin/products/[id]` (`api/admin/products/[id].js`)
  - `GET`, `POST /api/admin/customers` (`api/admin/customers/index.js`)
  - `GET`, `PUT /api/admin/settings` (`api/admin/settings/index.js`)

### B. Customer Authentication & Storefront Security
- **`login.html`**: Removed active Phone+PIN UI and logic, removed `firebaseSecret`/`pinHash`/`passwordHash` reads/writes, removed `pinResets` creation, removed `sessionStorage` `hoa_pinReset` secret cache, and removed CallMeBot calls. Implemented Email + Password Firebase Auth login/signup, native `sendPasswordResetEmail`, and legacy recovery banner.
- **`signup.html` & `setpin.html`**: Retired insecure `addDoc` signup and PIN-hash reset flows; redirected users cleanly to `/login`.
- **`my-account.html`**: Removed PIN change UI and `firebaseSecret` re-authentication; uses native Firebase `reauthenticateWithCredential` + `updatePassword`, `PUT /api/customers/profile`, and `/api/returns`.
- **Canonical `productId` Propagation (`forher.html`, `forhim.html`, `virasat.html`, `product.html`, `wishlist.html`, `scripts/generate-products.mjs`, `checkout.html`)**: Preserved Firestore document IDs across catalog cards, PDPs, `localStorage.hoaCart`, wishlist transfers, and Buy Now links (`?id=...` plus backward-compatible handling in `checkout.html`). Note: pre-generated static pages under `products/*.html` should be regenerated before or after deployment once Firebase product reads are run, though `checkout.html` includes safe fallback resolution.
- **`index.html` Tracking**: Replaced unauthenticated Firestore `orders` lookup with authenticated `/api/orders/my` lookup or sign-in redirect to `/login?next=%2Fmy-orders`.
- **`checkout.html` & `my-orders.html`**: Removed active coupon UI and client-side discount math; removed `/kolkata/i` free-text city matching; submits `{ items, ..., idempotencyKey }` to `POST /api/orders/create`; `my-orders.html` reads `GET /api/orders/my` and submits returns via `POST /api/returns`.

### C. Admin Portal (`admin.html`)
- **Custom Claim Gate**: `onAuthStateChanged` checks `user.getIdTokenResult(true)` -> `claims.admin === true`; blocks non-admin signed-in users cleanly with an Access Denied message and account switcher, detaching all listeners.
- **Complete Admin Orders Section (`#page-orders`, `#modal-edit-order`)**:
  - 10 status summary cards (`Total`, `New Order`, `Confirmed`, `Processing`, `Ready to Ship`, `Shipped / Out for Delivery`, `Delivered`, `Cancelled`, `Return Requested`, `Returns Total`).
  - Search by ID/customer/email/phone/tracking, filter by fulfilment status, payment status, and date range, plus server-backed pagination (`20` per page).
  - Full Order Detail modal (`#modal-edit-order`) showing customer info & UID, shipping/billing addresses, itemized product snapshot table (`productId`, variant, size, qty, unit price, line subtotal), financial breakdown (historical discounts preserved cleanly), manual fulfilment controls, status history timeline, linked returns across both `returnRequests` and `returns`, and strictly offline-only manual payment confirmation box.
  - Removed unsafe `window.markPaid`, `Offers & Coupons` CRUD UI/JS, and `PIN Resets` UI/JS.

---

## 3. Data Preservation Guarantee
- **Zero destructive production mutations executed**: Historical `customers`, `orders` (including historical `couponCode`/`discount` fields), `coupons`, `returns`, and `returnRequests` collections remain untouched.
- Unified admin/customer return views read both `returnRequests` and historical `returns` safely.

---

## 4. Known Blockers Before Live Production Rollout
1. **Firebase CLI & Production Rules/Indexes Inspection**: CLI is not installed/authenticated locally; live production Firestore rules & indexes remain `UNKNOWN`.
2. **Vercel & Firebase Admin Secrets**: Service-account credentials (`FIREBASE_SERVICE_ACCOUNT_JSON` or split keys) must be configured in Vercel Project Settings.
3. **Admin Custom Claim Assignment**: `scripts/provision-admin.mjs --confirm-email=House.of.ansh01@gmail.com --execute` requires owner credentials and approval.
4. **Approved Founder Delivery PIN List**: `FOUNDER_DELIVERY_PIN_CODES` remains intentionally empty until supplied by the owner.
5. **Conflicting Made-to-Order / Custom Timeline Policy Text**: Requires owner decision before updating customer-facing policy pages.
