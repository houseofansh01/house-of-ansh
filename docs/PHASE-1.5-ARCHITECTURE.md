# Phase 1.5 — Backend, Checkout & Razorpay Architecture

**Project:** House of Ansh (`houseofansh01/house-of-ansh`)  
**Branch:** `payment-integration` (`b1a9998`)  
**Date:** December 25, 2026  
**Status:** Architecture specification only — no backend code, dependencies, or payment keys added.

---

## 1. Existing Deployment & Configuration Inspection

| Artifact | Current Verified State |
| :--- | :--- |
| `.firebaserc` | Default project ID: `"house-of-ansh"`. |
| `firebase.json` | Declares `"functions": [{ "source": "functions", "codebase": "default", "ignore": ["node_modules", ".git", "*.local"] }]`. **No `"firestore"` or `"hosting"` blocks.** |
| `functions/` directory | **Missing** (`functions/package.json` and source do not exist). |
| `firestore.rules` / `firestore.indexes.json` | **Missing** from repository. Live config status: **UNKNOWN (OWNER CONFIRMATION REQUIRED)**. |
| `vercel.json` | Static Vercel hosting (`cleanUrls: true`, cache headers, redirects `/home` & `/home.html` -> `/`, `X-Robots-Tag` on `house-of-ansh.vercel.app`). No `/api` directory or serverless function config. |
| Root `package.json` / `.github/` | **Neither exists.** Only standalone Node build helper [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs) exists. |
| Firebase Billing Plan | **OWNER CONFIRMATION REQUIRED** (cannot be determined from repo; Spark vs. Blaze). |

---

## 2. Backend Architecture Comparison & Recommendation

### Primary Recommendation: Option A — Firebase Cloud Functions (2nd Gen, Node.js, Region `asia-south1`)
- **Why Primary:**
  1. **Native Ecosystem Alignment:** Auth and Firestore are already on Firebase (`house-of-ansh`), and `firebase.json` already scaffolds the `functions` target.
  2. **Closest Network Proximity for Indian Payments:** Deploying to `asia-south1` (Mumbai) minimizes round-trip latency to Indian customers and Razorpay APIs.
  3. **Zero Exported Private Keys:** Cloud Functions run with native GCP IAM credentials for `firebase-admin` (Auth custom tokens, `updateUser`, Firestore transactions), eliminating long-lived Firebase Service Account private keys in external hosts.
  4. **Built-in Secret Management:** `firebase-functions/params` `defineSecret()` integrates directly with Google Cloud Secret Manager (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, mail API keys).
  5. **IAM Permissions Required (for Setup/Deploy):** Owner/Deployer needs `Cloud Functions Admin`, `Secret Manager Admin`, `Cloud Build Editor`, `Firebase Rules Admin`, `Firebase Auth Admin`, plus the Functions runtime service account needs `Service Account Token Creator` (`roles/iam.serviceAccountTokenCreator`) to mint `createCustomToken(uid)`.
  6. **Firebase CLI Commands Required (Phase 2+):**
     - `firebase use house-of-ansh`
     - `firebase functions:secrets:set RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET`
     - `firebase deploy --only firestore:rules,firestore:indexes`
     - `firebase deploy --only functions`

### Alternative Architecture: Option B — Vercel Serverless Functions (`/api/*.js`)
Use **only** if Firebase Blaze billing is not approved:
- **Runtime:** Add `api/` route handlers (Node.js) + root `package.json` (`razorpay`, `firebase-admin`) deployed alongside static HTML via Vercel Git integration.
- **Required Additional Secret:** `FIREBASE_SERVICE_ACCOUNT_JSON` (full GCP service account key stored encrypted in Vercel Environment Variables).
- **Trade-offs vs. Option A:**
  - Same-origin `/api/*` avoids cross-origin CORS configuration.
  - Introduces cross-vendor private key management (Firebase Service Account JSON in Vercel), external GCP network hops from Vercel's serverless region to Firestore, Vercel timeout limits (10s on Hobby), and commercial-use constraints on Vercel Hobby vs Pro.
