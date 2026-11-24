// The four social platforms a friends profile may name, shared by the server
// (validation before a handle is stored) and the client (validation before it
// is sent, and before a link is rendered). A handle is always the bare account
// name, never a link: every pattern below rejects "/", ":", whitespace, "?",
// "#" and "%", so a URL can never be stored or turned into a link.
//
// Plain ESM with no browser or Node globals and no imports, so the server can
// import it too. The patterns use lookahead only, on purpose: this module runs
// in the browser, and regular-expression lookbehind is missing from older Safari.
export const SOCIAL_PLATFORMS = [
  { id: 'instagram', label: 'Instagram', lower: true, pattern: /^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$/ },
  { id: 'x', label: 'X', lower: false, pattern: /^[A-Za-z0-9_]{1,15}$/ },
  { id: 'tiktok', label: 'TikTok', lower: true, pattern: /^(?!.*\.$)[a-z0-9._]{2,24}$/ },
  { id: 'youtube', label: 'YouTube', lower: false, pattern: /^(?![.-])(?!.*[.-]$)[A-Za-z0-9._-]{3,30}$/ },
];

// The longest name is 30 characters. Anything far beyond that (after allowing
// for an "@", stray spaces and compatibility characters that fold to one
// letter) is not a handle, and is refused before any other work is done.
const MAX_INPUT = 256;

// One fixed https host per platform. Only a validated handle ever reaches these.
const LINKS = {
  instagram: (handle) => `https://www.instagram.com/${handle}/`,
  x: (handle) => `https://x.com/${handle}`,
  tiktok: (handle) => `https://www.tiktok.com/@${handle}`,
  youtube: (handle) => `https://www.youtube.com/@${handle}`,
};

// string -> the stored handle, or null when it is not a bare account name for that platform.
export function normalizeHandle(platformId, input) {
  const platform = SOCIAL_PLATFORMS.find((item) => item.id === platformId);
  if (!platform || typeof input !== 'string' || input.length > MAX_INPUT) return null;
  let name = input.normalize('NFKC').trim();
  if (name.startsWith('@')) name = name.slice(1); // one leading "@" only: "@@name" stays invalid
  if (platform.lower) name = name.toLowerCase();
  return platform.pattern.test(name) ? name : null;
}

// (platformId, storedHandle) -> absolute https URL on that platform's fixed host, or null.
export function handleUrl(platformId, handle) {
  const name = normalizeHandle(platformId, handle);
  return name === null ? null : LINKS[platformId](encodeURIComponent(name));
}
