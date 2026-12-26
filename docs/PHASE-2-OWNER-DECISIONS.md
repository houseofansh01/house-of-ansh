# HOUSE OF ANSH — PHASE 2 OWNER DECISIONS & ACTION CHECKLIST

These items require **owner credentials, operational input, or explicit approval** before production rollout or Phase 3 Razorpay implementation can start.

---

## 1. Required Operational Actions (To Activate Phase 2 Backend)

1. **Firebase CLI Authentication & Export Live Rules/Indexes (High Priority)**
   - Install `firebase-tools`, authenticate with the project owner Google account (`firebase login`), and retrieve currently deployed Firestore Security Rules & Indexes from Firebase Console / CLI so live configuration is no longer `UNKNOWN`.
   - Confirm before running `firebase deploy --only firestore:rules,firestore:indexes` using the prepared `firestore.rules` and `firestore.indexes.json`.

2. **Configure Vercel Environment Variables (`house-of-ansh`)**
   - Generate a Firebase Admin service-account private key in Firebase Console and set `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON` (or split `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`), and `ALLOWED_ORIGINS` in Vercel Project Settings (Production & Preview).
   - Never share the private key or JSON file in chat or Git.

3. **Approve & Execute One-Time Admin Provisioning**
   - Confirm `House.of.ansh01@gmail.com` exists in Firebase Auth and run:
     - `node scripts/provision-admin.mjs` (dry run)
     - `node scripts/provision-admin.mjs --confirm-email=House.of.ansh01@gmail.com --execute` (assigns `admin: true` custom claim and revokes old refresh tokens).

4. **Approve & Stage Legacy Data Migration**
   - Back up Firestore first.
   - Run `node scripts/inspect-legacy-data.mjs` (dry run) -> review counts -> run `--execute` (to backfill missing `orders.customerUid`).
   - Decide timing to notify legacy PIN users to reset passwords via **Forgot Password** before running `--execute --scrub-secrets`.

---

## 2. Outstanding Business & Policy Decisions

| Item | Current Phase 2 Code State | Conflict / Question Requiring Owner Confirmation |
| :--- | :--- | :--- |
| **Founder Delivery Eligible PIN Codes** | **Blocked / Awaiting Config** (`FOUNDER_DELIVERY_PIN_CODES` is empty; no PINs invented; UI hides Founder Delivery option when unconfigured). | Provide the exact comma-separated list of approved Kolkata 6-digit PIN codes (e.g., `700001, 700016, ...`) to store in `FOUNDER_DELIVERY_PIN_CODES`. |
| **Made-to-Order Dispatch & Timeline** | Server stores `'Made-to-Order (pending confirmation)'` while in-stock uses `'2–3 business days'`. Customer-facing policy pages were **NOT** modified. | Phase 1 audit identified conflicting Made-to-Order / custom timelines across product pages, shipping policy, and checkout. Confirm standardized MTO and custom order timelines before updating copy across `shipping-policy.html` / PDPs. |
| **Return Window Policy Text (24h vs 48h)** | Historical `returnRequests` and `returns` preserved cleanly in API & Admin; policy pages untouched. | Confirm the authoritative damage/return reporting window (`24 hours` vs `48 hours` with unboxing video) across `return-policy.html` and FAQ before Phase 3. |
| **Legacy `products/*.html` Static Pages** | `scripts/generate-products.mjs` updated to emit `?id=...`; `checkout.html` includes fallback parsing for older `?product=<id>&name=...` URLs. | Confirm whether to regenerate and commit updated `products/*.html` pages after setting Firebase credentials. |
| **Guest Order Tracking Policy** | `index.html` now directs tracking lookups to authenticated `/api/orders/my` or `/login?next=%2Fmy-orders` so addresses/phones cannot be leaked publicly. | Confirm whether guest-only tracking (requiring Order ID + verified Email/Phone OTP with minimal status-only response) should be built later or if authenticated tracking is final. |

---

## 3. Phase 3 (Razorpay) Readiness Checklist

Phase 2 backend foundations (`api/`, Firebase Admin SDK verification, server-authoritative pricing, idempotency, 10-status manual fulfilment, and strict separation of `paymentStatus` from `fulfilmentStatus`) are in place. Phase 3 can safely begin once:
1. Above Vercel Firebase Admin env vars, Firestore rules, and `admin: true` claim are live and verified in Preview/Staging.
2. Owner provides Razorpay account Test Mode keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` for Vercel Env Vars — **never** commit to Git) and approves Made-to-Order + Return policy texts.
