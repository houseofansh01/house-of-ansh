# House of Ansh — Phase 1 Preparation & Security Audit Report

**Date:** December 25, 2026  
**Project:** House of Ansh (`house-of-ansh`) — Razorpay Payment Integration Preparation  
**Repository:** `C:\Users\shivam\.gemini\antigravity\scratch\house-of-ansh`  
**Audit Scope:** Read-only codebase inspection, safe local Git baseline/branch creation, security & business logic audit. No application code, Firebase rules, dependencies, or live database records were modified.

---

## A. Project Overview

House of Ansh is currently a **pure static/client-rendered e-commerce storefront** hosted on Vercel, backed directly by Firebase client SDKs from the browser:

- **Frontend Architecture:** Static HTML pages (`index.html`, `home.html`, `forher.html`, `forhim.html`, `virasat.html`, `catalogue.html`, `product.html`, `wishlist.html`, `customdesign.html`, `transform.html`, `checkout.html`, `my-orders.html`, `my-account.html`, `login.html`, `signup.html`, `setpin.html`, `admin.html`, policy pages) plus shared client scripts ([firebase-client.js](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase-client.js), [profile-menu.js](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/profile-menu.js), [search.js](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/search.js)) and [theme.css](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/theme.css). Pre-rendered SEO product pages live in `products/*.html`, generated at build time by [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs) using the unauthenticated Firestore REST API.
- **Hosting & Routing:** Vercel static hosting configured via [vercel.json](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/vercel.json) (`cleanUrls: true`, cache headers, redirects `/home` & `/home.html` -> `/`, `X-Robots-Tag` on `house-of-ansh.vercel.app`).
- **Server-Side Backend:** **None exists.** No `functions/` directory, no `api/` directory, no `package.json` with backend runtime, and no Vercel serverless functions.
- **Authentication:** Firebase Authentication (`firebase-auth.js` v11.0.0) using Email/Password sign-in, wrapped in a custom browser-mediated Phone + 6-digit PIN & Email/Password abstraction in [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html) (plus legacy [signup.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/signup.html) and [setpin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/setpin.html)).
- **Database:** Cloud Firestore (`firebase-firestore.js` v11.0.0) accessed directly from client browser code using collections: `products`, `customers`, `orders`, `coupons`, `settings`, `pinResets`, `reviews`, `enquiries`, `wishlists`, `queries`, `returns`, and `returnRequests`.
- **Business Logic & Notifications:** 100% browser-executed (price totals, shipping thresholds, Kolkata founder delivery fee, coupon validation, order creation, coupon usage increment, admin operations, and EmailJS client notifications + WhatsApp `wa.me` links).

---

## B. Repository and Git Status

Safe Git preparation was executed on a verified clean working tree:

| Item | Result |
| :--- | :--- |
| **Original `main` Commit** | `b1a99988e8ec49a43f6339fba19bf1356243f0ce` (`main` matched `origin/main` cleanly) |
| **Backup Branch Created** | `backup/pre-payment-integration-2026-12-25` pointing to `b1a99988e8ec49a43f6339fba19bf1356243f0ce` |
| **Development Branch Created** | `payment-integration` branched from `main` (`b1a99988e8ec49a43f6339fba19bf1356243f0ce`) |
| **Current Active Branch** | `payment-integration` |
| **Remote Push** | Not pushed (kept local per Phase 1 non-invasive rules) |
| **Other Pre-existing Branches** | `perf-phase-2`, `performance-optimization`, `seo-fixes`, `theme-pearl-ivory`, `theme-sage-ivory`, `visual-polish-cleanup` |

Commands executed and verified output:
```text
git branch --list "backup/pre-payment-integration-2026-12-25" "payment-integration" -> (empty)
git branch backup/pre-payment-integration-2026-12-25 main
git checkout -b payment-integration main -> Switched to a new branch 'payment-integration'
git rev-parse main backup/pre-payment-integration-2026-12-25 payment-integration -> all b1a99988e8ec49a43f6339fba19bf1356243f0ce
```

---

## C. Firebase Configuration

- **Project ID:** `house-of-ansh` (confirmed in [.firebaserc](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/.firebaserc) and [firebase-client.js](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase-client.js)).
- **SDK Version:** Firebase Web modular JS SDK `11.0.0` loaded from `https://www.gstatic.com/firebasejs/11.0.0/`.
- **Firebase Config Duplication:** [firebase-client.js](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase-client.js) exports shared helpers, while inline `firebaseConfig` objects are duplicated across `admin.html`, `catalogue.html`, `checkout.html`, `forher.html`, `forhim.html`, `login.html`, `my-account.html`, `my-orders.html`, `product.html`, `setpin.html`, `signup.html`, `virasat.html`, `wishlist.html`, and `search.js`.
- **Cloud Functions Configuration vs. Reality:**
  - [firebase.json](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase.json) (lines 1–9) declares:
    ```json
    "functions": [{ "source": "functions", "codebase": "default", "ignore": ["node_modules", ".git", "*.local"] }]
    ```
  - **Missing Infrastructure:** The `functions/` directory does **not exist** (`Test-Path` returned `False`), and there is no `functions/package.json`.
  - **Missing Database Config Files:** Neither `firestore.rules` nor `firestore.indexes.json` exists anywhere in the repository (`firebase.json` has no `"firestore"` block).
