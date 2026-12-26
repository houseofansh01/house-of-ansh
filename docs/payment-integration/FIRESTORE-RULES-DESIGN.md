# House of Ansh — Phase 1.5 Firestore Security Rules & Index Design

**Date:** December 25, 2026  
**Branch:** `payment-integration` (`b1a9998`, matching `main` and `backup/pre-payment-integration-2026-12-25`)  
**Scope:** Pre-Phase 2 architecture & security preparation. **No Firestore rules or indexes have been deployed or modified.**

---

## 1. Live Configuration Verification Status

| Component | Repository Status | Live Firebase Console Status |
| :--- | :--- | :--- |
| `firestore.rules` | **Missing from repository** (`firebase.json` has no `"firestore"` block) | **UNKNOWN — PENDING user export from Firebase Console** |
| `firestore.indexes.json` | **Missing from repository** | **UNKNOWN — PENDING user verification from Firebase Console** |

> **Important Epistemic Boundary:** The absence of `firestore.rules` in Git does **not** prove whether deployed rules in Firebase Console are open or locked down. All deployed-rule checks remain marked **UNKNOWN / PENDING** until exported from Firebase Console. Below is an exhaustive inventory of what the **current client codebase attempts to do**, which reveals which client operations break or expose data under least-privilege rules.

---

## 2. Complete Inventory of Discovered Firestore Collections & Operations

All **12** Firestore collections referenced in client HTML/JS and build scripts:

