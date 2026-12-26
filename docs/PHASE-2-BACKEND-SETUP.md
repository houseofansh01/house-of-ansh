# HOUSE OF ANSH — PHASE 2 BACKEND SETUP

**Architecture:** Vercel Serverless Functions (Node.js ESM) + Firebase Admin SDK (`firebase-admin` ^13.0.2) + Cloud Firestore (`house-of-ansh`, Spark billing plan)  
**Note:** Firebase Cloud Functions are NOT used.

---

## 1. Repository Backend Layout

```text
package.json                        # ESM project ("type": "module"), firebase-admin, node --test script
vercel.json                         # Clean URLs, cache headers, Cache-Control: no-store on /api/(.*)
firebase.json                       # Local Firestore rules & indexes mapping (no functions config)
.env.example                        # Safe non-secret template of required environment variables
firestore.rules                     # Prepared least-privilege rules (NOT deployed)
firestore.indexes.json              # Composite indexes needed by orders, returns, reviews (NOT deployed)

lib/server/
  firebase-admin.js                 # Singleton Firebase Admin initializer + test dependency injection
  auth-middleware.js                # CORS, JSON error mapping, Bearer ID-token & admin claim verification
  business-rules.js                 # Shipping (2999/299), Founder Delivery (1499), statuses, COD=false, Coupons=false
  validators.js                     # Strict payload sanitization & financial tamper-ignorance checks
  order-service.js                  # Transaction-safe idempotent order creation, history, offline orders, audit logs

api/
  health.js                         # GET /api/health — public store config & rule status
  orders/
    create.js                       # POST /api/orders/create (withAuth)
    my.js                           # GET /api/orders/my[?id=...] (withAuth)
  customers/
    profile.js                      # GET / PUT /api/customers/profile (withAuth + safe legacy email merge)
  returns/
    index.js                        # GET / POST /api/returns (withAuth; reads returnRequests + returns)
  admin/
    orders/
      index.js                      # GET / POST /api/admin/orders (withAdmin)
      [id].js                       # GET / PATCH /api/admin/orders/:id (withAdmin)
    returns/index.js                # GET / PATCH /api/admin/returns (withAdmin; unified collection handling)
    products/index.js               # GET / POST /api/admin/products (withAdmin)
    products/[id].js                # PATCH / DELETE /api/admin/products/:id (withAdmin)
    customers/index.js              # GET / POST /api/admin/customers (withAdmin)
    settings/index.js               # GET / PUT /api/admin/settings (withAdmin + recent adminAuditLogs)

scripts/
  provision-admin.mjs               # One-time custom claim provisioning CLI (--confirm-email + --execute)
  inspect-legacy-data.mjs           # Legacy migration & optional secret scrub script (dry run default)
```

---

## 2. Request & Security Flow

1. **CORS & Method Validation (`withAuth` / `withAdmin`)**:
   - Reads `ALLOWED_ORIGINS` env var (defaults to `https://www.houseofansh.in`, `https://houseofansh.in`, `https://house-of-ansh.vercel.app`, plus `localhost`/`127.0.0.1` when `VERCEL_ENV !== 'production'`).
   - Enforces `Cache-Control: no-store` on all API responses (paired with `vercel.json`).
2. **Identity Verification**:
   - Extracts `Authorization: Bearer <Firebase ID token>` and verifies signature, expiry, and revocation (`verifyIdToken(token, true)`).
3. **Admin Authorization (`withAdmin`)**:
   - Requires `decoded.admin === true` custom claim. Any customer token—including an account matching the admin email without `{ admin: true }`—receives `403 FORBIDDEN_ADMIN_ONLY`.
4. **Authoritative Order Creation (`POST /api/orders/create`)**:
   - Rejects `paymentMethod: 'COD'` (`400 COD_DISABLED`) and any non-empty `couponCode` (`400 COUPONS_DISABLED`).
   - Validates recipient, phone, email, 6-digit PIN, and canonical `productId` integers (`qty` 1..20).
   - Ignores any client-sent `price`, `unitPrice`, `subtotal`, `discount`, `shippingCharge`, `totalAmount`, `paymentStatus`, or `status`.
   - Fetches each `products/{productId}` from Firestore server-side, verifies existence (`404`) and stock (`409 PRODUCT_OUT_OF_STOCK`), computes subtotal/shipping/total via `calculateServerOrderTotals`, and creates `orders/{id}` atomically inside `db.runTransaction` with `orderIdempotencies/{uid}_{key}`.
5. **Admin Audit Logging (`adminAuditLogs`)**:
   - Records every admin mutation (`ORDER_UPDATED`, `OFFLINE_ORDER_CREATED`, `RETURN_UPDATED`, `PRODUCT_CREATED`, `PRODUCT_UPDATED`, `PRODUCT_DELETED`, `CUSTOMER_CREATED`, `SETTINGS_UPDATED`, `ADMIN_CLAIM_PROVISIONED`) with `adminUid`, `adminEmail`, target collection/ID, and server timestamp.

---

## 3. Local Development Commands

```bash
npm install
npm test
```

Running Vercel functions locally requires `vercel dev` alongside local non-committed `.env.local` Firebase Admin credentials (never commit `.env.local` or JSON keys).