- **Firebase Billing Plan (Blaze):** **PENDING — Requires verification from the Firebase Console.** Cloud Functions for Firebase (2nd gen / external network calls to Razorpay) require the Blaze (pay-as-you-go) plan.

---

## D. Firestore Security

**Live Rules Audit Status: PENDING — Requires access to the deployed Firestore Security Rules.**

Because no `firestore.rules` file is committed in the repository, the currently deployed rules in Firebase Console could not be inspected.

**Information required from owner to complete live rules audit:**
1. Exact contents of the deployed Firestore Security Rules from **Firebase Console -> Firestore Database -> Rules**.
2. Confirmation of configured **Firestore composite indexes** (e.g., `orders` queried by `email` + `createdAt desc` in `my-orders.html`).

### Code-Implied Rules Exposure (High-Risk Observations from Client Queries)

Inspecting the client code reveals several queries and writes that **only function if Firestore rules are overly permissive**:

1. **Unauthenticated `customers` Query (`login.html`):** `checkPhone()` (line 599) and `doSignInEmail()` (line 799) query `collection(db, 'customers')` **before authentication completes**, reading full customer documents—including `email`, `name`, `pinHash`, `passwordHash`, and `firebaseSecret` (line 605–610). If rules permit public/unauthenticated `read`/`list` on `customers`, any attacker can dump all customer PII and authentication secrets.
2. **Public Unauthenticated `orders` Query (`index.html`):** `window.doTrack()` (lines 1485–1529) reads `orders` by document ID or `where('tracking', '==', val)` without any authentication check. If `orders` allows public reads, customer names, phones, addresses, and order amounts may be exposed.
3. **Client-Side Coupon Mutation (`checkout.html`):** `placeOrder()` executes `updateDoc(doc(db, 'coupons', appliedCoupon.id), { uses: increment(1) })` directly from an authenticated customer browser session. Unless strictly scoped, rules permitting `update` on `coupons` by non-admins risk coupon value/status tampering.
4. **Client-Side PIN Reset Writes (`login.html`):** `sendPinResetCode()` (line 685) writes `pinResets/{uid}` and `doVerifyResetCode()` (line 727) queries `pinResets` unauthenticated before login. If `pinResets` is publicly readable/writable, anyone can read active reset codes or hijack accounts.
5. **Unverified Admin Operations (`admin.html`):** All `orders`, `customers`, `products`, `coupons`, `settings`, `pinResets`, `returnRequests`, `reviews`, and `enquiries` reads/writes run directly from the browser (`markPaid`, `updateOrder`, `saveProduct`, `saveCoupon`, `saveSettings`). Unless live Firestore rules explicitly restrict these collections to verified admin UIDs/emails/custom claims, any signed-in customer can perform admin actions directly against Firestore.

---

## E. Authentication and Authorization

### 1. Customer Registration & Login (`login.html`, `signup.html`, `setpin.html`, `my-account.html`)
- **Unified Sign-Up (`doSignUp` in `login.html` lines 842–885):** Generates a random 24-byte hex string `firebaseSecret = generateSecret()`, computes `SHA-256(phone + pin + 'hoa2026')` and `SHA-256(email + password + 'hoa2026')`, creates a Firebase Auth user with `(email, firebaseSecret)`, and **stores `firebaseSecret`, `pinHash`, and `passwordHash` directly in `customers/{uid}`**.
- **Phone + PIN Login (`checkPhone` + `doSignInPin` in `login.html` lines 591–649):** Queries `customers` where `phone == '+91...'`, retrieves `cust.email`, `cust.pinHash`, and **`cust.firebaseSecret`** to the client browser, verifies the PIN hash in browser JS, and signs into Firebase Auth using `signInWithEmailAndPassword(auth, currentPinEmail, currentFirebaseSecret)`.
- **Email + Password Fallback (`doSignInEmail` in `login.html` lines 783–826):** If direct Firebase Auth login fails with `auth/invalid-credential`, queries `customers` by `email`, checks `hashPin(email, password) === cust.passwordHash` in JS, and signs in with `cust.firebaseSecret`.
- **PIN Reset Flow (`sendPinResetCode`, `doVerifyResetCode`, `doSetNewPin` in `login.html` lines 664–779):**
  - Generates a 6-digit `resetCode` client-side (`Math.random`), stores `{ code, phone, email, uid, firebaseSecret, expires }` in `sessionStorage`, writes it to `pinResets/{uid}`, sends it to admins via EmailJS, and attempts a broken GET request to `https://api.callmebot.com/whatsapp.php?...&apikey=CALLMEBOT_KEY`.
  - Verification (`doVerifyResetCode`) trusts `sessionStorage` first, then `pinResets` in Firestore, then fetches `firebaseSecret` from `customers/{uid}` and logs the user in without any server verification (`doSetNewPin`).
- **Orphaned / Inconsistent Legacy Auth Pages:**
  - `signup.html` (line 205) uses `addDoc(collection(db, 'customers'), ...)` (random doc ID instead of `user.uid`), creating customer documents that fail `doc(db, 'customers', user.uid)` lookups in `checkout.html` (line 323) and `my-account.html` (line 423).
  - `setpin.html` (lines 169–171) uses Firebase password-reset `oobCode` to set the actual Firebase Auth password to `SHA-256(email + pin + 'hoa2026')`, which conflicts with `login.html`'s `firebaseSecret` design.

