// Who may see the site's display ad (docs/ADS_SETUP.md, docs/ads-readiness-2026-11-26.md).
//
// The answer is "no" unless every check passes, so a visitor we cannot place
// sees no ad:
//   1. The country is known (Cloudflare's cf-ipcountry). Unknown, Tor or a
//      missing header: no ad.
//   2. The country is outside the EU/EEA, the UK and Switzerland, and outside
//      the territories that follow their privacy rules. Drawesome has no
//      consent tool, and children there cannot consent to ad storage alone
//      (readiness blocker 5), so no ad at launch.
//   3. A visitor who sent a sign-in token must be verified (a token we cannot
//      check might belong to a Jam Pass holder), and must not hold a Jam Pass.
//
// Pure: the route in server.js supplies the country and the account facts.

const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
// EU outermost regions and Aland, which Cloudflare can report under their own codes.
const EU_REGIONS = ['AX', 'GF', 'GP', 'MQ', 'RE', 'YT', 'MF'];
const EEA = ['IS', 'LI', 'NO'];
// The UK, its Crown Dependencies and Gibraltar, and Switzerland.
const UK_CH = ['GB', 'UK', 'GG', 'JE', 'IM', 'GI', 'CH'];

export const NO_AD_COUNTRIES = new Set([...EU, ...EU_REGIONS, ...EEA, ...UK_CH]);

// { country: 'US' | null, tokenSent, profileId: string | null, jamPass: boolean }
// -> { ads: boolean, reason }
export function siteAdEligibility({ country, tokenSent = false, profileId = null, jamPass = false } = {}) {
  if (!country) return { ads: false, reason: 'unknown_region' };
  if (NO_AD_COUNTRIES.has(country)) return { ads: false, reason: 'region' };
  if (tokenSent && !profileId) return { ads: false, reason: 'unverified' };
  if (profileId && jamPass) return { ads: false, reason: 'jam_pass' };
  return { ads: true, reason: 'ok' };
}
