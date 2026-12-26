# HOUSE OF ANSH — PHASE 2 TESTING REPORT

**Important Scope Disclosure:** Live Firebase (`house-of-ansh`) credentials, Firebase CLI, Vercel deployment, and browser Playwright runs against production are **not** connected in this local sandbox. All server/API handler tests below executed against realistic local mocks (`MockFirestore`, `MockAdminAuth`, `MockFieldValue`) with `node --test`. Production integration tests remain **BLOCKED / PENDING** owner credentials.

---

## 1. Test Command & Summary

```bash
npm install --no-audit --no-fund   # BypassSandbox (verified 178 packages installed, exit code 0)
npm test                           # node --test tests/**/*.test.js
```

**Latest Observed Result:**
- **Tests:** `17`
- **Passed:** `17`
- **Failed:** `0`
- **Cancelled:** `0`
- **Skipped:** `0`
- **Duration:** `4853.6759 ms` (exit code `0`)

---

## 2. Executed Test Coverage Matrix (Mocked / Local)

| Test Suite File | Test Case | Environment | Status |
| :--- | :--- | :--- | :--- |
| `tests/auth-and-security.test.js` | Rejects missing (`401 MISSING_AUTH_TOKEN`), invalid (`401 INVALID_AUTH_TOKEN`), and expired Firebase ID tokens | `MockAdminAuth` | Passed |
| `tests/auth-and-security.test.js` | Blocks non-admin users AND email-only spoof (`House.of.ansh01@gmail.com` missing `admin: true` claim) across 7 `/api/admin/*` endpoints (`403 FORBIDDEN_ADMIN_ONLY`); allows `{ admin: true }` token (`200`) | `MockAdminAuth` + `MockFirestore` | Passed |
| `tests/auth-and-security.test.js` | Blocks customer self-promotion / credential field injection (`admin`, `firebaseSecret`, `pinHash`, `passwordHash`, `orderCount`, `totalSpent` -> `403 FORBIDDEN_FIELD`); verifies legacy `signup.html` email merge strips secrets | `MockAdminAuth` + `MockFirestore` | Passed |
| `tests/auth-and-security.test.js` | Static security regression scan across 8 HTML pages & `firestore.rules`: verifies removal of `firebaseSecret`, `pinResets`, `callmebot`, `hoa_pinReset`, `applyCoupon(`, `/kolkata/i`, `window.markPaid`, `window.saveCoupon`, and private keys | Filesystem AST / Regex | Passed |
| `tests/business-rules.test.js` | Merchandise `< ₹2,999` (`₹2,998`) charges `₹299` shipping (`₹3,297` total) | Unit test | Passed |
| `tests/business-rules.test.js` | Merchandise `== ₹2,999` gets `₹0` shipping | Unit test | Passed |
| `tests/business-rules.test.js` | Merchandise `> ₹2,999` (`₹9,000`) gets `₹0` shipping, MTO flags `hasMadeToOrder: true` + `advancePaymentRequired: true` | Unit test | Passed |
| `tests/business-rules.test.js` | Founder Delivery denied when `FOUNDER_DELIVERY_PIN_CODES` is unconfigured (`400 FOUNDER_PINS_UNCONFIGURED`) | Unit test | Passed |
| `tests/business-rules.test.js` | Founder Delivery denied for unapproved PIN (`400 FOUNDER_PIN_NOT_ELIGIBLE`); approved PIN charges `₹1,499` flat without stacking `₹299` | Unit test | Passed |
| `tests/business-rules.test.js` | `COD_ENABLED === false`, `COUPONS_ENABLED === false`, `GET /api/health` returns centralized rules cleanly | `invokeHandler` | Passed |
| `tests/orders-and-fulfilment.test.js` | Rejects `paymentMethod: 'COD'` (`400 COD_DISABLED`); ignores spoofed price/total/shipping/discount/`paymentStatus: 'Paid'`, computes Firestore prices & MTO advance payment, replays idempotent `idempotencyKey` without duplicating order (`200 deduplicated: true`) | `MockFirestore` + Transaction | Passed |
| `tests/orders-and-fulfilment.test.js` | Rejects unknown `productId` (`404 PRODUCT_NOT_FOUND`), `out-of-stock` product (`409 PRODUCT_OUT_OF_STOCK`), and negative quantity (`400 INVALID_QUANTITY`) | `MockFirestore` | Passed |
| `tests/orders-and-fulfilment.test.js` | Customer `GET /api/orders/my` reads own + legacy unlinked email orders, excludes cross-customer orders, strips `adminNotes`/`cost`, preserves historical `discount`/`couponCode` & `coupons` collection | `MockFirestore` | Passed |
| `tests/orders-and-fulfilment.test.js` | Manual fulfilment updates across all 10 canonical statuses record courier/tracking/dates/notes, immutable `statusHistory`, and `adminAuditLogs`; shipping/delivering never marks `Paid`; manual online `Paid` rejected (`400 PAYMENT_VERIFICATION_REQUIRED`); offline manual order supports explicit manual payment recording; unified `returns` + `returnRequests` read verified | `MockFirestore` | Passed |
| `tests/orders-and-fulfilment.test.js` | Rejects submitted `couponCode` (`400 COUPONS_DISABLED`), blocks cross-customer return creation (`403 FORBIDDEN`), verifies admin order search/filter/pagination | `MockFirestore` | Passed |
| `tests/scripts-syntax.test.js` | Imports and checks all JS/MJS modules in `api/`, `lib/`, `scripts/`, `tests/` | Node ESM Loader | Passed |
| `tests/scripts-syntax.test.js` | Parses all `<script>` blocks via `vm.Script` and `<script type="application/ld+json">` via `JSON.parse` across 13 storefront/account/admin HTML pages | Node `vm` + `JSON.parse` | Passed |

---

## 3. Untested / Blocked Production Verification Items

The following items **could not be executed locally** and must be verified during staging/owner rollout:
1. Live Firebase Auth end-to-end token issuance (`signInWithEmailAndPassword`, `sendPasswordResetEmail`, `getIdTokenResult(true)` after `admin: true` claim provisioning).
2. Live Cloud Firestore queries & composite index performance against real `house-of-ansh` data (`firestore.indexes.json` deployment validation).
3. Live `firestore.rules` enforcement via Firebase Emulator Suite or Firebase Rules Playground after deployment.
4. Full browser UI interaction smoke test on Vercel Preview Deployment (`admin.html`, `checkout.html`, `my-orders.html`, `my-account.html`, `login.html`, EmailJS notifications).
5. Static PDP HTML regeneration (`node scripts/generate-products.mjs`) against live `products` collection.