### 2. Admin Authentication vs. Authorization (`admin.html`)
- **CRITICAL AUTHORIZATION DEFECT (`admin.html` lines 960–987):**
  - `doLogin()` calls `signInWithEmailAndPassword(auth, email, pass)`.
  - `onAuthStateChanged(auth, user => { if(user) { ... startRealtimeListeners(); loadSettings(); } })` grants full admin dashboard UI access to **ANY authenticated Firebase Auth user** (`if (user)`).
  - **No email allowlist, no role lookup, and no Firebase custom claim check exists anywhere in `admin.html`.** Any customer who signs up at `/login` can navigate to `/admin`, bypass the login screen automatically via their existing Firebase Auth session, trigger listeners for all `orders`, `customers`, `pinResets`, `coupons`, `returnRequests`, and invoke `markPaid()`, `saveSettings()`, `saveCoupon()`, and `updateOrder()` (subject only to whatever backend Firestore rules currently enforce).

---

## F. Checkout Architecture

End-to-end trace across current files:

1. **Product Selection & Cart Storage:**
   - Collection pages (`forher.html` lines 600–605, `forhim.html` lines 587–592, `virasat.html` lines 542–556) and PDP (`product.html` lines 632–654) + Wishlist (`wishlist.html` lines 259–260):
     - `addToCart()` / `pdpAddToCart()` / `addFromWishlist()` read price/name/category/availability from DOM `data-*` attributes or URL query params and save `{ name, price, category, availability, qty }` to `localStorage.hoaCart` — **omitting Firestore `id` (`productId`)**.
     - `buyNow()` / `pdpBuyNow()` redirect to `/checkout?product=<name>&price=<price>&category=<cat>&availability=<avail>` — **omitting `id`**.
     - Only static build-generated `products/*.html` ([scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs) lines 299, 473–480) and `wishlist.html`'s `buyFromWishlist()` (line 260) include `id`. Moreover, `generate-products.mjs` passes `?product=<p.id>&name=<name>` while `checkout.html` reads `params.get('product')` as `productName` and `params.get('id')` as `productId`, causing mismatched parameter interpretation on static PDP "Buy Now".
2. **Checkout Auth Gate & Profile Loading (`checkout.html` lines 309–349):**
   - `onAuthStateChanged` redirects unauthenticated visitors to `/login?next=...`.
   - Authenticated users auto-load `customers/{user.uid}` into name, phone, email, address fields.
3. **Shipping, Founder Delivery & Coupon Logic (`checkout.html` lines 387–520):**
   - Starts with `freeAbove = 5000`, `deliveryFee = 300`, then asynchronously fetches `collection(db, 'settings')` using fallback `s.freeDeliveryAbove ?? 2999`, `s.deliveryCharge ?? 299`.
   - `toggleFounderDelivery()` adds `founderDeliveryAmt = 1499` when city matches `/kolkata/i` and `#founder-chk` is checked.
   - `applyCoupon()` queries `coupons` where `code == code`, checks `status === 'active'`, expiry, and `minOrder` in JS, and computes `discountAmt`.
4. **Order Creation & Post-Order (`placeOrder` in `checkout.html` lines 530–669):**
   - Recomputes `del = (productPrice - discountAmt) >= freeAbove ? 0 : deliveryFee` and `total = productPrice - discountAmt + del + founderDeliveryAmt`.
   - Calls `addDoc(collection(db, 'orders'), { customerName, phone, email, address, item, productId, category, amount: productPrice, discount: discountAmt, deliveryCharge: del, founderDelivery: founderDeliveryAmt > 0, founderDeliveryCharge: founderDeliveryAmt, totalAmount: total, couponCode, notes, availability, status: 'pending', paymentStatus: 'unpaid', createdAt: serverTimestamp() })`.
   - **Customer UID Not Saved:** `orders` documents store `email`, `phone`, `customerName`, and `address`, **NOT `customerUid` / `uid`**.
   - Updates `customers/{currentUser.uid}` with `setDoc(..., { merge: true })`.
   - Increments coupon `uses` from client (`updateDoc(doc(db, 'coupons', appliedCoupon.id), { uses: increment(1) })`).
   - Clears `localStorage.hoaCart`, sends admin & customer confirmation emails via browser EmailJS, and constructs a `wa.me/917439049616` link for the `#success-screen`.
5. **Customer Order History & Returns (`my-orders.html`, `my-account.html`):**
   - `my-orders.html` queries `orders` `where('email', '==', email)` ordered by `createdAt desc` (line 251). Note: if an order's form email was edited (e.g., gifting or typo) to differ from `user.email`, it disappears from `my-orders.html` because `uid` is not stored on the order.
   - Delivered orders show a `Return / Exchange` button calling `submitReturnRequest()` (line 351), writing to **`returnRequests`** (without `uid`). Separately, `my-account.html` (`submitReturn`, line 499) writes/reads **`returns`** (with `uid`), while `admin.html` (line 1077) only listens to **`returnRequests`**.

---

## G. Payment Workflow

