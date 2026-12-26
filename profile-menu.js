import {
  getFirebaseAuth,
  getFirebaseFirestore,
  getCachedJSON,
  setCachedJSON,
  removeCached
} from "./firebase-client.js";

const AUTH_HINT_KEY = "hoa_prof_signed_in";
const CUST_CACHE_PREFIX = "hoa_prof_cust_";
const CUST_CACHE_TTL_MS = 10 * 60 * 1000;

// ── inject CSS ──
const style = document.createElement('style');
style.textContent = `
#prof-menu{position:absolute;top:calc(100% + 10px);right:0;background:var(--hoa-cream-pure,#FDF9F5);backdrop-filter:blur(18px);border:1px solid var(--hoa-cream-border,#E4D2CB);min-width:230px;z-index:1200;box-shadow:var(--hoa-shadow-soft,0 10px 30px rgba(56,15,24,.08));}
.prof-head{padding:14px 18px 12px;border-bottom:1px solid var(--hoa-cream-border,#E4D2CB);}
.prof-name{font-family:var(--font-heading,'Outfit',sans-serif);font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:var(--hoa-burgundy,#5A1826);margin-bottom:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;}
.prof-email{font-family:var(--font-body,'DM Sans',sans-serif);font-size:12.5px;color:var(--hoa-ink-muted,#87545C);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.prof-div{height:1px;background:var(--hoa-cream-border,#E4D2CB);margin:3px 0;}
.prof-item{display:flex;align-items:center;gap:11px;width:100%;background:none;border:none;text-align:left;font-family:var(--font-body,'DM Sans',sans-serif);font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:var(--hoa-burgundy-deep,#380F18);text-decoration:none;padding:12px 18px;cursor:pointer;transition:color .2s,background .2s;-webkit-tap-highlight-color:transparent;}
.prof-item:hover{color:var(--hoa-burgundy,#5A1826);background:var(--hoa-pink-blush,#EBD2CE);}
.prof-item svg{width:14px;height:14px;stroke:currentColor;fill:none;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0;}
.prof-signout{color:var(--hoa-rose-text,#91505D)!important;}
.prof-signout:hover{color:var(--hoa-burgundy-deep,#380F18)!important;background:var(--hoa-pink-blush,#EBD2CE)!important;}
.nav-icon.prof-live{color:var(--hoa-burgundy,#5A1826);position:relative;}
.nav-icon.prof-live::after{content:'';position:absolute;bottom:5px;right:5px;width:6px;height:6px;background:var(--hoa-burgundy,#5A1826);border-radius:50%;border:1px solid var(--hoa-cream,#FAF0E6);}
@media(max-width:480px){#prof-menu{min-width:200px;right:-8px;}}
`;
document.head.appendChild(style);

let _cust = null;
let _loggedIn = false;
let _authInitPromise = null;
let _authRef = null;
let _authModRef = null;
let _activeUid = null;