| Collection | Discovered Client & Script Operations (File + Lines) | Current Classification in App | Target Phase 2 Classification | Insecure Client Dependency / Issue |
| :--- | :--- | :--- | :--- | :--- |
| **`products`** | • Read all / single doc / by `categories` / by `name` ([forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L681-L690), [forhim.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forhim.html#L667-L676), [virasat.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/virasat.html#L633-L642), [catalogue.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/catalogue.html#L338-L345), [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L790-L795), [wishlist.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/wishlist.html#L309), [search.js](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/search.js#L106), [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs#L105))<br>• Admin CRUD ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1032), `#L1498-L1537`) | Public read; Admin write (no claim check) | **Public Read**; **Admin-only Write** (verified `admin == true` custom claim) | Currently `admin.html` only checks `if(user)`. Without strict rules + custom claim, any signed-in customer could overwrite product prices! |
| **`customers`** | • **Unauthenticated query** by `phone` or `email` & read `customers/{uid}` ([login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L599), `#L670`, `#L738`, `#L799`, `#L868`)<br>• Read/write own profile ([checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L323), `#L574`; [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html#L423), `#L550`, `#L581`; [profile-menu.js](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/profile-menu.js#L61); [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L560), `#L879`)<br>• Query by `email` ([my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html#L239))<br>• Random-ID `addDoc` ([signup.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/signup.html#L205))<br>• Admin list/create/update ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1039), `#L1308-L1312`, `#L1847-L1850`) | **Public / unauthenticated read** (`login.html` relies on it!); Customer self-write; Admin read/write | **Authenticated Customer Read/Write** (strictly own `customers/{uid}`, bounded fields — never `orderCount`/`totalSpent` or auth secrets); **Admin Read/Write** | **CRITICAL:** `login.html` queries `customers` before sign-in and reads PII + `firebaseSecret` + hashes. Locking `customers` breaks current `login.html` unless Auth is migrated to Cloud Functions first. `signup.html` uses random doc IDs instead of `uid`. |
| **`orders`** | • **Unauthenticated read** by doc ID or `tracking` ([index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html#L1492-L1495))<br>• Customer create (`addDoc` with client prices/totals/`unpaid`) ([checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L549))<br>• Customer read `where('email','==',email)` ([my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html#L251))<br>• Admin list, create offline orders, update status/`paymentStatus` ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1025), `#L1273`, `#L1305`, `#L1346`, `#L1587`) | Unauth tracking read; Customer create & email-filtered read; Admin read/write | **Server-only Create & Payment-State Update** (via Admin SDK for Razorpay checkout & webhooks); **Authenticated Customer Read** (`resource.data.customerUid == request.auth.uid`); **Admin Read & Fulfillment Update** (status/courier/tracking, offline orders; no client Razorpay `paid` spoofing) | **CRITICAL:** Client currently writes `amount`, `discount`, `deliveryCharge`, `totalAmount`, `paymentStatus`, and omits `customerUid`. Unauth `doTrack()` in `index.html` requires public read of `orders` (PII leak risk) unless replaced by a sanitized tracking Cloud Function! |
| **`coupons`** | • Customer query `where('code','==',code)` & **`updateDoc({ uses: increment(1) })`** ([checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L494), `#L598`)<br>• Admin CRUD ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1047), `#L1696`, `#L1769-L1784`) | Authenticated read & **customer client update**; Admin CRUD | **Server-only Validation & Usage Increment** (or strictly read-only for signed-in users if previewed, better validated via server preview endpoint); **Admin CRUD** | Client directly writes `uses: increment(1)` to `coupons/{id}`; permissive update rules would let customers modify `value`, `status`, or `minOrder`. |
| **`settings`** | • Public/customer read ([checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L394))<br>• Admin read/write ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1981-L2003)) | Public / Authenticated read; Admin write | **Public Read** (delivery thresholds/fees needed for UI display); **Admin-only Write** | Without admin claim check, any authenticated user could lower `deliveryCharge` or `freeDeliveryAbove`. |
| **`pinResets`** | • **Unauthenticated write & query** of active `resetCode` ([login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L685), `#L727`, `#L771`)<br>• Admin read & mark `sent` ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1067), `#L1120`) | **Public unauthenticated read/write**; Admin read/update | **Server-only Operation (Deprecate/Admin SDK only)** — NO client reads or writes | **CRITICAL:** If live rules allow unauthenticated reads/writes on `pinResets`, anyone can read another user's 6-digit reset code or forge reset docs. |
| **`returnRequests`** | • Customer create without `uid` ([my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html#L351))<br>• Admin read & update status ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1077), `#L1174`) | Customer create; Admin read/update | **Customer Create & Read Own** (must require `uid == request.auth.uid`, initial `status == 'pending'`); **Admin Read/Update** | Currently omits `uid` on creation, preventing strict UID-based read rules in `my-orders.html`. |
| **`returns`** | • Customer create & read `where('uid','==',uid)` ([my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html#L447), `#L499`) | Authenticated customer read/create own | **Deprecate / Merge into `returnRequests`** (temporary: Customer Read/Create Own `uid == request.auth.uid`; Admin Read/Update) | Completely invisible to `admin.html` (`admin.html` listens only to `returnRequests`). Needs unification in Phase 2. |
| **`wishlists`** *(named `wishlists`, not `wishlist`)* | • Customer read/write `wishlists/{user.uid}` ([forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L715-L725), [forhim.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forhim.html#L701-L711), [virasat.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/virasat.html#L667-L677), [wishlist.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/wishlist.html#L360-L365)) | Authenticated owner read/write | **Authenticated Customer Read/Write Own** (`wishlists/{uid}` where `request.auth.uid == uid`) | Safe pattern structurally; rules must confirm owner-only access (`request.auth.uid == uid`). |
| **`reviews`** | • Public read `where('status','==','approved')` ([index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html#L1110), [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L843))<br>• Visitor/customer create `status: 'pending'` ([index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html#L1090), [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L950))<br>• Admin read/approve/delete ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L2014-L2102)) | Public read/create; Admin moderate | **Public Read (`approved` only) + Validated Create (`status == 'pending'`, required types/lengths)**; **Admin Read All / Update / Delete** | Restrict `allow read` for non-admins to `resource.data.status == 'approved'` (prevents reading unmoderated reviews) and force `request.resource.data.status == 'pending'` on create. |
| **`enquiries`** | • Public/visitor create `status: 'new'` ([index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html#L1537))<br>• Admin read/mark read/delete ([admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L1053), `#L1827-L1832`) | Public create; Admin read/update/delete | **Public Validated Create** (`status == 'new'`, string bounds); **Admin-only Read / Update / Delete** | Contains visitor phone/email/messages; public/customers must NEVER read `enquiries`. |
| **`queries`** | • Customer create & read `where('uid','==',uid)` ([my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html#L469), `#L521`) | Authenticated customer read/create own | **Authenticated Customer Create & Read Own** (`uid == request.auth.uid`, no `adminReply` on create); **Admin Read/Update (`adminReply`)** | Also lacks an admin view in `admin.html` right now. Rules must block customers from writing `adminReply`. |

---

## 3. Proposed Firestore Security Rules Design (Target Phase 2 Architecture)

> **Prerequisite Dependency:** Deploying these locked-down rules **simultaneously** requires migrating:
> 1. `login.html` pre-login `customers` / `pinResets` queries -> Cloud Functions (`AUTH-REMEDIATION-PLAN.md`)
> 2. `checkout.html` order creation & coupon increment -> Cloud Functions (`createRazorpayOrder`, `verifyRazorpayPayment`)
> 3. `index.html` public order tracking (`doTrack`) -> sanitized Cloud Function `trackOrder` (returning only status/item/courier/tracking, stripping customer PII!)
> 4. `admin.html` authentication -> Firebase Auth Custom Claim `request.auth.token.admin == true`

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // ── Helper Functions ──
    function isSignedIn() {
      return request.auth != null;
    }

    function isAdmin() {
      return isSignedIn() && request.auth.token.admin == true;
    }

    function isOwner(uid) {
      return isSignedIn() && request.auth.uid == uid;
    }

    // Default deny for everything not explicitly matched
    match /{document=**} {
      allow read, write: if false;
    }

    // ── Products: public storefront catalog, admin-only mutations ──
    match /products/{productId} {
      allow read: if true;
      allow write: if isAdmin();
    }

    // ── Settings: public store config (shipping thresholds), admin-only mutations ──
    match /settings/{settingId} {
      allow read: if true;
      allow write: if isAdmin();
    }

    // ── Customers: strict self-access (no public query, no auth secrets) ──
    match /customers/{uid} {
      allow read: if isOwner(uid) || isAdmin();
      allow create: if isOwner(uid)
        && !('firebaseSecret' in request.resource.data)
        && !('orderCount' in request.resource.data)
        && !('totalSpent' in request.resource.data)
        && !('admin' in request.resource.data);
      allow update: if (isOwner(uid)
          && !request.resource.data.diff(resource.data).affectedKeys()
              .hasAny(['firebaseSecret', 'passwordHash', 'pinHash', 'orderCount', 'totalSpent', 'admin']))
        || isAdmin();
      allow delete: if isAdmin();
    }

    // ── Orders: server-only creation & Razorpay payment state; owner/admin read ──
    match /orders/{orderId} {
      // Customer reads only their own orders (requires customerUid on order docs)
      allow get, list: if isAdmin()
        || (isSignedIn() && resource.data.customerUid == request.auth.uid);

      // Online Razorpay orders created/paid ONLY via Admin SDK (Cloud Functions).
      // Admin may create manual offline orders or update fulfillment fields (status, courier, tracking).
      allow create, update: if isAdmin();
      allow delete: if false; // Preserve financial audit log
    }

    // ── Coupons: server-only reads/writes (or read-only for signed-in if client preview retained) ──
    match /coupons/{couponId} {
      // Recommended: validate coupons via server Cloud Function so inactive/private codes cannot be enumerated.
      allow read, write: if isAdmin();
    }

    // ── PIN Resets: server-only via Cloud Functions (never client-accessible) ──
    match /pinResets/{resetId} {
      allow read: if isAdmin();
      allow write: if false; // Managed exclusively by Admin SDK Cloud Functions
    }

    // ── Wishlists: owner-only document keyed by auth UID ──
    match /wishlists/{uid} {
      allow read, write: if isOwner(uid);
    }

    // ── Return Requests (unified): customer creates/reads own, admin manages lifecycle ──
    match /returnRequests/{reqId} {
      allow read: if isAdmin() || (isSignedIn() && resource.data.uid == request.auth.uid);
      allow create: if isSignedIn()
        && request.resource.data.uid == request.auth.uid
        && request.resource.data.status == 'pending';
      allow update, delete: if isAdmin();
    }

    // ── Legacy Returns collection (freeze / phase out into returnRequests) ──
    match /returns/{retId} {
      allow read: if isAdmin() || (isSignedIn() && resource.data.uid == request.auth.uid);
      allow create: if isSignedIn()
        && request.resource.data.uid == request.auth.uid
        && request.resource.data.status == 'pending';
      allow update, delete: if isAdmin();
    }

    // ── Customer Queries: owner creates/reads own, admin replies ──
    match /queries/{qryId} {
      allow read: if isAdmin() || (isSignedIn() && resource.data.uid == request.auth.uid);
      allow create: if isSignedIn()
        && request.resource.data.uid == request.auth.uid
        && !('adminReply' in request.resource.data);
      allow update, delete: if isAdmin();
    }

    // ── Reviews: public read of approved only; validated pending submit; admin moderation ──
    match /reviews/{revId} {
      allow read: if isAdmin() || resource.data.status == 'approved';
      allow create: if request.resource.data.status == 'pending'
        && request.resource.data.name is string
        && request.resource.data.text is string
        && request.resource.data.rating is number
        && request.resource.data.rating >= 1
        && request.resource.data.rating <= 5;
      allow update, delete: if isAdmin();
    }

    // ── Enquiries: public submit only (no public read); admin management ──
    match /enquiries/{enqId} {
      allow read, update, delete: if isAdmin();
      allow create: if request.resource.data.status == 'new';
    }
  }
}
```

### Important Transition Considerations for Existing Orders
- Existing historical orders created before Phase 2 lack `customerUid` (they only store `email`).
- Before enabling strict `resource.data.customerUid == request.auth.uid` on `orders`, Phase 2 should run a **one-time Admin SDK backfill** matching existing orders by `email` (matching verified Firebase Auth emails) to populate `customerUid`, OR during transition temporarily permit `resource.data.customerUid == request.auth.uid || (request.auth.token.email_verified == true && resource.data.email == request.auth.token.email)` while fixing `my-orders.html` to query by `customerUid`.

---

## 4. Required Firestore Composite Indexes (`firestore.indexes.json`)

Every multi-field query (`where` + `orderBy` on different fields, or multiple filters with ordering) needs a composite index. Single-field queries (`where` only, or `orderBy` only) use Firestore's automatic single-field indexes.

| Collection | Query Origin | Query Fields & Direction | Status |
| :--- | :--- | :--- | :--- |
| **`orders`** | [my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html#L251) (Current) | `email` (`ASC`) + `createdAt` (`DESC`) | Required currently (verify in Firebase Console whether manually created) |
| **`orders`** | `my-orders.html` (Phase 2 Target) | `customerUid` (`ASC`) + `createdAt` (`DESC`) | **New composite index required** once orders store `customerUid` |
| **`returns`** | `my-account.html` (Target if `orderBy` added) | `uid` (`ASC`) + `createdAt` (`DESC`) | Optional (currently sorts client-side at line 451) |
| **`returnRequests`** | `my-orders.html` / Unified Account (Phase 2) | `uid` (`ASC`) + `createdAt` (`DESC`) | **Recommended** for unified return history query |
| **`queries`** | `my-account.html` (Target if `orderBy` added) | `uid` (`ASC`) + `createdAt` (`DESC`) | Optional (currently sorts client-side at line 473) |
| **`reviews`** | [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L843) | `product` (`ASC`) + `status` (`ASC`) | Recommended (or `product ASC + status ASC + createdAt DESC` if sorted) |

Proposed `firestore.indexes.json` baseline for Phase 2:

```json
{
  "indexes": [
    {
      "collectionGroup": "orders",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "customerUid", "order": "ASCENDING" },
        { "fieldPath": "createdAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "orders",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "email", "order": "ASCENDING" },
        { "fieldPath": "createdAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "returnRequests",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "uid", "order": "ASCENDING" },
        { "fieldPath": "createdAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "reviews",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "product", "order": "ASCENDING" },
        { "fieldPath": "status", "order": "ASCENDING" }
      ]
    }
  ],
  "fieldOverrides": []
}
```