### Current Manual WhatsApp Payment Process
1. Customer clicks **Place Order** on `checkout.html`.
2. **Order is created before payment** in Firestore `orders` with `status: 'pending'` and `paymentStatus: 'unpaid'` (`checkout.html` lines 566–567).
3. Customer and admin receive EmailJS notifications; the confirmation screen and email promise **"a payment link on WhatsApp within 1 hour"** (`checkout.html` lines 265, 638).
4. Customer taps the WhatsApp button to send formatted order text to `+91-74390-49616`.
5. Admin sees the new order in `admin.html`, manually generates/sends a payment link (optional `paymentLink` field in Edit Order modal, `admin.html` line 702 & 1348), and receives payment out-of-band.
6. Admin clicks **Mark Paid** (`markPaid(id)` in `admin.html` lines 1271–1276), which directly writes `{ paymentStatus: 'paid' }` from the browser to Firestore without any payment gateway reference, transaction ID, or signature check.

### Limitations & Required Future Architectural Guarantees
For future Razorpay integration:
- **Never trust browser callbacks or URL params:** Razorpay Checkout `handler(response)` in browser JS is not proof of payment; the server must verify the HMAC-SHA256 signature (`razorpay_order_id + "|" + razorpay_payment_id` with Razorpay Key Secret) AND corroborate via signed Razorpay webhooks (`X-Razorpay-Signature`) using `payment.captured` / `order.paid` events.
- **No client-side `paymentStatus: 'paid'`:** Firestore Security Rules must forbid non-admin clients (and ideally all clients except Cloud Functions / Admin SDK, or strictly audited admin manual offline orders) from setting or mutating `paymentStatus`, `totalAmount`, or Razorpay payment IDs.
- **Idempotency & Replay Protection:** Store processed `razorpay_payment_id` / webhook event IDs (`x-razorpay-event-id`) and verify order state transitions inside Firestore transactions so duplicate browser verification + webhook retries never double-increment coupon usage, double-send emails, or double-process orders.
- **Unpaid / Abandoned Orders:** Separate initial `checkout_pending` / `awaiting_payment` orders cleanly from confirmed paid orders, release/do not consume limited coupons until payment capture succeeds (or enforce idempotent reservation), and handle `payment.failed` cleanly.

---

## H. Financial Security Audit

Every monetary input in the current checkout flow is **fully client-controlled**:

1. **Product Price Tampering (`checkout.html`, `forher.html`, `forhim.html`, `virasat.html`, `product.html`):**
   - `Buy Now` reads `price` directly from URL query string `?price=...`; `Cart` reads `price` from `localStorage.hoaCart`. A user can alter `?price=1` in the URL or modify `localStorage.hoaCart` in DevTools before checkout and write an order with `amount: 1`.
2. **Missing Canonical Product IDs (`forher.html` line 603, `product.html` line 645, `wishlist.html` line 259):**
   - Interactive collection/PDP `addToCart` and `buyNow` omit Firestore `productId`, preventing any backend from looking up authoritative product prices by document ID without refactoring the cart and checkout payloads first.
3. **Quantity Manipulation & Missing Stock/Availability Enforcement:**
   - Cart `qty` in `localStorage.hoaCart` can be edited client-side (including fractional, `0`, or negative numbers if injected into `localStorage`). `checkout.html` uses `Math.max(1, i.qty || 1)` (line 374), which guards negative numbers in cart display/sum, but there is no server-side validation that `out-of-stock` products cannot be ordered via manipulated `hoaCart` or URL params.
4. **Discount & Coupon Abuse (`checkout.html` lines 489–520, 600):**
   - Coupon validation (`status`, `expiry`, `minOrder`, percentage/flat math) runs solely in client JS.
   - A client can write arbitrary `discount` and `totalAmount` directly to Firestore `addDoc(collection(db, 'orders'), ...)`, or reuse single-use/limited coupons concurrently because there is no per-user usage tracking or server-side usage limit enforcement (`uses` has no `maxUses` check and is updated post-hoc from the browser).
5. **Shipping & Founder Delivery Bypass (`checkout.html` lines 427–458, 543–544):**
   - `deliveryCharge` and `founderDeliveryCharge` are calculated in browser JS and saved directly by the client. A malicious user can write `deliveryCharge: 0` on a ₹500 order or `founderDelivery: true, founderDeliveryCharge: 0`.
6. **Payment Status Spoofing:**
   - Without verified strict Firestore rules (currently PENDING) and server-only fulfillment, there is no cryptographic guarantee preventing a client from writing `paymentStatus: 'paid'` or `totalAmount: 1` when calling `addDoc(collection(db, 'orders'), ...)` or updating their own order.
7. **Admin Direct Financial Override (`admin.html` lines 1271–1276):**
   - `markPaid()` marks an order paid with no `paymentId`, `gateway`, `verifiedAt`, or `paidAmount` audit trail—and is gated only by `if(user)` in `admin.html`.

---

## I. Business Policy Inconsistencies

