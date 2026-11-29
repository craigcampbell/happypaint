/* eslint-env node */
// Who may see the site's display ad (server/adEligibility.js, docs/ADS_SETUP.md):
// a known country outside the EU/EEA, UK and Switzerland, and no Jam Pass. Anything
// unclear is "no ad". The route itself runs in scripts/advent-ads-verify.mjs.
//
//   node --test test/ad-eligibility.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_AD_COUNTRIES, siteAdEligibility } from '../server/adEligibility.js';

test('an unknown country gets no ad', () => {
  for (const country of [null, undefined, '']) {
    assert.deepEqual(siteAdEligibility({ country }), { ads: false, reason: 'unknown_region' });
  }
  assert.deepEqual(siteAdEligibility(), { ads: false, reason: 'unknown_region' });
});

test('the EU, the EEA, the UK and Switzerland (and their regions) get no ad', () => {
  const eu = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
  assert.equal(eu.length, 27);
  for (const country of [...eu, 'IS', 'LI', 'NO', 'GB', 'CH', 'GG', 'JE', 'IM', 'GI', 'RE', 'GP', 'MQ', 'GF', 'YT', 'MF', 'AX']) {
    assert.ok(NO_AD_COUNTRIES.has(country), country);
    assert.deepEqual(siteAdEligibility({ country }), { ads: false, reason: 'region' }, country);
    // Even a signed-in free account there.
    assert.equal(siteAdEligibility({ country, tokenSent: true, profileId: 'p1' }).ads, false, country);
  }
});

test('elsewhere, a signed-out visitor or a free account may see the ad', () => {
  for (const country of ['US', 'CA', 'AU', 'NZ', 'MX', 'BR', 'IN', 'JP']) {
    assert.deepEqual(siteAdEligibility({ country }), { ads: true, reason: 'ok' }, country);
    assert.deepEqual(siteAdEligibility({ country, tokenSent: true, profileId: 'p1', jamPass: false }), { ads: true, reason: 'ok' }, country);
  }
});

test('a Jam Pass holder never sees it, and a sign-in we cannot check counts as one', () => {
  assert.deepEqual(siteAdEligibility({ country: 'US', tokenSent: true, profileId: 'p1', jamPass: true }), { ads: false, reason: 'jam_pass' });
  assert.deepEqual(siteAdEligibility({ country: 'US', tokenSent: true, profileId: null }), { ads: false, reason: 'unverified' });
});