- **Critical Webhook Raw-Body Requirement:** Both Firebase (`req.rawBody`) and Vercel (`export const config = { api: { bodyParser: false } }`) MUST verify Razorpay's `X-Razorpay-Signature` against the **exact raw byte buffer** before JSON parsing.

### Deployment Risks
1. **Cutover Ordering Risk:** Deploying locked `firestore.rules` before updated `login.html` / `checkout.html` and Cloud Functions go live will break existing customer logins and checkout. Must use staged deployment order (Functions first -> Rules + Updated UI + Scrub).
2. **CORS Allowlist (Option A):** HTTP `onRequest` / `onCall` endpoints must allow only `https://www.houseofansh.in`, `https://houseofansh.in`, and approved preview domains (`house-of-ansh.vercel.app`) — while keeping `razorpayWebhook` open to Razorpay POSTs (authenticated via HMAC signature, not CORS).
3. **Blaze Budget Guardrails:** Attach Google Cloud Billing budget alerts before enabling Blaze Functions.

---

## 3. Authentication Architecture (Post-Remediation)

- **Email + Password:** Standard `createUserWithEmailAndPassword` / `signInWithEmailAndPassword` / `sendPasswordResetEmail` / `updatePassword` — no secrets stored in Firestore.
- **Phone + 6-Digit PIN:** Client calls `verifyPinLogin({ phone, pin })` Cloud Function -> Admin SDK enforces attempt rate-limiting, verifies hash in server-only `customerAuth/{uid}` -> returns `admin.auth().createCustomToken(uid)` -> client calls `signInWithCustomToken`.
- **Legacy Unified Account Bridge:** Client calls `migrateEmailPasswordLogin({ email, password })` only if `signInWithEmailAndPassword` fails on an unmigrated unified account -> verifies `customerAuth/{uid}.passwordHash`, sets real password in Firebase Auth (`updateUser`), deletes migration hash.
- **Admin Dashboard:** Auth check inspects `idTokenResult.claims.admin === true` before mounting UI or listeners.

---

## 4. Checkout & Canonical `productId` Architecture