| Topic | Source A (Location & Value) | Source B (Location & Value) | Audit Impact & Clarification Needed |
| :--- | :--- | :--- | :--- |
| **Free Shipping Threshold & Delivery Fee** | [shipping-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/shipping-policy.html) (lines 7, 93), [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html) `mShipping` (line 771) & `updateShipNotice` (line 800), [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs) (line 210): **Free at ₹2,999+, ₹299 below** | [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html) HTML/JS defaults (lines 587, 595, 1984–1985) & [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html) initial vars (lines 387–388): **Free at ₹5,000+, ₹300 below** (checkout fallback on empty fields at 397–398 is `2999`/`299`) | **Critical for Razorpay:** Server order-amount computation needs a single authoritative rule (or verified `settings` doc in Firestore with confirmed values) matching published policies. |
| **Standard Dispatch & Delivery Timelines** | [shipping-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/shipping-policy.html) (lines 7, 95): **6–8 business days** delivery after dispatch; [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html) `mShipping` (line 771): Dispatch **2–5 business days**, Delivery **6–8 business days** | [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html) (lines 484–485): "Ships Pan India — **5 to 7 business days**", "Dispatched within **2–3 business days**"; [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs) Schema.org (lines 270–271): Handling **1–3 days**, transit **6–8 days** | Customer expectation conflict across PDP, policy modal, policy page, and structured SEO schema. |
| **Made-to-Order & Customisation Timelines** | [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html) (line 591), [forhim.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forhim.html) (line 599), [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html) (line 657), [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html) (line 830): Made to Order ships in **5 business days** | [shipping-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/shipping-policy.html) (line 96) & `mShipping` (line 771): Custom & Made-to-Order **7–30 days** (+₹500 fee); [customdesign.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/customdesign.html) (line 300): **50% advance**, ships **15–21 business days** | Clarify MTO (`5 business days`) vs bespoke Custom Design (`7–30` or `15–21` days) and whether Razorpay collects 100% or 50% advance for custom pieces. |
| **Kolkata Founder Delivery (₹1,499)** | [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html) (lines 217, 429): Optional **₹1,499** Founder's Personal Delivery when city matches Kolkata (charged in addition to subtotal even above free shipping threshold) | [shipping-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/shipping-policy.html): Not mentioned at all | Server checkout validator must know exact rules for `founderDelivery` eligibility (e.g., Kolkata PIN ranges vs city text) and fee (`₹1,499`). |
| **Payment Method & Confirmation Terms** | [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html) (lines 560–571): Claims "UPI, cards, net banking via Razorpay" and has COD toggle (`tog-cod`); `mTerms` modal ([forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html) line 768): Section 4 "Confirmed on receipt of full payment in INR" | [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html) (lines 265, 278, 638): Manual WhatsApp link within **1 hour**; [terms.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/terms.html): Entire "Orders & Payment" clause omitted | Confirm whether COD remains disabled permanently in Phase 2+ and align [terms.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/terms.html) with instant Razorpay checkout wording when ready. |
| **Returns Channel & Response SLA** | [return-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/return-policy.html) (lines 91–102): **2-day** damage report, **7-day** return window, email + unboxing video, response within **48 hours**, refund **7–10 business days** | [my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html) (lines 351, 385): Writes to `returnRequests` without video, promises WhatsApp within **24 hours**; [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html) (lines 499, 508): Writes to `returns`, promises **48 hours** | Two disconnected Firestore return collections (`returns` vs `returnRequests`); `admin.html` only monitors `returnRequests`. Clarify MTO 25% cancellation deduction (`>2 days after payment`) relative to automated Razorpay refunds. |
| **Coupon Rules & Shipping Calculation** | [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html) (line 543): Free shipping threshold checks `(productPrice - discountAmt) >= freeAbove`; no product/collection exclusions | [terms.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/terms.html) (line 108): Notes discounted items may not qualify for 70% buyback; no published coupon rules | Confirm whether free shipping is evaluated before or after coupon discount, and whether coupons can apply to shipping or `founderDeliveryCharge`. |
| **PIN Reset Code Expiry** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html) (lines 683, 694): Code expires in **1 hour** | [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html) (line 1101): WhatsApp message says **15 minutes** | Minor UX/security inconsistency; auth refactor should replace manual PIN reset secrets with server-handled auth/OTP. |

---

## J. Secrets and Configuration

No secret values are printed in this report.

| File Path(s) | Type of Configuration | Public vs. Sensitive | Potential Risk | Recommended Action |
| :--- | :--- | :--- | :--- | :--- |
| [firebase-client.js](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase-client.js) + 14 HTML/JS files | Firebase Web Client Config (`apiKey`, `projectId`, `appId`, `measurementId`) | **Public** (by Firebase client SDK design) | Low alone, **High** if combined with permissive Firestore rules or unrestricted Google Cloud API key HTTP referrers. | Verify API Key HTTP referrer restrictions (`houseofansh.in`, `house-of-ansh.vercel.app`) in GCP Console; consolidate duplicated configs into `firebase-client.js`. |
| `admin.html`, `checkout.html`, `index.html`, `login.html`, `my-orders.html` | EmailJS `SVC_ID`, `TPL_ID`, `CUST_TPL_ID`, `PUB_KEY` | **Public** (client-side key; no EmailJS private access token found) | Abuse/spam sending fake order/enquiry/PIN-reset emails through EmailJS templates from third-party scripts. | Move transactional order/payment/reset emails to server-side (Cloud Functions) with authenticated API/SMTP credentials. |
| [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html) (lines 539–882), [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html) (line 572) | `firebaseSecret` field stored in Firestore `customers/{uid}` + `sessionStorage` (`hoa_pinReset`) | **SENSITIVE Credential Material Stored Insecurely** | Anyone able to read `customers` or `pinResets` documents obtains the user's real Firebase Auth password (`firebaseSecret`) and can bypass PIN/password entirely. | **Urgent:** Replace `firebaseSecret`-in-Firestore architecture with standard Firebase Auth (Phone OTP / Email+Password / Custom Tokens minted by backend) during security hardening. |
| [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html) (line 700) | `api.callmebot.com` placeholder `apikey=CALLMEBOT_KEY` | **Placeholder / Broken Secret Slot** | Attempts to send 6-digit PIN reset code over browser `no-cors` GET query URL (leaks reset code in browser history/network tab if valid key ever added). | Remove CallMeBot client fetch completely and handle reset notifications server-side. |
| Repository root / `.env*` / `*.pem` / `*.key` / Razorpay keys | Firebase Admin service accounts, Razorpay Key ID / Key Secret / Webhook Secret | **None Found in Repo** | N/A | Keep secrets strictly out of Git; store Razorpay secrets in Firebase Functions Secrets Manager / Cloud Secret Manager (or Vercel env vars if Vercel used). |

