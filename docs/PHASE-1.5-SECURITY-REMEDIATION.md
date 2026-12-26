# Phase 1.5 — Security Remediation Plan

**Project:** House of Ansh (`houseofansh01/house-of-ansh`)  
**Branch:** `payment-integration` (`b1a9998`, matching `main` and `backup/pre-payment-integration-2026-12-25`)  
**Date:** December 25, 2026  
**Status:** Preparation only — no application code, live rules, custom claims, or customer records modified.

> Companion detailed technical references created earlier in this preparation pass:  
> - [FIRESTORE-RULES-DESIGN.md](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/docs/payment-integration/FIRESTORE-RULES-DESIGN.md)  
> - [AUTH-REMEDIATION-PLAN.md](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/docs/payment-integration/AUTH-REMEDIATION-PLAN.md)

---

## 1. Repository & Git Baseline Verification

| Check | Verified State |
| :--- | :--- |
| Current Branch | `payment-integration` |
| `main` Commit | `b1a99988e8ec49a43f6339fba19bf1356243f0ce` (unchanged) |
| `backup/pre-payment-integration-2026-12-25` | `b1a99988e8ec49a43f6339fba19bf1356243f0ce` (exists, intact) |
| Tracked Code Diff vs `main` | `0` tracked files changed |
| Existing Docs Preserved | `docs/payment-integration/PHASE-1-AUDIT.md`, `docs/payment-integration/FIRESTORE-RULES-DESIGN.md`, `docs/payment-integration/AUTH-REMEDIATION-PLAN.md` |

---

## 2. Prioritized Security Risk Matrix

| Priority | Vulnerability | Severity | Summary Impact | Target Phase |
| :---: | :--- | :--- | :--- | :--- |
| **P0** | Plaintext `firebaseSecret` stored in Firestore `customers/{uid}` & queried pre-login | **Critical** | Account takeover bypassing PIN and password for any readable customer record. | Phase 2B |
| **P0** | Missing `firestore.rules` & `firestore.indexes.json` in repo; unverified live rules | **Critical** | Live enforcement unknown (`PENDING`); client queries imply dangerous public read/write exposure. | Phase 2A / 2C |
| **P0** | `admin.html` trusts any logged-in user (`if(user)`) with zero role/claim check | **Critical** | Any registered customer can load the admin UI and attempt full store CRUD & `markPaid`. | Phase 2A |
| **P0** | Client-controlled checkout prices, discounts, shipping, totals, & `paymentStatus` | **Critical** | Attackers can alter URL/cart prices to ₹1, bypass shipping, or forge order/payment fields. | Phase 2D / 3A |
| **P1** | Missing canonical `productId` in interactive `hoaCart` / `Buy Now` & static PDP param mismatch | **High** | Prevents reliable server-side Firestore price & stock lookup during Razorpay checkout. | Phase 2D |
| **P1** | `orders` missing `customerUid`; unauthenticated `doTrack` reads full `orders` doc | **High** | Blocks UID-scoped order rules; tracking lookups can expose full order PII. | Phase 2C |
| **P1** | Client-side `coupons.uses` update & insecure `pinResets` flow + broken CallMeBot URL | **High** | Coupon tampering risk; reset codes exposed in Firestore / `sessionStorage` / GET query params. | Phase 2B / 2C / 3B |
| **P2** | Disconnected return collections (`returns` vs `returnRequests`) & missing audit trail on `markPaid` | **Medium** | Admin misses `my-account.html` returns; payment reconciliation lacks transaction metadata. | Phase 2C / 4 |
| **P3** | Public EmailJS triggers, legacy `signup.html`/`setpin.html`, inline `firebaseConfig` duplication | **Low** | Email spam abuse; fragmented schema/auth paths. | Phase 2B / 3B |

---

## 3. Firebase Password Exposure (`firebaseSecret`) Remediation

Full forensic trace is in [AUTH-REMEDIATION-PLAN.md](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/docs/payment-integration/AUTH-REMEDIATION-PLAN.md). Summary:

### Exact Lifecycle of `firebaseSecret`
1. **Creation (`login.html` lines 539–543, 875–883):** `doSignUp()` generates a 48-char hex `firebaseSecret`, creates the Firebase Auth user with `(email, firebaseSecret)`, and writes `{ pinHash, passwordHash, firebaseSecret }` to `customers/{uid}`.
2. **Pre-Login Reads (`login.html` lines 599–610, 668–680, 738–739, 799–805):** `checkPhone()`, `sendPinResetCode()`, `doVerifyResetCode()`, and `doSignInEmail()` fallback query `customers` unauthenticated and fetch `firebaseSecret` to the browser to call `signInWithEmailAndPassword`.
3. **Browser Storage (`login.html` lines 684, 716–721):** `sendPinResetCode()` caches `firebaseSecret` + plaintext 6-digit `resetCode` inside `sessionStorage['hoa_pinReset']` and writes `resetCode` to `pinResets/{uid}`.
4. **Password Mutation Divergence (`my-account.html` lines 572–588):** When `_cust.firebaseSecret && _cust.passwordHash` are present, `changePassword()` skips Firebase Auth `updatePassword()` and updates only Firestore `passwordHash` — causing Firebase Auth's real password (`firebaseSecret`) and user's expected password to diverge.
5. **Deletion:** Never deleted or rotated anywhere.