### Current Defects Found in Checkout (`checkout.html` & Storefront)
1. **Trusted Client Pricing (`checkout.html` lines 376–378):** `productPrice` comes from `localStorage.hoaCart` or URL `?price=`.
2. **Missing Canonical `productId` Across Interactive Pages:**
   - [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L603-L605), [forhim.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forhim.html#L590-L592), [virasat.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/virasat.html#L544-L546): `addToCart()` and `buyNow()` omit `card.dataset.id` completely (even though `goToProduct()` has `card.dataset.id`!).
   - [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L645-L653): `pdpAddToCart()` and `pdpBuyNow()` omit `pId` completely, even though `var pId` is loaded on line 560 and queried via Firestore on line 790! Also, if someone visits `/product?name=...` without `id`, `loadProduct` finds the Firestore doc (`snap.docs[0]`) on line 797 — it should immediately save `snap.docs[0].id` into `window.pId`!
   - [wishlist.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/wishlist.html#L259): `addFromWishlist()` omits `id` (whereas `buyFromWishlist()` on line 260 includes `&id=`).
   - [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L370-L384): Reads single `productId = params.get('id') || ''` and ignores `id` properties on `cartItems` entirely!
   - [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs#L299): Builds `checkoutUrl` as `/checkout?product=${p.id}&name=${name}&...`, causing `checkout.html` to read `p.id` as `productName` and `""` as `productId`!

### Canonical `productId` Migration Plan (Phase 2D)
1. **Standardize `hoaCart` Schema:** `{ productId, name, price, category, availability, img, qty }` (where `price` is display-only UI preview; backend ignores it).
2. **Legacy Cart Item Self-Healing (`forher`/`forhim`/`virasat`/`product`/`wishlist`/`checkout`):**
   - When reading `localStorage.hoaCart` on load, any legacy cached cart entry without `productId` can be resolved one-time by matching product `name` against Firestore `products` (or prompting removal if discontinued) before checkout calls the server.
3. **Standardize `Buy Now` Query Params:** `/checkout?id=<productId>&qty=1` (keep `product`/`price` params ignored for pricing calculation; display-only until server quote returns). Fix `scripts/generate-products.mjs` line 299 to pass `id=${encodeURIComponent(p.id)}` cleanly!
4. **Update `product.html` Resolver:** Store `window.pId = snap.docs[0].id` whenever `product.html` resolves a product by `name` instead of `id`.

### Server-Authoritative Checkout & Order Creation Design
When the customer clicks **Proceed to Pay** on `checkout.html`:
1. Client sends authenticated request (Firebase ID Token in `Authorization: Bearer <idToken>` or `onCall`) to `createRazorpayOrder` with **only non-trusted selection & delivery inputs**:
   ```json
   {
     "items": [{ "productId": "abc123", "qty": 1 }],
     "couponCode": "ANSH20",
     "founderDelivery": false,
     "giftMode": false,
     "shippingAddress": { "name": "...", "phone": "...", "email": "...", "addr1": "...", "city": "...", "state": "...", "pin": "700001" },
     "notes": "..."
   }
   ```
2. Server (`createRazorpayOrder`) validates & computes **all money fields authoritatively**:
   - Verify Firebase ID Token -> `uid`, `email`.
   - Validate quantities are positive integers (`1 <= qty <= 20`, no decimals/negatives).
   - Fetch every `products/{productId}` doc from Firestore: verify existence, `availability !== 'out-of-stock'`, read canonical numeric `price` and `availability` (`made-to-order` flags order dispatch expectations).
   - Compute `subtotal = sum(product.price * qty)`.
   - Validate `couponCode` (if supplied) against `coupons`: `status === 'active'`, not expired (`expiry`), `subtotal >= minOrder`, usage under optional `maxUses` (plus optional per-user limit), compute `discount` in INR (rounded cleanly, capped at `subtotal`).
   - Fetch canonical `settings` from Firestore (fallback to approved owner defaults — once confirmed).
   - Compute `discountedSubtotal = Math.max(0, subtotal - discount)`.
   - Compute `deliveryCharge = discountedSubtotal >= freeDeliveryAbove ? 0 : standardDeliveryCharge`.
   - Validate `founderDelivery`: allowed **only** if `shippingAddress.pin` is in the approved Kolkata PIN code list; if allowed and requested, `founderDeliveryCharge = 1499`, else `0` (reject mismatching requests explicitly).
   - Compute `totalAmountINR = discountedSubtotal + deliveryCharge + founderDeliveryCharge`, and `amountPaise = Math.round(totalAmountINR * 100)` (must be `>= 100`, i.e., `>= ₹1`).
3. Server creates Razorpay Order via Razorpay Orders API (`razorpay.orders.create({ amount: amountPaise, currency: 'INR', receipt: orderId, notes: { orderId, customerUid } })`).
4. Server writes pre-payment Firestore order doc `orders/{orderId}` (`customerUid: uid`, line `items` snapshot with trusted unit prices, `amount`, `discount`, `deliveryCharge`, `founderDelivery`, `founderDeliveryCharge`, `totalAmount`, `couponCode`, `status: 'awaiting_payment'`, `paymentStatus: 'unpaid'`, `paymentGateway: 'razorpay'`, `razorpayOrderId`, `createdAt`) — **never trusted to client**.
5. Server returns `{ orderId, razorpayOrderId, amountPaise, currency: 'INR', keyId }` (**public Key ID only, NEVER Key Secret**) + authoritative price summary for UI display.

---

## 5. End-to-End Razorpay Integration Design

1. **Razorpay Checkout Initialization (Browser):**
   - `checkout.html` opens Razorpay Standard Checkout (`https://checkout.razorpay.com/v1/checkout.js`) with `{ key: keyId, amount: amountPaise, currency: 'INR', name: 'House of Ansh', order_id: razorpayOrderId, prefill: { name, email, contact } }`.
   - **Important:** Do **not** clear `hoaCart` or show order-confirmed success merely when Checkout opens or even inside JS `handler` before server verification!
2. **Synchronous Payment Signature Verification (`verifyRazorpayPayment` Cloud Function):**
   - Browser `handler(response)` sends `{ orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature }` + Firebase ID Token to `verifyRazorpayPayment`.
   - Server loads `orders/{orderId}`, confirms `order.customerUid === uid` and `order.razorpayOrderId === razorpay_order_id`.
   - Server computes `expectedSig = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET).update(razorpay_order_id + '|' + razorpay_payment_id).digest('hex')` using `crypto.timingSafeEqual`.
   - Optional secondary defense: fetch payment from Razorpay API (`razorpay.payments.fetch(razorpay_payment_id)`) to verify `status === 'captured'` (or `'authorized'` if auto-capture) and `amount === order.totalAmount * 100` & `currency === 'INR'`.
   - Inside a **Firestore Transaction**, mark `orders/{orderId}` as paid ONLY if not already marked by webhook (`paymentStatus === 'paid'`), store `razorpayPaymentId`, `paidAt`, `verifiedVia: 'client_hmac'`, transition `status: 'confirmed'`, increment `coupons/{id}.uses`, update `customers/{uid}.orderCount` & `totalSpent`, and trigger server-side order confirmation email (once, via `confirmationEmailSent` flag inside the transaction!).
3. **Asynchronous Webhook Verification (`razorpayWebhook` HTTP Endpoint):**
   - Razorpay sends POST events (`payment.captured`, `order.paid`, `payment.failed`, `refund.processed`) with header `X-Razorpay-Signature` and `X-Razorpay-Event-Id`.
   - Server verifies HMAC-SHA256 of **exact `req.rawBody`** against `RAZORPAY_WEBHOOK_SECRET` using `crypto.timingSafeEqual`. Reject invalid signatures with HTTP `400`/`401`.
   - **Duplicate Webhook Handling (Idempotency):**
     - Record `x-razorpay-event-id` (or composite `${event}:${paymentId}`) inside `webhookEvents/{eventId}` within a Firestore transaction (`if (eventDoc.exists) return 200;`).
     - If `orders/{orderId}` was already paid via `verifyRazorpayPayment`, webhook updates reconciliation metadata (`webhookVerified: true`) without re-incrementing coupon uses, `orderCount`, or resending customer emails!
     - If browser closed after UPI/netbanking redirect before `verifyRazorpayPayment` ran, the webhook (`payment.captured` / `order.paid`) completes the order transition (`paymentStatus: 'paid'`, `status: 'confirmed'`, email + coupon count) reliably!
4. **Failed & Abandoned Payments:**
   - Razorpay `payment.failed` event / Checkout `payment.failed` handler marks `paymentStatus: 'failed'`, logs failure reason/code (`lastPaymentError`), keeps `status: 'awaiting_payment'` (or `'payment_failed'`), **never increments coupon uses**, and allows retry via fresh Razorpay Order creation if needed.
   - Unpaid `awaiting_payment` orders older than e.g. 24h can remain hidden/marked `'abandoned'` in `my-orders.html` & filtered clearly in `admin.html` so unpaid checkout clicks do not inflate revenue stats!
5. **Refund Handling & Order-Payment Reconciliation:**
   - Razorpay `refund.processed` / `refund.created` webhook (plus optional future Admin Refund Cloud Function) records `refundStatus` (`'partial' | 'full'`), `refundAmount`, `razorpayRefundId`, `refundedAt` on `orders/{orderId}` without relying on manual edits.
   - Note MTO 25% cancellation rule (`>2 days after order/payment`): server refund calculation / admin partial refund flow will enforce refund policies cleanly when implemented.
   - Reconciliation fields on `orders`: `paymentGateway`, `razorpayOrderId`, `razorpayPaymentId`, `verifiedVia` (`'client_hmac' | 'webhook' | 'both'`), `paidAmountPaise`, `paidAt`, `webhookVerified`, `refundStatus`.
6. **Public Order Tracking (`trackOrder` Cloud Function):**
   - Replaces unauthenticated direct `orders` Firestore reads in `index.html`. Accepts order ID or AWB tracking number and returns **only sanitized fulfillment metadata** (`orderDisplayId`, `status`, `courier`, `tracking`, `item`) — zero PII (`email`, `phone`, `address`, `totalAmount`).

---

## 6. Environment Variables & Secrets Inventory (Names Only — Never Commit Values)

| Secret / Config Name | Where Stored | Scope |
| :--- | :--- | :--- |
| `RAZORPAY_KEY_ID` | Cloud Functions Secret / Env (`rzp_test_...` then `rzp_live_...`) | Server + returned dynamically to Checkout |
| `RAZORPAY_KEY_SECRET` | Firebase Secret Manager (`defineSecret`) / Vercel Env | **Server-only** (order creation & payment HMAC) |
| `RAZORPAY_WEBHOOK_SECRET` | Firebase Secret Manager (`defineSecret`) / Vercel Env | **Server-only** (webhook HMAC) |
| `SMTP_PASS` / `MAIL_API_KEY` *(if moving emails server-side)* | Firebase Secret Manager / Vercel Env | **Server-only** |
| `FIREBASE_SERVICE_ACCOUNT_JSON` *(Option B Vercel ONLY)* | Vercel Encrypted Env Var | **Server-only** (Not needed for Option A!) |

---

## 7. Firestore Collection Responsibility Matrix (Target State)

| Collection | Public Client | Customer Client | Admin Client | Cloud Functions (Admin SDK) |
| :--- | :---: | :---: | :---: | :---: |
| `products` | Read | Read | Read / Write (`admin`) | Read (price/stock authority) |
| `settings` | Read | Read | Read / Write (`admin`) | Read (shipping/PIN config) |
| `customers/{uid}` | **None** | Read / Update own profile fields | Read / Write (`admin`) | Read / Write (backfill, stats, scrub) |
| `customerAuth/{uid}` | **None** | **None** | **None** | **Read / Write only** (PIN & migration hashes) |
| `orders/{orderId}` | **None** | Read own (`customerUid == uid`) | Read / Fulfillment Update / Offline Create | **Create Online Orders & Payment/Refund State** |
| `coupons` | **None** | **None** (validated via Function) | Read / CRUD (`admin`) | Read / Transaction `uses` increment |
| `pinResets` | **None** | **None** | Read (`admin`, no secret leakage) | **Create / Verify / Scrub** |
| `webhookEvents` | **None** | **None** | Read (`admin`, audit) | **Write once / Idempotency lock** |
| `wishlists/{uid}` | **None** | Read / Write own | **None** (or Admin) | Read / Merge if needed |
| `returnRequests` | **None** | Create & Read own (`uid`) | Read / Status Update | Email notification optional |
| `returns` *(legacy)* | **None** | Read own (frozen / migrated) | Read / Status Update | Migrate to `returnRequests` |
| `reviews` | Read (`approved`), Create (`pending`) | Read (`approved`), Create (`pending`) | Read all / Moderate / Delete | Optional |
| `enquiries` | Create (`new`) | Create (`new`) | Read / Update / Delete | Optional email notification |
| `queries` | **None** | Create & Read own (`uid`) | Read / Reply (`adminReply`) | Optional |
