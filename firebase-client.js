// Shared lazy Firebase loader and lightweight sessionStorage cache.
// Reuses a single Firebase app instance and avoids importing Auth/Firestore
// until a feature actually needs them.

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBwqpavjzi15Zt9qHoufjJFI05k7AAHLRs",
  authDomain: "house-of-ansh.firebaseapp.com",
  projectId: "house-of-ansh",
  storageBucket: "house-of-ansh.firebasestorage.app",
  messagingSenderId: "386185011014",
  appId: "1:386185011014:web:fef798d4e17c84170bcf47"
};

const SDK_BASE = "https://www.gstatic.com/firebasejs/11.0.0";
let _appModPromise = null;
let _authModPromise = null;
let _fsModPromise = null;
let _appInstance = null;

export function getCachedJSON(key, maxAgeMs) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || typeof entry.t !== "number") return null;
    if (Date.now() - entry.t > maxAgeMs) {
      sessionStorage.removeItem(key);
      return null;
    }
    return entry.v;
  } catch (_) {
    return null;
  }
}

export function setCachedJSON(key, value) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), v: value }));
  } catch (_) {}
}

export function removeCached(key) {
  try {
    sessionStorage.removeItem(key);
  } catch (_) {}
}

export async function getFirebaseApp() {
  if (_appInstance) return _appInstance;
  if (!_appModPromise) _appModPromise = import(`${SDK_BASE}/firebase-app.js`);
  const mod = await _appModPromise;
  _appInstance = mod.getApps().length ? mod.getApps()[0] : mod.initializeApp(FIREBASE_CONFIG);
  return _appInstance;
}

export async function getFirebaseAuth() {
  if (!_authModPromise) _authModPromise = import(`${SDK_BASE}/firebase-auth.js`);
  const [app, mod] = await Promise.all([getFirebaseApp(), _authModPromise]);
  return { app, auth: mod.getAuth(app), mod };
}

export async function getFirebaseFirestore() {
  if (!_fsModPromise) _fsModPromise = import(`${SDK_BASE}/firebase-firestore.js`);
  const [app, mod] = await Promise.all([getFirebaseApp(), _fsModPromise]);
  return { app, db: mod.getFirestore(app), mod };
}