---

## K. Backend Recommendation

### Comparison: Option A (Firebase Cloud Functions + Admin SDK) vs. Option B (Vercel Server-Side Functions)

| Criterion | Option A: Firebase Cloud Functions (2nd Gen) + Admin SDK | Option B: Vercel Serverless Functions (`/api/*`) |
| :--- | :--- | :--- |
| **Compatibility with Existing Project** | **High:** `.firebaserc` (`house-of-ansh`) and [firebase.json](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase.json) already declare `"functions": [{"source": "functions", "codebase": "default"}]`, although `functions/` directory does not exist yet. | **Moderate:** Frontend is already hosted on Vercel ([vercel.json](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/vercel.json)), so `/api/*.js` routes deploy in the same Git push without cross-origin CORS headers if same-origin. |
| **Firebase Auth Verification** | Native `onCall` / Admin SDK `getAuth().verifyIdToken()` built in with zero extra credential files inside GCP/Firebase runtime. | Requires storing a **Firebase Service Account Private Key JSON** (`FIREBASE_SERVICE_ACCOUNT`) inside Vercel environment variables to initialize `firebase-admin`. |
| **Firestore Integration & Transactions** | Low-latency native access to Firestore (`firebase-admin/firestore`) + automatic IAM/service-account handling + Firestore-triggered functions if needed later. | Works via `firebase-admin`, but requires cross-cloud network hops (Vercel AWS region -> Firestore GCP `nam5`/`asia-south1`) and manual private key rotation. |
| **Security Posture** | Keeps database, Auth verification, Razorpay secrets (`defineSecret`), and Firestore security rules under one Firebase IAM perimeter (no exported service account private keys). | Introduces a long-lived service account key in a second vendor (Vercel) and requires `package.json`/Node runtime setup alongside the static site. |
| **Deployment Complexity** | Needs `functions/` initialization, Firebase CLI deploy (`firebase deploy --only functions,firestore`), and CORS allowlist if browser calls `cloudfunctions.net` HTTP endpoints (or `httpsCallable`). | Single `git push` deployment via Vercel, once Vercel env vars (`RAZORPAY_*`, `FIREBASE_SERVICE_ACCOUNT`) are configured. |
| **Billing Requirements** | **Requires Firebase Blaze (pay-as-you-go) plan** to make outbound network calls to Razorpay API (`Pending user verification`). Free tier quota is generous (2M invocations/month), but a billing card must be attached. | Vercel Hobby (free) plan supports serverless functions (within 10s timeout & usage limits), though commercial e-commerce terms on Hobby vs Pro must be reviewed by the owner. |
| **Razorpay Integration (Orders, Verify, Webhooks)** | Cleanly handles `/createRazorpayOrder`, `/verifyRazorpayPayment`, and `/razorpayWebhook` (note: Express raw-body handling is straightforward for webhook HMAC verification). | Also cleanly handles all 3 endpoints, provided raw request body parsing is disabled/handled properly for `X-Razorpay-Signature` HMAC verification. |

### Recommendation
**Primary Recommendation: Option A — Firebase Cloud Functions (2nd Gen, Node.js, region `asia-south1`) with Firebase Admin SDK**, *contingent on the House of Ansh Firebase project being on (or upgraded to) the **Blaze plan**.*
- **Why Option A:** The application is fundamentally a Firebase Auth + Firestore app, [firebase.json](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase.json) already has the `functions` target stubbed, it eliminates exporting/managing Firebase Admin private keys in third-party env vars, keeps Auth + Firestore Rules + Backend APIs + Transactional Security inside one unified IAM boundary, and can be deployed to `asia-south1` (Mumbai) alongside Indian Razorpay traffic.
- **Fallback (Option B — Vercel Serverless Functions):** Only choose Option B if upgrading Firebase to the Blaze plan is strictly undesired right now; it still requires `firebase-admin` via a Service Account JSON in Vercel Environment Variables so prices, coupons, shipping, and Razorpay verification never run in the browser.

---

## L. Risk Register

