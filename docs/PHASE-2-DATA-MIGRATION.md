# HOUSE OF ANSH — PHASE 2 DATA MIGRATION & PRESERVATION PLAN

**Status:** Dry-run/migration scripts prepared (`scripts/inspect-legacy-data.mjs`); **ZERO production Firestore records modified or deleted.**

---

## 1. Existing Data Preservation Guarantees

| Legacy Collection / Data | Phase 2 Action | Preservation Guarantee |
| :--- | :--- | :--- |
| `customers` (including docs created by `signup.html` `addDoc` without Auth UID ID) | On Email+Password login, `GET /api/customers/profile` merges legacy profile attributes (`name`, `phone`, `addr1`, `city`, `state`, `pin`, `address`) into `customers/{uid}` and sets `migratedFromDocId` without copying secret fields. | Historical docs preserved; UIDs retained for all existing Firebase Auth accounts. |
| `customers.{uid}.firebaseSecret`, `pinHash`, `passwordHash` | No longer read, written, or copied by any frontend or backend endpoint. Live scrub is deferred until owner verifies backup and runs `--scrub-secrets`. | Existing customers can still recover access safely via Firebase native `sendPasswordResetEmail` on `/login`. |
| `orders` (pre-Phase-2 documents missing `customerUid`, legacy `status` strings, legacy `couponCode`/`discount`) | `normalizeOrderRecord` preserves original `amount`, `discount`, `couponCode`, `paymentStatus`, and `item`. `listCustomerOrders` safely matches legacy unlinked orders (`!data.customerUid`) by email in addition to `customerUid == uid`. | Zero historical orders overwritten; old coupon totals and historical discounts stay exact. |
| `coupons` | Coupon creation/edit UI and checkout validation removed (`COUPONS_ENABLED = false`), `firestore.rules` blocks client writes. | Existing `coupons` documents untouched in Firestore. |
| `returns` vs `returnRequests` | Historical investigation confirmed two separate collections exist (`returns` from earlier customer portal vs `returnRequests` from newer `my-orders.html`/`admin.html`). `/api/returns` and `/api/admin/returns` read and unify **both** collections seamlessly (tagging `sourceCollection`), while all new submissions write to `returnRequests`. | Zero return history lost; no destructive collection merge needed before launch. |
| `pinResets` | Active UI/JS removed; legacy records remain untouched for historical audit (`isAdmin()` read-only in `firestore.rules`). | Preserved without deleting records. |
| Pre-generated `products/*.html` static PDP pages | `scripts/generate-products.mjs` updated to emit canonical `?id=<productId>&product=<name>` Buy Now URLs; `checkout.html` also parses legacy `?product=<productId>&name=<name>` URLs seamlessly until `products/*.html` is regenerated. | Backwards-compatible canonical `productId` lookup. |

---

## 2. Customer Authentication Recovery Flow

Because legacy PIN authentication stored Firebase passwords inside `customers/{uid}.firebaseSecret`, passwords **cannot** be treated as trusted secrets going forward and are no longer surfaced in client JS:
1. `login.html` displays a legacy migration banner explaining that Phone + PIN sign-in has been upgraded to **Email + Password**.
2. Existing customers enter their registered email on `/login` and click **Forgot Password?** to trigger Firebase Auth's official `sendPasswordResetEmail(auth, email)`.
3. After setting a new Email + Password credential, they retain their exact Firebase Auth `uid`, their profile syncs via `GET /api/customers/profile`, and their historical orders load seamlessly via `GET /api/orders/my`.

---

## 3. Staged Execution Runbook (`scripts/inspect-legacy-data.mjs`)

Execute only from a secure operator shell with `FIREBASE_SERVICE_ACCOUNT_JSON` / split Admin credentials set **after taking a Firestore export backup**:

### Step 1 — Read-Only Audit (Default Dry Run)
```bash
node scripts/inspect-legacy-data.mjs
```
Outputs counts for `customers` (and docs carrying `firebaseSecret`/`pinHash`/`passwordHash`), `orders` missing `customerUid`, `coupons`, `returns`, `returnRequests`, and `pinResets`.

### Step 2 — Safe Order UID Backfill
Matches `orders` lacking `customerUid` to their Firebase Auth user by `email` (reversible/non-destructive addition of `customerUid` only):
```bash
node scripts/inspect-legacy-data.mjs --execute
```

### Step 3 — Legacy Secret Scrub (Owner Approval Required After Recovery Notice)
Rotates any exposed Auth passwords backed by `firebaseSecret`, revokes stale refresh tokens, and deletes `firebaseSecret`, `pinHash`, and `passwordHash` from Firestore customer documents while recording `legacySecretScrubbedAt`:
```bash
node scripts/inspect-legacy-data.mjs --execute --scrub-secrets
```
*Note: Only run Step 3 once customers have been notified to use **Forgot Password** (Email reset), since rotating `firebaseSecret`-backed passwords invalidates old PIN-derived Firebase passwords immediately.*
