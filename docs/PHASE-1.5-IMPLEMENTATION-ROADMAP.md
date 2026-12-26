# Phase 1.5 — Implementation Roadmap (Phase 2 Onward)

**Project:** House of Ansh (`houseofansh01/house-of-ansh`)  
**Branch:** `payment-integration`  
**Date:** December 25, 2026  
**Rule:** Execute steps strictly in sequence; each step must pass verification before advancing.

---

## Step 1 (Phase 2A) — Owner Inputs, Billing Check & Backend Scaffold
- **Files Involved:** [firebase.json](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase.json), [.firebaserc](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/.firebaserc), new `functions/package.json`, `functions/index.js`, `firestore.rules`, `firestore.indexes.json`
- **Required Changes:**
  - Verify Firebase Blaze plan (or switch plan to Option B Vercel if denied) & import existing deployed Firestore rules for diff safety.
  - Initialize Cloud Functions Gen 2 (`asia-south1`) inside `functions/` with `firebase-admin` & `firebase-functions`.
  - Add Firebase CLI deployment targets and set CORS allowlist for production domains.
- **Dependencies:** Completed `PHASE-1.5-OWNER-DECISIONS.md` checklist.
- **Risks:** Wrong Node runtime version or missing IAM `Token Creator` permission on Functions service account.
- **Acceptance Criteria:** `firebase functions:list` succeeds; a read-only `healthCheck` function responds on staging/emulator; zero production secrets in Git.
- **Testing:** Firebase Local Emulator Suite startup test (`firebase emulators:start --only functions,firestore,auth`).

## Step 2 (Phase 2A) — Admin Custom Claims & Dashboard Authorization Hardening
- **Files Involved:** [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html), one-time local admin bootstrap script (outside Git or admin CLI)
- **Required Changes:**
  - Assign `{ admin: true }` Firebase Auth Custom Claim to owner-approved admin UID(s).
  - Update `admin.html` `onAuthStateChanged` (`#L976-L987`) to require `idTokenResult.claims.admin === true` before mounting UI or starting Firestore listeners; display access-denied / sign-out state for non-admin sessions.
- **Dependencies:** Step 1; owner-provided admin email list.
- **Risks:** Locking out an admin whose token has not refreshed (`getIdTokenResult(true)` + `revokeRefreshTokens` mitigates this).
- **Acceptance Criteria:** Signing into `/admin` with a normal customer account shows "Unauthorized" and attaches zero Firestore listeners; verified admin account loads all tabs cleanly.
- **Testing:** Test with both a non-admin customer account and a claimed admin account on local preview + Emulator.

## Step 3 (Phase 2B) — Server-Mediated Auth Migration (`firebaseSecret` Remediation)
- **Files Involved:** `functions/` (`verifyPinLogin`, `migrateEmailPasswordLogin`, `setCustomerPin`, `requestPinReset`, `verifyPinReset`), [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html), [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html), [signup.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/signup.html), [setpin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/setpin.html)
- **Required Changes:**
  - Deploy `verifyPinLogin` (issues `createCustomToken(uid)` with rate limiting), `migrateEmailPasswordLogin` (bridges legacy `passwordHash` users via `admin.auth().updateUser`), `setCustomerPin`, and secure PIN reset functions.
  - Update `login.html` (`doSignUp`, `doSignInPin`, `doSignInEmail`, reset handlers) and `my-account.html` (`changePin`, `changePassword`) to remove all reads/writes of `firebaseSecret`, `passwordHash`, `sessionStorage['hoa_pinReset']`, `pinResets`, and CallMeBot fetch.
  - Redirect `/signup` -> `/login?mode=signup`; preserve/merge any random-ID `customers` docs onto `customers/{uid}`.
