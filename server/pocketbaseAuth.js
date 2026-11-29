// Secret-free PocketBase token validation for the realtime server.
//
// PocketBase auth tokens are HS256 JWTs signed with a PER-RECORD secret that
// lives inside PocketBase's database, so they can't be verified standalone, the
// correct approach is to let PocketBase validate the token for us. We POST it to
// the auth-refresh endpoint with the token as a RAW Authorization header (no
// "Bearer " prefix, per the PocketBase API). 200 → the user record (whose `id`
// is the identity); anything else → anonymous.
//
// Sign-in is OPTIONAL: every function fails closed to `null` (anonymous) when
// unconfigured, on a bad/expired token, or on any network error. Never throws.
//
// PB_URL is the server-internal PocketBase base URL (e.g. http://pocketbase:8090
// inside the compose network, or http://127.0.0.1:8090 in local dev). It is NOT
// the public VITE_PB_URL the browser uses.

function cfg() {
  const url = (process.env.PB_URL || process.env.POCKETBASE_URL || '').replace(/\/+$/, '');
  return { url };
}

export function pocketbaseConfigured() {
  return Boolean(cfg().url);
}

const cache = new Map();
const OK_TTL_MS = 60000;
const BAD_TTL_MS = 5000;
const MAX_CACHE = 500;

function displayNameFromRecord(rec) {
  const name =
    rec.name ||
    rec.username ||
    (typeof rec.email === 'string' ? rec.email.split('@')[0] : '') ||
    'Artist';
  return String(name).slice(0, 40);
}

// One listener for freshly verified records (server/email.js: the welcome email). It gets the record, the
// token and the profile, is never awaited and can never change or break the verdict. Not called for cache
// hits or on the account-deletion path (forErasure).
let verifiedRecordListener = null;
export function onVerifiedRecord(listener) {
  verifiedRecordListener = typeof listener === 'function' ? listener : null;
}
function tellListener(rec, token, profile) {
  if (!verifiedRecordListener) return;
  try {
    const pending = verifiedRecordListener(rec, token, profile);
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch { /* a listener problem never touches sign-in */ }
}

function remember(token, profile, ttl) {
  if (cache.size > MAX_CACHE) cache.clear();
  cache.set(token, { profile, exp: Date.now() + ttl });
}

// Returns { profileId, displayName } for a valid token, else null. Never throws.
export async function verifyAccessToken(token, { forErasure = false } = {}) {
  if (!token || typeof token !== 'string') return null;
  const { url } = cfg();
  if (!url) return null;

  const hit = cache.get(token);
  if (!forErasure && hit && hit.exp > Date.now()) return hit.profile;

  try {
    const res = await fetch(`${url}/api/collections/users/auth-refresh`, {
      method: 'POST',
      // Covers headers AND body consumption; stalled auth must not hold joins open.
      signal: AbortSignal.timeout(3000),
      headers: { Authorization: token }, // RAW token: PocketBase does not want "Bearer "
    });
    if (!res.ok) {
      remember(token, null, BAD_TTL_MS);
      return null;
    }
    const data = await res.json();
    const rec = data && data.record;
    if (!rec || !rec.id) {
      remember(token, null, BAD_TTL_MS);
      return null;
    }
    const profile = { profileId: String(rec.id), displayName: displayNameFromRecord(rec) };
    remember(token, profile, OK_TTL_MS);
    if (!forErasure) tellListener(rec, token, profile);
    // Only account erasure needs the verified email. Refresh it directly from
    // PocketBase, and keep it out of the shared identity cache and normal joins.
    if (forErasure && rec.verified === true && typeof rec.email === 'string') return { ...profile, verifiedEmail: rec.email.trim() };
    return profile;
  } catch {
    return null; // network hiccup → treat as anonymous, don't cache
  }
}

// Drop every cached verdict for one account, so a moderation block or an
// account deletion takes effect on the next request instead of up to
// OK_TTL_MS later. The next use of any of its tokens goes back to PocketBase.
export function forgetProfileTokens(profileId) {
  const pid = String(profileId || '');
  if (!pid) return 0;
  let dropped = 0;
  for (const [token, hit] of cache) {
    if (hit.profile && hit.profile.profileId === pid) {
      cache.delete(token);
      dropped += 1;
    }
  }
  return dropped;
}

// How the account signs in, for the welcome email: the OAuth providers linked to it (["google"]), [] for
// email and password only, or null when PocketBase could not say. The token is the account's own: PocketBase
// lets an account list only its own links (_externalAuths, v0.23+). Never throws.
export async function lookupSignInProviders(token, profileId) {
  const { url } = cfg();
  if (!url || !token || typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(String(profileId || ''))) return null;
  try {
    const filter = encodeURIComponent(`recordRef='${profileId}'`);
    const res = await fetch(`${url}/api/collections/_externalAuths/records?perPage=20&fields=provider&filter=${filter}`, {
      signal: AbortSignal.timeout(3000),
      headers: { Authorization: token },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !Array.isArray(data.items)) return null;
    return [...new Set(data.items.map((item) => String(item?.provider || '').toLowerCase()).filter((p) => /^[a-z0-9_-]{1,30}$/.test(p)))];
  } catch {
    return null;
  }
}
