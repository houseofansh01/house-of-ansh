# House of Ansh — Phase 1.5 Authentication & `firebaseSecret` Remediation Plan

**Date:** December 25, 2026  
**Branch:** `payment-integration` (`b1a9998`, matching `main` and `backup/pre-payment-integration-2026-12-25`)  
**Scope:** Pre-Phase 2 forensic trace and migration design for removing plaintext/exposed Firebase Auth credentials from Firestore. **No code or database data modified in Phase 1.5.**

---

## 1. Exact Inventory of `firebaseSecret` & Coupled Auth Fields

Every occurrence of `firebaseSecret` (and coupled `pinHash` / `passwordHash` / `pinResets`) across the repository:

| Action | File & Lines | Exact Mechanism |
| :--- | :--- | :--- |
| **Generated & Written (Sign-Up)** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L539-L543), `#L875-L883` (`doSignUp`) | Generates 24 random bytes (`48`-char hex string) `firebaseSecret`, creates Firebase Auth account with `(email, firebaseSecret)`, and writes `{ name, email, phone, address, pinHash, passwordHash, firebaseSecret, createdAt }` to `customers/{cred.user.uid}`. |
| **Read Unauthenticated (Phone Login)** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L599-L610) (`checkPhone`) | Before authentication, queries `customers` `where('phone', '==', '+91...')`, reads `cust.email`, `cust.pinHash`, and **`cust.firebaseSecret`** into browser JS variable `currentFirebaseSecret`. |
| **Used to Sign In (PIN Login)** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L628-L638) (`doSignInPin`) | Hashes 6-digit PIN in browser (`SHA-256('+91' + raw + pin + 'hoa2026')`), compares in JS, then signs into Firebase Auth via `signInWithEmailAndPassword(auth, currentPinEmail, currentFirebaseSecret)`. |
| **Read & Cached in `sessionStorage` (Forgot PIN)** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L668-L685) (`sendPinResetCode`) | Re-reads `cust.firebaseSecret` from `customers` if missing, generates 6-digit `resetCode` in browser, stores `{ code, phone, email, uid, firebaseSecret, expires }` in `sessionStorage['hoa_pinReset']`, and writes `resetCode` + metadata to `pinResets/{uid}`. |
| **Read Back During Reset Verification** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L716-L740) (`doVerifyResetCode`) | Reads `firebaseSecret` from `sessionStorage['hoa_pinReset']` or fetches `getDoc(doc(db, 'customers', currentResetUid)).data().firebaseSecret`. |
| **Used to Silent-Login & Overwrite PIN** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L764-L772) (`doSetNewPin`) | Signs into Firebase Auth silently using `currentFirebaseSecret`, writes new `pinHash` to `customers/{uid}`, marks `pinResets/{id}` completed, and clears `hoa_pinReset`. |
| **Read Unauthenticated (Email/Password Login)** | [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L797-L808) (`doSignInEmail`) | Tries `signInWithEmailAndPassword(auth, email, password)`. On `auth/invalid-credential` / `auth/wrong-password`, queries `customers` `where('email', '==', email)` unauthenticated, compares `hashPin(email, password) === cust.passwordHash` in JS, and signs in with **`cust.firebaseSecret`**. |
| **Account Password Update Branch** | [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html#L572-L588) (`changePassword`) | Checks `if (_cust.firebaseSecret && _cust.passwordHash)`. Instead of calling Firebase Auth `updatePassword()`, it **only updates `passwordHash` in Firestore `customers/{uid}`** (leaving `firebaseSecret` as the real Auth password!). |
| **Deleted / Rotated** | **Nowhere** | Never deleted, scrubbed, or rotated anywhere in the codebase. |

---

## 2. How All Three Auth Flows Currently Depend on `firebaseSecret`

### A. Unified Account Divergence (Critical Discovery)
For every user registered via `login.html` (`doSignUp`):
- Their **Firebase Authentication password** on Google's servers is NOT what they typed as their password—it is the random **`firebaseSecret`** stored in Firestore `customers/{uid}`.
- Their typed password is stored only as `passwordHash` (`SHA-256(email + password + 'hoa2026')`) in Firestore.
- Their 6-digit PIN is stored only as `pinHash` (`SHA-256(phone + pin + 'hoa2026')`) in Firestore.

### B. Legacy Account Divergence (`signup.html` & `setpin.html`)
- [signup.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/signup.html#L199-L210) creates standard Firebase Email+Password accounts **without `firebaseSecret`**, and creates customer records with `addDoc` (random doc ID, not `user.uid`).
- [setpin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/setpin.html#L170-L171) sets the actual Firebase Auth password via `confirmPasswordReset(auth, oobCode, SHA-256(email + pin + 'hoa2026'))` (no `firebaseSecret`).
- Meanwhile, calling "Forgot password?" (`sendPasswordResetEmail` in `login.html` line 832) on a unified account replaces their `firebaseSecret` inside Firebase Auth with a user-chosen password, while leaving the stale `firebaseSecret` and `passwordHash` in `customers/{uid}` (so Phone+PIN login stops working with `wrong-password` or uses the stale `firebaseSecret`!).

### C. Reset Flows
- **Forgot PIN (`login.html` lines 664–779):** **Completely depends on `firebaseSecret`** to sign the customer into Firebase Auth without knowing their old PIN or password. It also generates the OTP in the browser, exposes it in `pinResets/{uid}` and `sessionStorage`, and sends a broken `no-cors` GET request with `apikey=CALLMEBOT_KEY` ([login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L700)).
- **Forgot Password (`login.html` lines 828–837):** Uses native Firebase `sendPasswordResetEmail(auth, email)` (independent of `firebaseSecret`), which works but silently breaks `firebaseSecret`-based PIN sign-in afterward.

---

## 3. Target Secure Authentication Architecture (Firebase Auth + Cloud Functions)

To eliminate plaintext credential exposure while keeping **both** Email+Password and Phone+6-digit PIN UX:

1. **Standardize New Sign-Ups on Real Firebase Auth Credentials:**
   - `doSignUp` calls `createUserWithEmailAndPassword(auth, email, userTypedPassword)` directly (never generate or store `firebaseSecret` or `passwordHash`).
   - Optionally call an authenticated Cloud Function `setCustomerPin({ phone, pin })` to hash the 6-digit PIN server-side (per-user random salt + `scrypt` / `PBKDF2`, stored in a server-only collection e.g. `customerAuth/{uid}` or admin-only fields — **never readable by any client**).
2. **Server-Mediated Phone + PIN Login (`verifyPinLogin` Cloud Function):**
   - Browser sends `{ phone, pin }` over HTTPS to Cloud Function `verifyPinLogin`.
   - Function enforces **per-phone & IP rate limiting / temporary lockout** (e.g., max 5 failed attempts in 15 minutes).
   - Looks up `customers` / `customerAuth` via **Firebase Admin SDK** (`customers` stays locked to `isOwner(uid)` in `firestore.rules`), verifies PIN hash (supports both legacy `SHA-256(phone + pin + 'hoa2026')` and new salted `scrypt` hashes).
   - Mints a short-lived **Firebase Custom Token** via `admin.auth().createCustomToken(uid)` and returns `{ customToken }` (never returning any secret or password).
   - Browser calls `signInWithCustomToken(auth, customToken)`. User receives the **exact same `uid`** as Email+Password login!
   - Wait: Notice an architectural bonus: **with `createCustomToken(uid)`, Phone+PIN login NEVER touches or depends on the user's Firebase Auth password!** That means Forgot Password / `updatePassword` and Phone+PIN work completely independently without ever breaking each other!
3. **Secure Password Updates (`my-account.html`):**
   - Always use native Firebase Auth `reauthenticateWithCredential` + `updatePassword(user, newPw)` and `sendPasswordResetEmail(auth, email)`. Remove `passwordHash` branching completely.
4. **Secure PIN Reset Flow:**
   - Replace browser-generated `resetCode` and client-written `pinResets` with either:
     - **Option 1 (Automated):** Firebase Phone Authentication (SMS OTP via `RecaptchaVerifier`) or authenticated email verification link + `setCustomerPin` Cloud Function; OR
     - **Option 2 (If retaining admin-assisted WhatsApp PIN reset):** `requestPinReset({ phone })` Cloud Function generates a cryptographically random 6-digit code (`crypto.randomInt`), stores only `resetCodeHash` + `expiresAt (15 min)` + `attempts: 0` in server-only `pinResets/{uid}` (admin sees code only in restricted Admin view or server notification if manual dispatch is kept, never browser customer queries), and `verifyPinResetAndSetPin({ phone, code, newPin })` verifies server-side and updates `pinHash` via Admin SDK. Never store anything in `sessionStorage`, never use CallMeBot GET URLs.
5. **Deprecate Legacy Pages:**
   - Redirect `/signup` -> `/login?mode=signup` (stopping random-ID `customers` creation in `signup.html`).
   - Retire `/setpin` after migrating reset links to standard Firebase password reset / new PIN flow.

---

## 4. Zero-Loss Migration Strategy for Existing Users

Existing customers must keep **their exact `user.uid`**, **saved profile (`customers/{uid}`)**, **wishlists (`wishlists/{uid}`)**, **queries/returns**, and **complete order history** (`orders` backfilled with `customerUid`).

### Handling Each Existing User Type Seamlessly

| User Segment | Current State | Migration Behaviour (Zero Data Loss, Same `uid`) |
| :--- | :--- | :--- |
| **Unified Users logging in with Phone + PIN** | Have `pinHash` (`SHA-256`) in `customers/{uid}` | Server Cloud Function `verifyPinLogin` checks legacy `pinHash` (and seamlessly upgrades it to per-user salted `scrypt` on first successful login!) -> mints `createCustomToken(uid)`. Works immediately **with zero disruption even after `firebaseSecret` is deleted and rotated**! |
| **Unified Users logging in with Email + Password** | Real Firebase Auth password is old `firebaseSecret`; real password hash is `passwordHash` in `customers/{uid}` | Browser tries `signInWithEmailAndPassword(auth, email, password)`. If Firebase Auth returns `auth/invalid-credential`, browser calls Cloud Function `migrateEmailPasswordLogin({ email, password })`. Server verifies `SHA-256(email + password + 'hoa2026') === customer.passwordHash` (with rate-limiting). On match, server calls `admin.auth().updateUser(uid, { password })`, deletes `passwordHash` + `firebaseSecret`, sets `authMigrated: true`, and tells client to retry `signInWithEmailAndPassword(auth, email, password)`. **Same `uid`, transparent UX!** |
| **Legacy Users (`signup.html` / `setpin.html` / post-reset)** | Password is already natively inside Firebase Auth; `signup.html` docs may have random ID instead of `uid` | `signInWithEmailAndPassword` works directly. Phase 2 login/account hook checks if `customers/{user.uid}` is missing and merges/migrates any legacy `customers` doc matching their verified `email` to `customers/{user.uid}`! |
| **Users who forgot PIN / Password** | Either reset flow | Native Firebase `sendPasswordResetEmail` resets their Firebase Auth password (same `uid`); Phone+PIN reset runs via new server-verified reset flow. |

---

## 5. Plan to Securely Scrub & Invalidate Exposed `firebaseSecret` Data in Firestore

Because `customers` and `pinResets` may have been readable before Phase 2 rules are applied, **treat all previously stored `firebaseSecret` values as potentially compromised**, not merely strings to erase:

### Ordered Cutover Sequence (No Window of Breakage)

1. **Step 1 — Deploy Backend Auth Functions (`verifyPinLogin`, `migrateEmailPasswordLogin`, `setCustomerPin`, `trackOrder`, etc.):**
   - Deployed first while existing frontend continues working briefly.
2. **Step 2 — Deploy Updated Frontend (`login.html`, `my-account.html`, `checkout.html`, `admin.html`) & Enforce Strict `firestore.rules`:**
   - Updated `login.html` / `my-account.html` stop reading or writing `firebaseSecret`, `passwordHash`, or `pinResets` directly from the browser.
   - Deployed `firestore.rules` immediately **blocks all unauthenticated `read`/`list` on `customers` and `pinResets`** and blocks client writes to sensitive auth fields. Active leakage stops at this exact moment.
3. **Step 3 — Run Controlled One-Time Admin SDK Scrub & Credential Rotation Script (after creating verified pre-migration export):**
   - Iterate all documents in `customers`:
     - Where `firebaseSecret` is present:
       1. Look up Firebase Auth user by `uid` (`admin.auth().getUser(uid)`).
       2. **Rotate & invalidate the leaked `firebaseSecret` in Firebase Auth** by calling `admin.auth().updateUser(uid, { password: crypto.randomBytes(32).toString('hex') })` (unless the user already migrated their password to a real one via `authMigrated == true` or `reset`, which can be skipped or verified) AND call `admin.auth().revokeRefreshTokens(uid)`. This guarantees that anyone who previously copied `firebaseSecret` from Firestore can **never** sign in with `signInWithEmailAndPassword(auth, email, oldFirebaseSecret)` again!
       3. Move `pinHash` into server-only `customerAuth/{uid}` (optional strict separation so even the owner cannot read raw hashes) OR strip `firebaseSecret` cleanly from `customers/{uid}` using `FieldValue.delete()`.
       4. Preserve `passwordHash` ONLY until that user logs in via `migrateEmailPasswordLogin` (or optionally give them an inline notice / prompt), OR keep `passwordHash` temporarily in **server-only `customerAuth/{uid}`** (deleted completely from `customers/{uid}`!) so `customers/{uid}` contains **zero password hashes or secrets** immediately after Step 3!
          - *Recommended:* Move `passwordHash` and `pinHash` out of `customers/{uid}` into server-only `customerAuth/{uid}` during the scrub, and delete both `firebaseSecret` and `passwordHash`/`pinHash` from `customers/{uid}`. When a legacy unified user next logs in with Email+Password, `migrateEmailPasswordLogin` reads `customerAuth/{uid}`, updates Firebase Auth to their real password, and deletes `customerAuth/{uid}.passwordHash`.
   - Iterate all documents in `pinResets`:
     - Purge/delete all completed/expired `pinResets` documents (removing stored plaintext `resetCode` and any metadata), or hash active unexpired codes and remove plaintext fields.
4. **Step 4 — Post-Scrub Verification Audit:**
   - Run an Admin SDK verification query confirming **0 documents** in `customers` contain `firebaseSecret`, **0 documents** contain plaintext `passwordHash`/`pinHash` if moved to `customerAuth`, and **0 unhashed reset codes** remain in `pinResets`.
   - Verify test logins for: (a) unified Phone+PIN user, (b) unified Email+Password user (`migrateEmailPasswordLogin`), (c) legacy `signup.html` user, and (d) fresh signup user—confirming preserved `uid` and order visibility in `my-orders.html`.