### PIN & Password Reset Dependencies
- **Phone + PIN login (`doSignInPin`)** and **Forgot PIN (`doSetNewPin`)** completely rely on reading `firebaseSecret` from Firestore to call `signInWithEmailAndPassword(auth, email, firebaseSecret)`.
- **Email + Password fallback (`doSignInEmail`)** depends on `firebaseSecret` for all `login.html`-created accounts (and after `my-account.html` password changes), while **Forgot Password (`sendPasswordResetEmail`)** replaces `firebaseSecret` inside Firebase Auth and silently breaks subsequent Phone+PIN logins.

### Remediation & Zero-Loss Migration Strategy
1. **Decouple PIN Login via `admin.auth().createCustomToken(uid)`:**
   - Replace client `checkPhone` + `firebaseSecret` login with a rate-limited Cloud Function (`verifyPinLogin`) that checks `pinHash` server-side via Admin SDK and returns a short-lived custom token (`signInWithCustomToken(auth, customToken)`). This preserves exact `uid`, order history, profile, and wishlist without touching or knowing any Firebase Auth password.
2. **Preserve Existing Email + Password Logins via `migrateEmailPasswordLogin`:**
   - On `doSignInEmail`, attempt native `signInWithEmailAndPassword(auth, email, password)` first. If `auth/invalid-credential` occurs for an unmigrated unified account, call a one-time Cloud Function `migrateEmailPasswordLogin({ email, password })` that checks `passwordHash` server-side, updates Firebase Auth to their real password via `admin.auth().updateUser(uid, { password })`, deletes `passwordHash`/`firebaseSecret`, and lets the client sign in natively with the same `uid`.
3. **Move `pinHash` / `passwordHash` to Server-Only `customerAuth/{uid}`:**
   - Lock `customers/{uid}` so even signed-in owners cannot read auth secrets/hashes, and store PIN/migration hashes inside server-only `customerAuth/{uid}` (no client rules). Upgrade legacy `SHA-256` PIN hashes to salted `scrypt` transparently on next login.
4. **Replace Client PIN Reset (`pinResets`) & CallMeBot GET Call:**
   - Move PIN reset generation/verification to Cloud Functions (or Firebase Phone SMS OTP), remove `sessionStorage['hoa_pinReset']`, and delete the broken CallMeBot browser fetch (`login.html` line 700).
5. **Unify Legacy `signup.html` / `setpin.html`:**
   - Deprecate `signup.html` (which writes random-ID `customers` docs via `addDoc`) by redirecting `/signup` -> `/login?mode=signup`; migrate any existing legacy random-ID `customers` docs matching a verified user email to `customers/{uid}` on first login or via Admin SDK backfill.
6. **Ordered Scrub & Compromise Containment (No Breakage Window):**
   - **(a)** Deploy backend auth Cloud Functions -> **(b)** Deploy updated `login.html` / `my-account.html` + locked `firestore.rules` (closing unauthenticated `customers` & `pinResets` access immediately) -> **(c)** Take verified Admin SDK backup snapshot -> **(d)** Run one-time Admin SDK scrub script that rotates Firebase Auth password (`crypto.randomBytes(32)`) and revokes refresh tokens (`revokeRefreshTokens`) for unmigrated `firebaseSecret` users (neutralizing any leaked copy of `firebaseSecret` while leaving PIN login + `migrateEmailPasswordLogin` working), moves remaining migration/PIN hashes to `customerAuth/{uid}`, deletes `firebaseSecret` / `pinHash` / `passwordHash` from `customers/{uid}`, and deletes completed/expired `pinResets` -> **(e)** Verify zero remaining `customers` docs hold `firebaseSecret`.

---

## 4. Firestore Security Rules & Index Strategy

- **Live Deployed Status:** **UNKNOWN / PENDING** — owner must export current deployed rules and composite indexes from Firebase Console before any rules deployment.
- **Full Collection Analysis & Proposed Rules/Indexes:** See [FIRESTORE-RULES-DESIGN.md](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/docs/payment-integration/FIRESTORE-RULES-DESIGN.md) for all **12** collections (`products`, `customers`, `orders`, `coupons`, `settings`, `pinResets`, `returnRequests`, `returns`, `wishlists`, `reviews`, `enquiries`, `queries`).
- **Key Rule Enforcement Changes:**
  - `orders`: Create & payment-status transitions become **Admin SDK / Cloud Function only** for online orders; customer read scoped to `resource.data.customerUid == request.auth.uid` (after backfilling `customerUid` on historical orders).
  - `customers`: Strict self read/write (`request.auth.uid == uid`), blocking client edits to `orderCount`, `totalSpent`, `admin`, `firebaseSecret`, `pinHash`, `passwordHash`.
  - `coupons` & `pinResets`: Blocked from non-admin clients entirely (`coupons` validated & incremented server-side).
  - `returnRequests` / `returns`: Merged into `returnRequests` with `uid == request.auth.uid` required on create.
  - `reviews`: Non-admin reads limited to `status == 'approved'`; create validated to `status == 'pending'`.
  - `enquiries`: Public `create` (`status == 'new'`), zero public reads.