| Issue ID | Severity | Description | Evidence / File Path | Potential Impact | Recommended Solution | Planned Phase |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **RISK-01** | **Critical** | **Unverified / Missing Firestore Security Rules** (`firestore.rules` absent from repo) | Repo root missing `firestore.rules`; implicit public queries in `login.html`, `index.html`, `checkout.html` | Unknown/potentially open read/write access to `orders`, `customers`, `coupons`, `products`, `settings`, `pinResets`. | Obtain live rules from user; author, version-control, and deploy strict `firestore.rules` alongside backend. | Phase 1 (obtain rules) / Phase 2 |
| **RISK-02** | **Critical** | **`admin.html` grants dashboard access to ANY logged-in user (`if(user)`)** | [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L976-L987) (`onAuthStateChanged`) | Any registered customer opening `/admin` views full UI and triggers Firestore reads/writes (`markPaid`, coupons, settings, customer PII). | Enforce server-side Firebase Custom Claim (`admin: true`) in Firestore Rules AND verify custom claim in `admin.html`. | Phase 2 |
| **RISK-03** | **Critical** | **Customer Auth secret (`firebaseSecret`) stored in Firestore `customers/{uid}` & queried pre-login** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L599-L685), `#L875-L883`; [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html#L572) | Anyone reading `customers` or `pinResets` can extract `email` + `firebaseSecret` and hijack any customer account without PIN or password. | Migrate off client-stored `firebaseSecret` to standard Firebase Auth + server-side OTP/PIN/custom tokens and lock `customers` reads to `request.auth.uid == uid`. | Phase 2 |
| **RISK-04** | **Critical** | **100% client-trusted checkout pricing, quantity, shipping, coupons, totals & `paymentStatus`** | [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L371-L569); [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L603-L605); [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L645-L653) | Attacker can buy any jewellery for ₹1, apply fake discounts, zero out shipping/founder delivery, or spoof `paymentStatus: 'paid'`. | Compute subtotal, discounts, shipping, founder delivery, and total **server-side** from Firestore `products`/`coupons`/`settings` when creating Razorpay orders; verify via HMAC signature + webhook. | Phase 2–3 |
| **RISK-05** | **High** | **Cart items & `Buy Now` links omit authoritative `productId`** | [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L603-L605), `forhim.html`, `virasat.html`, [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L645-L653), [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs#L299) | Backend cannot reliably look up product prices or stock by ID during checkout (`productId` becomes `""`). | Attach Firestore document `id` to every `hoaCart` item and `Buy Now` link; reconcile static PDP `?product=` param bug. | Phase 2 |
| **RISK-06** | **High** | **Orders do not store `customerUid`; order lookup relies on mutable/public `email` or unauth tracking** | [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L549-L569); [my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html#L251); [index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html#L1485-L1529) | Prevents UID-based Firestore rules on `orders`; changing email hides order history; unauth tracking may leak full order PII. | Always write `customerUid: auth.uid` on orders; restrict `orders` reads to owner UID or admin; sanitize/server-proxy public tracking lookups. | Phase 2 |
| **RISK-07** | **High** | **Client directly mutates `coupons/{id}.uses` and PIN reset flows (`pinResets`)** | [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L600); [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L682-L771) | Allows tampering with coupons or reading/completing `pinResets` codes from browser JS. | Move coupon validation + transactional `uses` increment (at verified payment capture) and PIN resets entirely to server functions. | Phase 2–3 |
| **RISK-08** | **High** | **Missing backend directory (`functions/`) despite stub in `firebase.json`** | [firebase.json](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/firebase.json#L1-L9) | No trusted server runtime currently exists to hold Razorpay Key Secret or Webhook Secret. | Initialize `functions/` codebase (Option A) with `firebase-admin` and `razorpay` SDK after billing & rules confirmation. | Phase 2 |
| **RISK-09** | **Medium** | **Admin `markPaid` lacks payment verification metadata or audit trail** | [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1271-L1276) | No `razorpayOrderId`, `razorpayPaymentId`, `verifiedBy`, or reconciliation record. | Gate automatic paid status to verified webhook/backend transaction; log explicit `manual_admin` metadata for offline orders only. | Phase 3–4 |
| **RISK-10** | **Medium** | **Conflicting shipping/delivery/MTO constants between policy pages, `admin.html`, and `checkout.html`** | `shipping-policy.html`, `checkout.html` (`5000`/`300` vs `2999`/`299`), `admin.html`, `product.html` | Wrong shipping amounts charged during fallback or customer disputes on Razorpay payments / delivery SLAs. | Lock canonical values in Firestore `settings` + server logic and align HTML policy/defaults before launch. | Phase 2 |
| **RISK-11** | **Medium** | **Disconnected return collections (`returns` vs `returnRequests`) & broken `CallMeBot` GET call** | [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html#L499); [my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html#L351); [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1077); [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L700) | Customer returns submitted on `my-account.html` never appear in `admin.html`; broken CallMeBot call exposes reset codes in URL params. | Unify return collection (`returnRequests` with `uid`); remove CallMeBot GET request; fix `login.html` 1h vs `admin.html` 15m expiry mismatch. | Phase 2 / 4 |
| **RISK-12** | **Low** | **Client-side EmailJS keys usable for unauthenticated email triggering & duplicated Firebase configs** | `checkout.html`, `admin.html`, `login.html`, `index.html`, `my-orders.html` | Anyone can call EmailJS API directly with the public key to spam customer/admin templates. | Move transactional payment/order emails to backend Functions; centralize `firebase-client.js` usage. | Phase 3–4 |
| **RISK-13** | **Informational** | **Legacy `signup.html` (`addDoc`) and `setpin.html` diverge from `login.html` customer schema** | [signup.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/signup.html#L205); [setpin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/setpin.html#L170) | Users registering via legacy pages create customer records not keyed by `user.uid`. | Deprecate/redirect legacy `signup.html` & unify auth flows during Phase 2. | Phase 2 |

---

## M. Phase 1 Checklist

| Audit Item | Status | Notes |
| :--- | :--- | :--- |
| Inspect project architecture, HTML/JS pages, and `scripts/` | **Completed** | Verified static site on Vercel + direct browser Firebase Auth/Firestore v11.0.0. |
| Inspect Git status, create backup branch & `payment-integration` branch | **Completed** | `backup/pre-payment-integration-2026-12-25` and `payment-integration` created cleanly at `b1a9998`; `main` unchanged. |
| Inspect Firebase config (`firebase.json`, `.firebaserc`, `firebase-client.js`) | **Completed** | Confirmed `house-of-ansh`; `functions/` directory does not exist. |
| Inspect committed Firestore Security Rules & Indexes | **Completed (Absent in Repo)** | Neither `firestore.rules` nor `firestore.indexes.json` exists in repo. |
| Audit currently deployed live Firestore Security Rules | **Pending user input** | Requires copy/export of live rules from Firebase Console. |
| Audit Firebase Billing Plan (Spark vs. Blaze) | **Pending user input** | Requires Firebase Console confirmation to validate Option A (Cloud Functions). |
| Audit Authentication & Admin Authorization | **Completed** | Identified critical `admin.html` auth-vs-authz flaw and `firebaseSecret` storage in Firestore. |
| Audit Checkout, Cart, & Order Financial Integrity | **Completed** | Documented client-trusted price/shipping/coupon/status writes and missing `productId`/`customerUid`. |
| Audit Manual WhatsApp Payment Workflow | **Completed** | Documented pre-payment `unpaid` order creation, EmailJS + WhatsApp flow, and admin `markPaid`. |
| Audit Business Policies vs. Code/Settings | **Completed** | Documented shipping (`₹2,999`/`₹299` vs `₹5,000`/`₹300`), dispatch/MTO timelines, and return/PIN inconsistencies. |
| Audit Secrets & Credentials | **Completed** | Verified no service accounts or Razorpay secrets in repo; flagged `firebaseSecret` in Firestore & EmailJS/CallMeBot usage. |
| Assess Backend Architecture (Firebase Functions vs. Vercel) | **Completed** | Recommended Option A (Firebase Cloud Functions + Admin SDK). |
| Create `docs/payment-integration/PHASE-1-AUDIT.md` | **Completed** | Written without modifying any application code or configs. |
| Modify application/config files or start Razorpay setup | **Not applicable (Blocked by Phase 1 Scope)** | Intentionally deferred pending Phase 2 authorization. |

---

## N. Phase 2 Readiness

Before Phase 2 (Backend Setup, Security Rules & Razorpay Preparation) can safely begin, the following prerequisites and decisions are needed from the owner:

1. **Deployed Firestore Security Rules (Required):** Export/paste the current live rules from **Firebase Console -> Firestore Database -> Rules** (plus any composite indexes) so we can audit live exposure and safely craft replacement rules without breaking live users.
2. **Firebase Plan Confirmation (Required):** Confirm whether `house-of-ansh` is on the **Blaze (Pay-as-you-go)** billing plan (or ready to upgrade) so **Option A (Firebase Cloud Functions, Node.js, `asia-south1`)** can be initialized—or confirm if Option B (Vercel serverless + service account key) must be used instead.
3. **Authoritative Business Rules Clarification (Required before coding server calculators):**
   - **Shipping Rule:** Confirm exact production rule — **Free at ₹2,999+ / ₹299 below** (as published on site) vs **₹5,000 / ₹300** (currently hardcoded default in `admin.html` & `checkout.html` fallback), and whether **free shipping checks subtotal before or after coupon discount**.
   - **Founder Delivery (₹1,499):** Confirm eligibility rules (Kolkata PIN prefixes vs text match) and confirm it always adds ₹1,499 even above free shipping.
   - **Made-to-Order / Custom Orders:** Confirm whether Razorpay collects **100% upfront** on MTO items (and clarify 5 days vs 7–30 days vs 15–21 days).
   - **COD Status:** Confirm COD stays permanently disabled (`false`) at launch.
4. **Live `settings` & `products` Sanity Check:** Confirm every active product in Firestore `products` has a clean numeric `price` and `availability` status, and confirm admin account email(s) to receive the `admin: true` custom claim.
5. **Razorpay Readiness (For Phase 2/3, do NOT paste secrets in chat):** Confirm whether a Razorpay Merchant account (Test Mode keys ready) is active; secrets will be stored directly in Firebase Secret Manager / Vercel Env Vars, never in Git.
6. **Explicit Authorization:** Approval to proceed from Phase 1 audit into **Phase 2 (Security Hardening, Firestore Rules, Admin Claims, Cart `productId` fixes, and Backend Foundation)** on branch `payment-integration`.
