# HOUSE OF ANSH — PHASE 2 FIRESTORE RULES & INDEXES

**Firebase Project:** `house-of-ansh` (Spark plan)  
**Deployed Production Status:** **UNKNOWN** (Firebase CLI is not installed or authenticated locally; live production rules and indexes were NOT retrieved and have NOT been modified.)  
**Local Prepared Files (Not Deployed):** `firestore.rules`, `firestore.indexes.json`, `firebase.json`

---

## 1. Local Firebase CLI Investigation Result

Verification checks performed locally:
- `where.exe firebase` / `Get-Command firebase`: Not installed.
- `%USERPROFILE%\.config\configstore\firebase-tools.json`: Not present (no authenticated account).
- Because Firebase access is missing, no production Firestore rules or indexes could be exported or deployed. **Do not assume deployed production rules match these proposed rules until verified in Firebase Console or via authenticated Firebase CLI.**

Commands to inspect live deployed rules & indexes once Firebase CLI (`npm install -g firebase-tools`) is installed and logged in:

```bash
firebase login
firebase use house-of-ansh
firebase firestore:indexes
# Export / compare deployed rules in Firebase Console -> Firestore Database -> Rules
```

---

## 2. Collection Access Matrix (`firestore.rules`)

| Collection | Client Read | Client Write | Backend Admin SDK (`api/*`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `products/{productId}` | Public (`true`) | Admin claim (`isAdmin()`) only | Admin CRUD + checkout price/stock lookup | Frontend catalogue & `checkout.html` preview read |
| `settings/{settingId}` | Public (`true`) | Admin claim (`isAdmin()`) only | `GET`/`PUT /api/admin/settings` | Non-sensitive display config only |
| `customers/{uid}` | Owner (`isOwner(uid)`) or `isAdmin()` | Owner create/update (strictly blocking `firebaseSecret`, `passwordHash`, `pinHash`, `orderCount`, `totalSpent`, `admin`); delete `isAdmin()` | Full profile sync + legacy merge (`api/customers/profile.js`) | Enforces zero secret storage and blocks self-promotion |
| `orders/{orderId}` | `isAdmin()` or `resource.data.customerUid == request.auth.uid` | **DENIED (`false`)** | **Exclusive writer** (`api/orders/create`, `api/admin/orders/*`) | Eliminates client-side order tampering & public enumeration |
| `coupons/{couponId}` | `isAdmin()` only | **DENIED (`false`)** | Preserved untouched in Phase 2 | Disabled in Phase 2 while retaining legacy data |
| `pinResets/{resetId}` | `isAdmin()` only | **DENIED (`false`)** | Preserved read-only for audit | Active PIN-reset flow retired in Phase 2 |
| `orderIdempotencies/{keyId}` | **DENIED (`false`)** | **DENIED (`false`)** | Transaction lock inside `createServerOrder` | Prevents duplicate order submissions |
| `adminAuditLogs/{logId}` | `isAdmin()` only | **DENIED (`false`)** | Written exclusively by `writeAuditLog` & provisioning CLI | Immutable server-side audit trail |
| `wishlists/{uid}` | Owner (`isOwner(uid)`) | Owner (`isOwner(uid)`) | — | UID-scoped customer wishlist sync |
| `returnRequests/{reqId}` | `isAdmin()` or `resource.data.uid == request.auth.uid` | Owner `create` (`uid == request.auth.uid && status == 'pending'`); `update`/`delete` `isAdmin()` | `GET`/`POST /api/returns` & `GET`/`PATCH /api/admin/returns` | Primary collection for new return/exchange requests |
| `returns/{retId}` | `isAdmin()` or `resource.data.uid == request.auth.uid` | `isAdmin()` | Unified read + admin status update in `/api/returns` & `/api/admin/returns` | Historical legacy collection preserved intact |
| `queries/{qryId}` | `isAdmin()` or `resource.data.uid == request.auth.uid` | Owner create (blocks `adminReply`); update/delete `isAdmin()` | — | Preserves `my-account.html` Ask Us thread |
| `reviews/{revId}` | `isAdmin()` or `resource.data.status == 'approved'` | Public `create` only with `status == 'pending'`, string `name`/`text`, numeric `rating` `1..5`; `update`/`delete` `isAdmin()` | — | Used by product review submission and admin moderation |
| `enquiries/{enqId}` | `isAdmin()` | Public `create` with `status == 'new'`; update/delete `isAdmin()` | — | Used by contact form & admin Enquiries tab |
| `/{document=**}` | **DENIED (`false`)** | **DENIED (`false`)** | Bypassed only on verified Vercel server | Default-deny catch-all |

---

## 3. Composite Indexes (`firestore.indexes.json`)

Prepared local composite index definitions:
1. `orders`: `customerUid` (`ASCENDING`), `createdAt` (`DESCENDING`) — customer order listing & sorted lookup.
2. `orders`: `email` (`ASCENDING`), `createdAt` (`DESCENDING`) — legacy pre-Phase-2 customer order fallback queries.
3. `returnRequests`: `uid` (`ASCENDING`), `createdAt` (`DESCENDING`) — customer return history.
4. `reviews`: `product` (`ASCENDING`), `status` (`ASCENDING`) — PDP approved review queries.

**Deployment Hold:** Do **NOT** run `firebase deploy --only firestore` until:
1. Live production rules/indexes are backed up.
2. Admin custom claim (`admin: true`) is assigned to `House.of.ansh01@gmail.com`.
3. `orders.customerUid` backfill migration (`scripts/inspect-legacy-data.mjs --execute`) has been executed or customer order history reads through `/api/orders/my`.
