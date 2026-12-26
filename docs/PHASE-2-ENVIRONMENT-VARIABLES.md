# HOUSE OF ANSH — PHASE 2 ENVIRONMENT VARIABLES

Store all secrets exclusively in **Vercel Project Settings → Environment Variables** (or uncommitted local `.env.local` ignored by `.gitignore`). Never commit service-account JSON files, private keys, or secrets to Git.

---

## 1. Environment Variable Reference

| Variable Name | Required | Scope | Format / Example | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `FIREBASE_PROJECT_ID` | Yes | Server (Vercel / Scripts) | `house-of-ansh` | Identifies target Firebase project |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Preferred (or use split vars) | Server Secret | `'{"type":"service_account",...}'` | Full Firebase Admin SDK service-account JSON serialized as one line |
| `FIREBASE_CLIENT_EMAIL` | Fallback if JSON omitted | Server Secret | `firebase-adminsdk-xxxx@house-of-ansh.iam.gserviceaccount.com` | Split service-account client email |
| `FIREBASE_PRIVATE_KEY` | Fallback if JSON omitted | Server Secret | `"-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"` | Split service-account private key (`\n` escaped supported automatically) |
| `FOUNDER_DELIVERY_PIN_CODES` | Optional (Empty until approved) | Server & Public Health Config | `700001,700016,700019` | Comma-separated 6-digit approved Kolkata PIN codes eligible for ₹1,499 Founder Delivery |
| `ALLOWED_ORIGINS` | Recommended | Server | `https://www.houseofansh.in,https://houseofansh.in,https://house-of-ansh.vercel.app` | Comma-separated CORS origin allowlist for API endpoints |
| `ADMIN_BOOTSTRAP_EMAIL` | Optional | Local CLI Script Only | `House.of.ansh01@gmail.com` | Override target email for `scripts/provision-admin.mjs` |

---

## 2. Safeguards Implemented

- `.env.example` contains safe non-secret defaults and blank placeholders only.
- `.gitignore` excludes `.env`, `.env.*` (except `!.env.example`), `*service-account*.json`, `*firebase-adminsdk*.json`, `*.pem`, `*.key`, `.vercel/`, `.firebase/`, and `node_modules/`.
- `lib/server/firebase-admin.js` never prints private keys or parsed credential contents in error responses or logs (`503 FIREBASE_ADMIN_UNCONFIGURED` is returned safely if unconfigured).
- Existing frontend Firebase Web SDK config (`apiKey`, `projectId`, `appId` in HTML files) is public client configuration and remains untouched in browser code; it grants zero administrative bypass once Firestore Security Rules are deployed.

---

## 3. Vercel Dashboard Configuration Steps (Owner Action)

1. Open **Firebase Console → Project Settings → Service Accounts** for `house-of-ansh`.
2. Generate a new private key JSON (do **not** save it inside the repository directory or share it in chat).
3. Open **Vercel Dashboard → Project (`house-of-ansh`) → Settings → Environment Variables**.
4. Add `FIREBASE_PROJECT_ID=house-of-ansh`.
5. Add either:
   - `FIREBASE_SERVICE_ACCOUNT_JSON` (minifying the downloaded JSON to a single line), **OR**
   - `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY`.
6. Mark all Firebase Admin variables as available to **Production** and **Preview** (and **Development** if pulling via `vercel env pull` outside Git).
7. Leave `FOUNDER_DELIVERY_PIN_CODES` blank until you supply the approved Kolkata 6-digit PIN list; once added, Founder Delivery automatically unlocks cleanly in both `api/health` and `checkout.html`.
8. Phase 3 will later add `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` (not needed yet in Phase 2).