- **Dependencies:** Step 1.
- **Risks:** Mistimed deploy before updated frontend could temporarily break PIN login; must deploy Cloud Functions BEFORE frontend switch.
- **Acceptance Criteria:** Fresh signup creates native Firebase Auth credentials with zero secrets in Firestore; legacy unified user signs in cleanly via both Phone+PIN and Email+Password keeping identical `uid`.
- **Testing:** Emulator + staged test matrix covering all 4 user segments (fresh, unified PIN, unified Email+Password, legacy `signup.html`).

## Step 4 (Phase 2C) — Backfill Order `customerUid`, Unify Returns, Deploy `firestore.rules` & Scrub Secrets
- **Files Involved:** `firestore.rules`, `firestore.indexes.json`, `functions/` (`trackOrder` sanitized public tracker), [index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html), [my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html), [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html), controlled Admin SDK migration/scrub scripts
- **Required Changes:**
  - Export pre-migration Firestore backup; backfill `customerUid` onto historical `orders` matching verified customer emails; merge `returns` docs into `returnRequests` (`uid` keyed).
  - Deploy `trackOrder` function and update `index.html` `doTrack()` to call it instead of reading `orders` unauthenticated.
  - Update `my-orders.html` to query by `customerUid` and write `uid` onto `returnRequests`; update `my-account.html` to use `returnRequests`.
  - Deploy strict `firestore.rules` & `firestore.indexes.json`.
  - Execute one-time Admin SDK scrub: rotate exposed Firebase Auth internal passwords on unmigrated `firebaseSecret` accounts + `revokeRefreshTokens`, move legacy auth hashes into server-only `customerAuth/{uid}`, delete `firebaseSecret` / `pinHash` / `passwordHash` from `customers`, and purge expired/completed `pinResets`.
- **Dependencies:** Steps 2 & 3 deployed live.
- **Risks:** Missing composite index breaks `my-orders.html` queries (`customerUid + createdAt desc`). Verify index status `READY` in Firebase Console before switching client queries.
- **Acceptance Criteria:** `0` docs in `customers` contain `firebaseSecret`; Rules unit tests confirm customers can read only their own `orders`/`customers`/`wishlists`/`returnRequests`; unauthenticated `customers`/`orders`/`pinResets` reads fail.
- **Testing:** Automated Firestore Rules Unit Tests (`@firebase/rules-unit-testing`) covering public, customer, attacker-customer, and admin roles.

## Step 5 (Phase 2D) — Canonical `productId` Fix & Business Rules Alignment
- **Files Involved:** [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html), [forhim.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forhim.html), [virasat.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/virasat.html), [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html), [wishlist.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/wishlist.html), [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html), [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs), policy pages & `admin.html` defaults
- **Required Changes:**
  - Include Firestore document `id` (`productId`) in every `addToCart`, `buyNow`, `pdpAddToCart`, `pdpBuyNow`, `addFromWishlist`, and fix static `generate-products.mjs` `?id=` param.
  - Add client-side self-healing migration resolving legacy `hoaCart` items missing `productId`.
  - Apply owner-approved business rules to Firestore `settings`, `admin.html` defaults, `checkout.html` Kolkata PIN validation, cart shipping banners, PDP timelines, and policy pages.
- **Dependencies:** Step 1 + Owner approval on `PHASE-1.5-BUSINESS-RULES.md`.
- **Risks:** Existing shoppers having stale `hoaCart` items in `localStorage` without `productId`.
- **Acceptance Criteria:** Every path to `/checkout` (collection card Add/Buy, dynamic PDP, static `products/*.html`, Wishlist) supplies valid Firestore `productId`(s) & integer quantities.
- **Testing:** Manual & Playwright browser walkthrough across all entry points.

