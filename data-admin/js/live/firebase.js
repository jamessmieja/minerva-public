// Minerva · live Firebase connection for the browser.
// Reads go straight to Firestore (security rules decide what each person can
// see). Anything that writes credit goes through /api with the user's ID token.
import { firebaseConfig, SDK, APP_CHECK_SITE_KEY } from '../firebase-config.js';

const { initializeApp } = await import(`${SDK}/firebase-app.js`);
const A = await import(`${SDK}/firebase-auth.js`);
const F = await import(`${SDK}/firebase-firestore.js`);

export const app = initializeApp(firebaseConfig);

// App Check proves requests come from this site (invisible reCAPTCHA Enterprise). Firestore
// attaches its token automatically; api() below sends it to /api. If it can't start (an
// ad blocker, say), the app still works until App Check is enforced.
let appCheck = null, AC = null;
try {
  AC = await import(`${SDK}/firebase-app-check.js`);
  appCheck = AC.initializeAppCheck(app, { provider: new AC.ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY), isTokenAutoRefreshEnabled: true });
} catch (e) { console.warn('App Check unavailable:', e.message); }
const appCheckToken = async () => { try { return appCheck ? (await AC.getToken(appCheck, false)).token : null; } catch (e) { return null; } };
export const auth = A.getAuth(app);
export const db = F.getFirestore(app);
export { F };

export function onUser(cb) { return A.onAuthStateChanged(auth, cb); }

export async function signIn() {
  const provider = new A.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  await A.signInWithPopup(auth, provider);
}
export const signOut = () => A.signOut(auth);

const kebab = s => s.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

export async function api(name, body = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in first.');
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await user.getIdToken()) };
  const ac = await appCheckToken();
  if (ac) headers['X-Firebase-AppCheck'] = ac;
  const res = await fetch('/api/' + kebab(name), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({ error: `The server didn’t respond (${res.status}).` }));
  if (!res.ok) throw Object.assign(new Error(json.error || 'Request failed'), { status: res.status, fields: json.fields });
  return json;
}

// After sign-in: link the login to a member (server side), then refresh the
// token so the new roles/memberId claims take effect for Firestore reads.
// Pages decide what to show with can(me, 'permission') from permissions.js.
export const P = window.MinervaPermissions;
export async function startSession() {
  const s = await api('session');
  if (s.refreshToken) await auth.currentUser.getIdToken(true);
  const t = await A.getIdTokenResult(auth.currentUser);
  return { roles: P.rolesFromClaims(t.claims), memberId: t.claims.memberId || null, email: auth.currentUser.email, name: auth.currentUser.displayName || auth.currentUser.email };
}

export const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmtDate = iso => (iso ? new Date(String(iso).length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
export function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}
export function initials(name) { return String(name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(); }