function esc(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

function setSignedInHint(flag) {
  try {
    if (flag) sessionStorage.setItem(AUTH_HINT_KEY, '1');
    else sessionStorage.removeItem(AUTH_HINT_KEY);
  } catch (_) {}
}

function getSignedInHint() {
  try { return sessionStorage.getItem(AUTH_HINT_KEY) === '1'; } catch (_) { return false; }
}

async function fetchCustomerProfile(uid) {
  const cached = getCachedJSON(CUST_CACHE_PREFIX + uid, CUST_CACHE_TTL_MS);
  if (cached) return cached;
  try {
    const { db, mod } = await getFirebaseFirestore();
    const snap = await mod.getDoc(mod.doc(db, 'customers', uid));
    const data = snap.exists() ? snap.data() : {};
    setCachedJSON(CUST_CACHE_PREFIX + uid, { name: data.name || '', email: data.email || '' });
    return data;
  } catch (_) {
    return {};
  }
}

function ensureAuthInitialized() {
  if (_authInitPromise) return _authInitPromise;
  _authInitPromise = (async () => {
    const { auth, mod } = await getFirebaseAuth();
    _authRef = auth;
    _authModRef = mod;
    mod.onAuthStateChanged(auth, async user => {
      const b = document.querySelector('.nav-icon[title="Account"]');
      if (user) {
        _loggedIn = true;
        _activeUid = user.uid;
        setSignedInHint(true);
        if (b) b.classList.add('prof-live');
        // Reuse cached profile when available to avoid unnecessary Firestore reads
        const cached = getCachedJSON(CUST_CACHE_PREFIX + user.uid, CUST_CACHE_TTL_MS);
        if (cached) _cust = cached;
        else _cust = await fetchCustomerProfile(user.uid);
      } else {
        if (_activeUid) removeCached(CUST_CACHE_PREFIX + _activeUid);
        _activeUid = null;
        _loggedIn = false;
        _cust = null;
        setSignedInHint(false);
        if (b) b.classList.remove('prof-live');
      }
    });
    try { await auth.authStateReady(); } catch (_) {}
    return auth;
  })().catch(() => null);
  return _authInitPromise;
}

function init() {
  // Seize control of the button immediately — before Firebase loads —
  // so clicking it never falls through to the inline onclick redirect.
  const btn = document.querySelector('.nav-icon[title="Account"]');
  if (btn) {
    if (getSignedInHint()) btn.classList.add('prof-live');
    btn.removeAttribute('onclick');
    btn.onclick = null;
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const auth = await ensureAuthInitialized();
      if (!auth) { window.location.href = '/login'; return; }
      try { await auth.authStateReady(); } catch (_) {}
      if (_loggedIn) {
        if (!_cust && _activeUid) _cust = await fetchCustomerProfile(_activeUid);
        _toggle(btn);
      } else {
        window.location.href = '/login';
      }
    });
  }

  document.addEventListener('click', () => { const m = document.getElementById('prof-menu'); if (m) m.remove(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { const m = document.getElementById('prof-menu'); if (m) m.remove(); } });

  // Defer Firebase Auth/Firestore imports until browser is idle so initial render isn't delayed
  const startIdle = () => {
    if ('requestIdleCallback' in window) {
      requestIdleCallback(() => { ensureAuthInitialized(); }, { timeout: 3500 });
    } else {
      setTimeout(() => { ensureAuthInitialized(); }, 2500);
    }
  };
  if (document.readyState === 'complete') startIdle();
  else window.addEventListener('load', startIdle, { once: true });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

function _toggle(btn) {
  const existing = document.getElementById('prof-menu');
  if (existing) { existing.remove(); return; }

  const name  = esc((_cust && _cust.name)  ? _cust.name  : 'My Account');
  const email = esc((_cust && _cust.email) ? _cust.email : '');

  const menu = document.createElement('div');
  menu.id = 'prof-menu';
  menu.innerHTML = `
    <div class="prof-head">
      <div class="prof-name">${name}</div>
      ${email ? `<div class="prof-email">${email}</div>` : ''}
    </div>
    <a href="/my-account" class="prof-item">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.582-7 8-7s8 3 8 7"/></svg>My Profile
    </a>
    <a href="/my-orders" class="prof-item">
      <svg viewBox="0 0 24 24"><path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 01-8 0"/></svg>My Orders
    </a>
    <a href="/my-account#returns" class="prof-item">
      <svg viewBox="0 0 24 24"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-4.83"/></svg>Returns &amp; Exchanges
    </a>
    <a href="/my-account#queries" class="prof-item">
      <svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>My Queries
    </a>
    <div class="prof-div"></div>
    <button class="prof-item" id="_prof-pin">
      <svg viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>Change PIN
    </button>
    <button class="prof-item" id="_prof-pw">
      <svg viewBox="0 0 24 24"><path d="M15 7h3a5 5 0 010 10h-3m-6 0H6A5 5 0 016 7h3"/><line x1="8" y1="12" x2="16" y2="12"/></svg>Change Password
    </button>
    <div class="prof-div"></div>
    <button class="prof-item prof-signout" id="_prof-out">
      <svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>Sign Out
    </button>`;

  const parent = btn.closest('.nav-icons') || btn.parentElement;
  parent.style.position = 'relative';
  parent.appendChild(menu);
  menu.addEventListener('click', e => e.stopPropagation());

  document.getElementById('_prof-pin').onclick = () => { menu.remove(); window.location.href = '/my-account#change-pin'; };
  document.getElementById('_prof-pw').onclick  = () => { menu.remove(); window.location.href = '/my-account#change-password'; };
  document.getElementById('_prof-out').onclick  = _doSignOut;
}

async function _doSignOut() {
  try {
    await ensureAuthInitialized();
    if (_activeUid) removeCached(CUST_CACHE_PREFIX + _activeUid);
    setSignedInHint(false);
    if (_authModRef && _authRef) await _authModRef.signOut(_authRef);
  } catch (_) {}
  window.location.href = '/';
}
