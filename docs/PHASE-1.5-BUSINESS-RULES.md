# Phase 1.5 — Centralized Business Rules & Conflict Report

**Project:** House of Ansh (`houseofansh01/house-of-ansh`)  
**Branch:** `payment-integration` (`b1a9998`)  
**Date:** December 25, 2026  
**Status:** Specification only — all proposed rules below are **UNCONFIRMED** pending explicit owner approval. No policies or storefront rules were modified.

---

## 1. Proposed Authoritative Business Rules Configuration

> **CRITICAL NOTICE:** All values in this table are **UNCONFIRMED** until signed off by the project owner. Server-side Razorpay calculations must NOT hardcode guesses.

| Setting Key (Proposed `settings/storeConfig`) | Proposed Value | Status |
| :--- | :--- | :--- |
| Free shipping threshold (`freeDeliveryAbove`) | **₹2,999** | **UNCONFIRMED** |
| Standard shipping fee (`deliveryCharge`) | **₹299** | **UNCONFIRMED** |
| Threshold evaluation basis (`thresholdAfterDiscount`) | **After coupon discount** | **UNCONFIRMED** |
| Founder Delivery fee (`founderDeliveryCharge`) | **₹1,499** | **UNCONFIRMED** |
| Founder Delivery eligibility (`founderEligiblePins`) | **Approved Kolkata PIN codes** | **UNCONFIRMED** |
| Cash on Delivery (`codEnabled`) | **Disabled (`false`)** | **UNCONFIRMED** |
| Made-to-Order payment requirement (`mtoPaymentMode`) | **100% advance** | **UNCONFIRMED** |
| Currency (`currency`) | **INR** | **UNCONFIRMED** |
| Payment gateway (`paymentGateway`) | **Razorpay** | **UNCONFIRMED** |

---

## 2. Detailed Conflict Audit Across Codebase & Policy Pages