---

## 5. Admin Authorization Architecture

### Current Defect
In [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L976-L987), `onAuthStateChanged` checks only `if(user)`. Any customer signed into Firebase Auth who visits `/admin` immediately mounts all dashboard listeners (`orders`, `products`, `customers`, `coupons`, `enquiries`, `pinResets`, `returnRequests`, `reviews`) and exposes all admin action buttons.

### Inventory of Admin-Only Operations (`admin.html`)

| Domain | Operations & Line References | Current Mechanism | Phase 2 Target Handling |
| :--- | :--- | :--- | :--- |
| **Auth Gate** | `doLogin`, `onAuthStateChanged` (`#L960-L987`) | Any signed-in Firebase user | Check `user.getIdTokenResult()` -> require `claims.admin === true`; deny & redirect/sign-out non-admins with `"Unauthorized"`. |
| **Orders & Payments** | `markPaid` (`#L1271`), `saveOrder` offline (`#L1285`), `updateOrder` (`#L1333`), listeners/analytics/export (`#L1025`, `#L1587`, `#L2143`) | Direct Firestore client `addDoc`/`updateDoc` | Online Razorpay payment state written **only by Cloud Functions**. Offline/Cash manual orders + fulfillment edits (`status`, `courier`, `tracking`) protected by `isAdmin()` Firestore rules (or admin Cloud Function) + explicit `manual_admin` audit metadata on `markPaid`. |
| **Products** | `saveProduct` (`#L1475`), `deleteProduct` (`#L1510`), `setAvailability` (`#L1519`), `removeDemoProducts` (`#L1528`) | Direct Firestore client CRUD | Allowed via `isAdmin()` custom-claim-enforced Firestore rules. |
| **Customers** | `saveCustomer` manual (`#L1841`), auto-update in `saveOrder` (`#L1308`), `onSnapshot` (`#L1039`) | Direct Firestore client CRUD | Allowed via `isAdmin()` rules (plus keep manual customer lookup cleanly separated from `uid`-keyed auth profiles). |
| **Coupons** | `saveCoupon` (`#L1754`), `deleteCoupon` (`#L1781`), `onSnapshot` (`#L1047`) | Direct Firestore client CRUD | Allowed via `isAdmin()` rules (`uses` mutated only by server functions). |
| **Settings** | `loadSettings` (`#L1979`), `saveSettings` (`#L1991`) | Direct Firestore client read/write | `isAdmin()` write rule + server-side config reading. |
| **Moderation & Support** | `markResetSent` (`#L1118`), `updateReturnStatus` (`#L1172`), `enquiries` read/delete (`#L1827-L1832`), `reviews` approve/delete (`#L2097-L2102`) | Direct Firestore client CRUD | `isAdmin()` rules; phase out `pinResets` viewer as OTP reset moves server-side; add `queries` admin view if kept. |

### Initial Admin Provisioning & Denial Flow
- **Provisioning (Phase 2A, NOT executed now):**
  1. Owner supplies authorized admin email address(es).
  2. Confirm the admin account already exists in Firebase Auth (`house-of-ansh`) and ideally uses a separate/strong password (with Email Verification / 2FA where supported).
  3. Run a local one-time **Firebase Admin SDK bootstrap script** (using temporary `GOOGLE_APPLICATION_CREDENTIALS` or Firebase CLI login outside Git) calling `admin.auth().setCustomUserClaims(adminUid, { admin: true })` and `admin.auth().revokeRefreshTokens(adminUid)` so the claim takes effect cleanly on next token refresh.
- **Unauthorized Access Handling in `admin.html`:**
  - Inside `onAuthStateChanged(auth, async user => ...)`: call `const tokenRes = await user.getIdTokenResult(true);` and check `if (tokenRes.claims.admin !== true)`.
  - If false: **do NOT attach `onSnapshot` listeners or call `loadSettings()`**, keep `#app` hidden (`display: none`), show an access-denied message on `#login-screen` (or offer Sign Out so an admin can switch out of a customer session), and allow optional server-side audit logging of denied admin login attempts.
  - Even if an attacker tampers with `admin.html` JS in DevTools, Firestore Security Rules (`request.auth.token.admin == true`) and backend Cloud Function claim checks (`context.auth.token.admin === true`) reject every read and write server-side.
