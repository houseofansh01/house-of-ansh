# Phase 1.5 — Owner Decisions & Prerequisites Checklist

**Project:** House of Ansh (`houseofansh01/house-of-ansh`)  
**Branch:** `payment-integration` (`b1a9998`)  
**Date:** December 25, 2026  

Phase 2 implementation **cannot safely start** until the items below are confirmed or supplied by the project owner. *(Never paste secret keys such as Razorpay Key Secret or Webhook Secret in chat — those will be configured directly in Firebase Secret Manager / Vercel Env during Phase 2/3.)*

---

## Checklist of Required Decisions & Information

- [ ] **1. Firebase Billing Plan Confirmation:** Is project `house-of-ansh` on the **Blaze (Pay-as-you-go)** plan (or ready to upgrade)?
  - *Default recommendation:* Upgrade/confirm **Blaze** so Firebase Cloud Functions Gen 2 (`asia-south1`) can be used.
  - *If NO Blaze:* Confirm fallback to **Option B (Vercel Serverless Functions)**.

- [ ] **2. Deployed Firestore Security Rules:** Please paste/export the current live rules from **Firebase Console -> Firestore Database -> Rules** so we do not break any live edge case during Phase 2 cutover.

- [ ] **3. Deployed Firestore Composite Indexes:** Confirm whether any composite indexes currently exist under **Firebase Console -> Firestore Database -> Indexes** (particularly on `orders`: `email + createdAt`).

- [ ] **4. Backend Architecture Approval:** Approve **Option A — Firebase Cloud Functions Gen 2 (`asia-south1`) with Firebase Admin SDK** as the primary payment & auth backend.

- [ ] **5. Free Shipping Threshold & Standard Fee Approval:** Confirm the authoritative storewide values (resolving the current `₹2,999 / ₹299` vs `₹5,000 / ₹300` conflict):
  - Proposed: Free shipping at **`₹2,999`**, standard shipping fee **`₹299`**.

- [ ] **6. Coupon & Threshold Calculation Rules:**
  - Confirm free-shipping threshold is evaluated **after coupon discount** (e.g., ₹3,100 item minus ₹300 coupon = ₹2,800 -> shipping applies).
  - Confirm whether coupon `minOrder` checks **original subtotal** (pre-discount).
  - Confirm whether coupons can ever reduce shipping or Founder Delivery charges (proposed: **No, subtotal only**), and whether `made-to-order` items accept coupons.

- [ ] **7. Founder Delivery (`₹1,499`) Eligibility & Fee:**
  - Confirm fee remains **`₹1,499`**.
  - Supply the **exact list or prefix range of approved Kolkata PIN codes** (e.g., specific `700xxx` codes).
  - Confirm whether selecting Founder Delivery **replaces** standard courier fee (`₹299` waived on orders < ₹2,999) or stacks on top of it.

- [ ] **8. Cash on Delivery (COD) Confirmation:** Confirm COD remains **permanently disabled (`false`)** at checkout (and whether the unused COD toggle in `admin.html` can be removed or locked disabled).

- [ ] **9. Made-to-Order (MTO) & Custom Design Payment Rules:**
  - Confirm standard **Made-to-Order** catalogue products require **100% advance payment** via Razorpay at checkout.
  - Clarify bespoke **Custom Design** (`customdesign.html`, 50% advance / WhatsApp) stays separate from instant cart checkout.
  - Confirm how the **25% cancellation deduction (>2 days)** in `return-policy.html` applies for Razorpay refunds.

- [ ] **10. Dispatch, Delivery & Return SLA Standardization:**
  - Standardize **In-Stock dispatch** (`1–3` vs `2–3` vs `2–5` business days) and **delivery** (`5–7` vs `6–8` business days).
  - Standardize **Made-to-Order dispatch** (`5 business days` vs `7–30 days`).
  - Confirm unifying `returns` (`my-account.html`) into `returnRequests` (`my-orders.html` & `admin.html`) and **24h vs 48h** response SLA.

- [ ] **11. Authorized Admin Email Address(es) for Custom Claims:** Provide the exact email address(es) of Firebase Auth user(s) that should receive `{ admin: true }` custom claims in Phase 2A.

- [ ] **12. PIN Login Support Confirmation:** Confirm whether you want to keep **Phone + 6-digit PIN login** (via secure backend `createCustomToken`) alongside **Email + Password**, and whether Forgot PIN should move to Firebase Phone SMS OTP or server-hashed admin WhatsApp OTP.

- [ ] **13. Razorpay Merchant Account & Test Mode Status:** Confirm your Razorpay Merchant account is approved/active and **Test Mode** is accessible in your Razorpay Dashboard *(do not share keys in chat)*.