## Step 6 (Phase 3A) — Server-Authoritative Razorpay Order Creation & Checkout UI
- **Files Involved:** `functions/` (`createRazorpayOrder`, `previewCoupon`), [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html)
- **Required Changes:**
  - Configure Razorpay **Test Mode** secrets (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) via Firebase Secret Manager.
  - Implement `createRazorpayOrder`: validates auth, looks up `products/{id}`, computes subtotal, validates coupon, calculates discount/shipping/Founder Delivery from approved Kolkata PINs, creates Razorpay order (`INR`, amount in paise), writes `orders/{orderId}` (`status: 'awaiting_payment'`, `paymentStatus: 'unpaid'`).
  - Update `checkout.html`: add Razorpay Checkout JS SDK (`checkout.js`), call `createRazorpayOrder` when paying, open Razorpay modal, handle `payment.failed` & user dismissal cleanly without clearing cart prematurely.
- **Dependencies:** Steps 4 & 5 + Razorpay Test Mode keys.
- **Risks:** Floating-point paise rounding mismatch between UI preview and server (`Math.round` + integer INR checks mitigate this).
- **Acceptance Criteria:** Tampering with `?price=`, `localStorage.hoaCart`, or delivery charge in DevTools has **zero effect** on the Razorpay Checkout amount; `createRazorpayOrder` rejects invalid coupons, OOS items, and non-Kolkata Founder Delivery.
- **Testing:** Automated unit tests for server pricing calculator + negative tamper tests + Razorpay Test Mode Checkout popup verification.

## Step 7 (Phase 3B) — Payment Verification, Webhooks, Idempotency & Notifications
- **Files Involved:** `functions/` (`verifyRazorpayPayment`, `razorpayWebhook`, transactional mailer), [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html)
- **Required Changes:**
  - Implement `verifyRazorpayPayment` (timing-safe HMAC-SHA256 verification + Razorpay API check + Firestore transaction marking `paymentStatus: 'paid'`, `status: 'confirmed'`, coupon `uses` increment, customer stats, once-only email trigger).
  - Implement `razorpayWebhook` HTTP endpoint verifying `X-Razorpay-Signature` against raw body (`req.rawBody`), deduplicating via `webhookEvents/{eventId}`, handling `payment.captured`, `order.paid`, `payment.failed`, `refund.processed`.
  - Migrate order confirmation emails to server-side dispatch (preventing client EmailJS forging/duplication); update `checkout.html` success screen to show confirmed paid receipt instead of "WhatsApp payment link within 1 hour".
- **Dependencies:** Step 6 + Razorpay Webhook URL & Secret configured in Razorpay Dashboard (Test Mode).
- **Risks:** Webhook URL body parsing modifying raw payload bytes; duplicate processing if both `verifyRazorpayPayment` and webhook arrive simultaneously (solved by Firestore transaction + idempotency flag).
- **Acceptance Criteria:** Valid Test Mode UPI/card payments transition order to `paid` once; replaying webhook payload 3x results in zero duplicate emails or duplicate coupon increments; failed/abandoned modal close leaves order unpaid without coupon burn.
- **Testing:** Razorpay Test Mode E2E (success, failure, modal cancel, simulated webhook replay, invalid webhook signature rejection HTTP 400/401).

## Step 8 (Phase 4) — Admin Reconciliation, Cleanup & Live Cutover
- **Files Involved:** [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html), [my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html)
- **Required Changes:**
  - Display Razorpay metadata (`razorpayOrderId`, `razorpayPaymentId`, `verifiedVia`, `refundStatus`) and filter unpaid/abandoned `awaiting_payment` orders out of revenue totals in `admin.html` & `my-orders.html`.
  - Restrict `markPaid` button in `admin.html` strictly to offline manual orders (`source === 'offline'`) with explicit `manual_admin` audit metadata (never overriding online Razorpay verification).
  - Perform final staging E2E regression suite, swap Razorpay Test keys -> Live keys + Live Webhook secret, and verify first controlled real ₹1/₹10 live production transaction & refund.
- **Dependencies:** Step 7 passing 100% in Test Mode.
- **Acceptance Criteria:** Clean reconciliation between Razorpay Dashboard and Firestore `orders`; zero regressions across storefront, admin, and customer accounts.