### Conflict 1: Free Shipping Threshold & Standard Delivery Fee (`₹2,999 / ₹299` vs. `₹5,000 / ₹300`)
- **`₹2,999` free / `₹299` fee locations:**
  - [shipping-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/shipping-policy.html#L7), `#L16`, `#L21`, `#L93`
  - [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs#L210), `#L432`, `#L441`
  - Storefront cart notices (`var FREE=2999, FEE=299;`): [index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html#L1632), [home.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/home.html#L1157), [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L800), [forhim.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forhim.html#L786), [virasat.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/virasat.html#L752), [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L1031), [customdesign.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/customdesign.html#L414), [transform.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/transform.html#L402), [wishlist.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/wishlist.html#L441), [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L1045), [my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html#L501)
  - Policy modals (`mShipping`): [index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html#L548), [home.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/home.html#L529), [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L771), [forhim.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forhim.html#L757), [virasat.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/virasat.html#L723), [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L770), [customdesign.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/customdesign.html#L385), [transform.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/transform.html#L373), [wishlist.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/wishlist.html#L412), [login.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/login.html#L1016)
  - [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L397-L398) Firestore property fallback (`s.freeDeliveryAbove ?? 2999`, `s.deliveryCharge ?? 299`).
- **`₹5,000` free / `₹300` fee conflicting locations:**
  - [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L387-L388): Initial JS variables `freeAbove = 5000`, `deliveryFee = 300` (used if Firestore `settings` collection is empty or unreachable).
  - [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L587), `#L595`, `#L1984-L1985`: HTML inputs pre-filled with `value="5000"` and `value="300"`, plus JS `loadSettings()` fallback `?? 5000` and `?? 300`!
- **Impact:** If `settings` doc is empty or re-saved untouched from `admin.html`, checkout charges customers ₹300 below ₹5,000 while all storefront banners & policies promise free shipping at ₹2,999.

### Conflict 2: Kolkata Founder Delivery (`₹1,499`) Rules & Documentation
- **Current behavior ([checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L217-L220), `#L427-L450`, `#L544`):**
  - Shown whenever `#c-city` matches `/kolkata/i` (arbitrary free text — a user in Howrah or out-of-zone "Kolkata" could select it, OR a Kolkata user typing `"Calcutta"` or `"Salt Lake"` wouldn't see it!).
  - Adds `₹1,499` on top of subtotal + any standard delivery fee (`del + founderDeliveryAmt`, though if `founderDelivery` replaces standard courier dispatch, clarify whether standard `deliveryCharge` still applies below ₹2,999 when Founder Delivery is chosen!).
- **Missing from Policy:** [shipping-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/shipping-policy.html) and `mShipping` modals do **not** mention Founder Delivery (`₹1,499`) at all.
- **Proposed Rule Clarification:** Require an explicit allowlist of **Approved Kolkata PIN codes** (validated server-side + toggled cleanly by PIN input in `checkout.html`) and clarify whether selecting Founder Delivery waives the standard ₹299 courier fee below ₹2,999.

### Conflict 3: Standard Dispatch & Delivery Timelines
- [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html#L484-L485): "Ships Pan India — **5 to 7 business days**" and "Dispatched within **2–3 business days**".
- [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs#L270-L271): Schema.org `handlingTime` **1–3 days**, `transitTime` **6–8 days**.
- `mShipping` modal (e.g. [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L771)): "Each piece is crafted to order. Dispatch takes **2–5 business days**... Delivery takes **6–8 business days** after dispatch".
- [shipping-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/shipping-policy.html#L7), `#L95`: Standard delivery **6–8 business days** (no `2–5` day dispatch range stated).
- **Clarification Needed:** Establish one canonical `dispatchTimeline` (in-stock) and `transitTimeline` across PDP, Schema.org, modals, and `shipping-policy.html`.

### Conflict 4: Made-to-Order (MTO) & Bespoke Custom Design Rules
- **MTO Catalog Products (`availability === 'made-to-order'`):** [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L591), [forhim.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forhim.html#L599), [virasat.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/virasat.html#L566), [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L413), `#L657`, [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L830) state **"Ships in 5 Business Days"**.
- **Policies (`shipping-policy.html` line 96 & `mShipping` modals):** State "Custom & Made-to-Order pieces: Customisation requests may carry a **₹500** design fee and take **7–30 days** to craft".
- **Custom Design Page ([customdesign.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/customdesign.html#L300)):** States **"50% advance required to begin · Balance on completion · Ships within 15 – 21 business days"**.
- **Payment Clarification Needed:** Distinguish standard **Made-to-Order catalogue SKUs** (**100% advance** via Razorpay checkout, 5 business days?) from bespoke off-catalogue **Custom Design** WhatsApp commissions (50% advance / ₹500 design fee / 15–21 vs 7–30 days). Also clarify how the [return-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/return-policy.html#L98) rule (**25% deduction** on MTO cancellations >2 days after payment) applies to Razorpay refunds.

### Conflict 5: COD Toggle & Payment Wording
- [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L560-L574), `#L1986`, `#L1995`: Has an interactive `tog-cod` checkbox (`codEnabled`) even though line 571 says *"Not available — online payment only"* and `checkout.html` does not support COD at all. Also [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html#L702) has manual `Razorpay Payment Link (optional)` and [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L265), `#L638` still tell customers a WhatsApp payment link arrives within 1 hour.
- [terms.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/terms.html) omits Section 4 ("Orders & Payment — Confirmed on receipt of full payment in INR") that still exists inside the `mTerms` popup modals (e.g., [index.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/index.html#L545), [forher.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/forher.html#L768)).

### Conflict 6: Coupon Eligibility & Threshold Calculation
- **Threshold Timing:** [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html#L456-L457), `#L543` currently checks `(productPrice - discountAmt) >= freeAbove` (**after coupon discount**), matching the proposed business rule.
- **Unspecified Rules Needed for Backend:**
  - `minOrder` check: verified against original subtotal (`productPrice >= c.minOrder`, current `checkout.html` line 502) or discounted subtotal?
  - Coupon caps: `maxUses` (global redemption limit) and `perUserLimit` (whether a user can apply the same code repeatedly)?
  - Applicability: valid on `made-to-order` items? Applies only to product subtotal (never reducing `deliveryCharge` or `founderDeliveryCharge`)?
  - Interaction with Buyback: [terms.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/terms.html#L108) notes discounted items may not qualify for 70% buyback.

### Conflict 7: Returns Collections & Response SLA
- [my-orders.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-orders.html#L351), `#L385` -> `returnRequests` (no `uid`, promises **24 hours** WhatsApp).
- [my-account.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/my-account.html#L447-L508) -> `returns` (`uid` keyed, promises **48 hours**, invisible to `admin.html`).
- [return-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/return-policy.html#L92-L102) -> Email + continuous unboxing video within **2 days**, response **48 hours**, 7-day return window, refund **7–10 business days**.

---

## 3. Exact Files Requiring Updates After Owner Approval

| Update Group | Exact Files |
| :--- | :--- |
| **Authoritative Settings & Server Config** | Firestore `settings` doc + future Cloud Functions (`createRazorpayOrder`) |
| **Admin Defaults & Payment UI** | [admin.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/admin.html) (`#L587`, `#L595`, `#L1984-L1986`, `#L568-L574` if COD permanently removed) |
| **Checkout Threshold, PIN Validation & Payment Copy** | [checkout.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/checkout.html) (`#L219`, `#L264-L280`, `#L387-L398`, `#L436-L453`, `#L638`) |
| **PDP & Static SEO Generator Timelines** | [product.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/product.html) (`#L484-L485`), [scripts/generate-products.mjs](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/scripts/generate-products.mjs) (`#L210`, `#L270-L271`, `#L432`, `#L441`) + regenerated `products/*.html` |
| **Storefront Cart Notices & Policy Modals** | `index.html`, `home.html`, `forher.html`, `forhim.html`, `virasat.html`, `customdesign.html`, `transform.html`, `wishlist.html`, `login.html`, `my-orders.html`, `product.html` |
| **Legal / Policy Pages** | [shipping-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/shipping-policy.html), [return-policy.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/return-policy.html), [terms.html](file:///C:/Users/shivam/.gemini/antigravity/scratch/house-of-ansh/terms.html) |
