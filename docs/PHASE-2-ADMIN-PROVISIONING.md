# HOUSE OF ANSH — PHASE 2 ADMIN PROVISIONING

**Intended Initial Administrator:** `House.of.ansh01@gmail.com`  
**Authorization Mechanism:** Firebase Authentication custom claim `{ admin: true }` verified server-side on every `/api/admin/*` route and in `admin.html` via `getIdTokenResult(true)`.

---

## 1. Security Design

- There is **no public HTTP endpoint** to grant or elevate admin privileges.
- `customers/{uid}` writes block `admin` in both `api/customers/profile.js` (`403 FORBIDDEN_FIELD`) and `firestore.rules`.
- Checking `user.email === 'House.of.ansh01@gmail.com'` alone is **explicitly rejected** unless `{ admin: true }` is present on the signed Firebase ID token (`lib/server/auth-middleware.js`).
- Provisioning requires running `scripts/provision-admin.mjs` from a trusted operator shell holding Firebase Admin SDK credentials and explicit CLI confirmation flags.

---

## 2. Step-by-Step Owner Provisioning Procedure

### Prerequisites
1. Ensure `House.of.ansh01@gmail.com` already exists in **Firebase Console → Authentication → Users** (sign up or create the user via Email/Password login first if it does not yet exist, and verify its email).
2. Ensure local shell environment has `FIREBASE_PROJECT_ID=house-of-ansh` and Firebase Admin credentials (`FIREBASE_SERVICE_ACCOUNT_JSON` or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`) loaded temporarily in the shell (not committed to Git).

### Step 1 — Dry Run Verification (Read-Only)
Inspect the target Firebase Auth account UID, `emailVerified` status, and existing claims without making any changes:

```bash
node scripts/provision-admin.mjs
```

Expected output confirms `Found Auth UID`, `Email verified`, and ends with `[DRY RUN] No custom claims modified.`

### Step 2 — Owner-Approved Claim Assignment
Once you verify the target UID belongs to the store owner:

```bash
node scripts/provision-admin.mjs --confirm-email=House.of.ansh01@gmail.com --execute
```

What this script performs (`scripts/provision-admin.mjs`):
1. Verifies `--confirm-email` matches `ADMIN_BOOTSTRAP_EMAIL` (`House.of.ansh01@gmail.com`).
2. Assigns `{ ...existingClaims, admin: true }` via `adminAuth.setCustomUserClaims(user.uid, nextClaims)`.
3. Revokes existing refresh tokens (`adminAuth.revokeRefreshTokens(user.uid)`) so stale tokens cannot linger without claims.
4. Appends an `ADMIN_CLAIM_PROVISIONED` audit record to Firestore `adminAuditLogs`.

### Step 3 — Admin Sign-In Refresh
1. Open `/admin`.
2. If previously signed in, click **Switch / Sign Out** and sign back in with Email + Password for `House.of.ansh01@gmail.com`.
3. `admin.html` calls `user.getIdTokenResult(true)`, confirms `claims.admin === true`, and unlocks the Admin Portal.

---

## 3. Current Environment Status
- Live Firebase Admin provisioning has **NOT** been executed against production `house-of-ansh` because Firebase CLI / service-account credentials are not configured in this workspace.
