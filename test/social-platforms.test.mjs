import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { SOCIAL_PLATFORMS, normalizeHandle, handleUrl } from '../src/data/socialPlatforms.js';

const IDS = ['instagram', 'x', 'tiktok', 'youtube'];

// [platform, typed value, stored handle]
const ACCEPTED = [
  ['instagram', 'bob.draws', 'bob.draws'],
  ['instagram', '@Bob.Draws', 'bob.draws'],
  ['instagram', '  bob_draws  ', 'bob_draws'],
  ['instagram', 'a', 'a'],
  ['instagram', 'a'.repeat(30), 'a'.repeat(30)],
  ['x', 'BobDraws', 'BobDraws'],
  ['x', '@bob_draws', 'bob_draws'],
  ['x', 'ｂｏｂ', 'bob'], // full-width letters fold to ASCII under NFKC
  ['x', 'b', 'b'],
  ['x', 'B'.repeat(15), 'B'.repeat(15)],
  ['tiktok', 'bob.draws_22', 'bob.draws_22'],
  ['tiktok', '@Bob.Draws', 'bob.draws'],
  ['tiktok', 'bo', 'bo'],
  ['tiktok', 'b'.repeat(24), 'b'.repeat(24)],
  ['youtube', 'Bob-Draws.Art', 'Bob-Draws.Art'],
  ['youtube', '@Bob-Draws.Art', 'Bob-Draws.Art'],
  ['youtube', 'bob', 'bob'],
  ['youtube', 'B'.repeat(30), 'B'.repeat(30)],
];

// [platform, typed value]
const REJECTED = [
  ['instagram', 'https://instagram.com/bob'],
  ['instagram', 'instagram.com/bob'],
  ['instagram', 'bob..draws'],
  ['instagram', '.bob'],
  ['instagram', 'bob.'],
  ['instagram', 'a'.repeat(31)],
  ['instagram', 'bob draws'],
  ['instagram', ''],
  ['instagram', '@'],
  ['instagram', 'bob-draws'],
  ['x', 'x.com/bob'],
  ['x', 'bob-draws'],
  ['x', 'bob.draws'],
  ['x', 'B'.repeat(16)],
  ['x', ''],
  ['tiktok', 'b'],
  ['tiktok', 'bob.'],
  ['tiktok', '@@bob'],
  ['tiktok', 'b'.repeat(25)],
  ['youtube', 'ab'],
  ['youtube', '-bob'],
  ['youtube', '.bob'],
  ['youtube', 'bob-'],
  ['youtube', 'bob.'],
  ['youtube', 'bob/../x'],
  ['youtube', 'bob?x=1'],
  ['youtube', 'bob#frag'],
  ['youtube', 'bob%2F'],
  ['youtube', 'B'.repeat(31)],
];

test('the platform table lists the four platforms in display order', () => {
  assert.deepEqual(SOCIAL_PLATFORMS.map((platform) => platform.id), IDS);
  assert.deepEqual(SOCIAL_PLATFORMS.map((platform) => platform.label), ['Instagram', 'X', 'TikTok', 'YouTube']);
  assert.deepEqual(SOCIAL_PLATFORMS.map((platform) => platform.lower), [true, false, true, false]);
  for (const platform of SOCIAL_PLATFORMS) assert.ok(platform.pattern instanceof RegExp, platform.id);
});

test('normalizeHandle accepts bare account names and returns the stored form', () => {
  for (const [platform, typed, stored] of ACCEPTED) {
    assert.equal(normalizeHandle(platform, typed), stored, `${platform}: ${typed}`);
    // What is stored is stable: validating it again changes nothing.
    assert.equal(normalizeHandle(platform, stored), stored, `${platform}: ${stored} (stored form)`);
  }
});

test('normalizeHandle rejects links, bad shapes and over-length names', () => {
  for (const [platform, typed] of REJECTED) {
    assert.equal(normalizeHandle(platform, typed), null, `${platform}: ${typed}`);
  }
});

test('nothing that could be a link or a script reaches any platform', () => {
  const hostile = [
    'javascript:alert(1)', 'https://x.com/bob', '//evil.test', 'bob/draws', 'bob:draws', 'bob?draws', 'bob#draws',
    'bob%2Fdraws', 'bob draws', 'bob\tdraws', 'bob\ndraws', 'bob draws', 'bob\\draws', 'bob@draws', '../bob',
    '<bob>', '"bob"', "bob'draws", 'bob&draws', 'bob=draws', 'bob+draws', 'bob,draws', 'bob;draws',
    'ｂｏｂ／ｄｒａｗｓ', 'ｈｔｔｐ：／／ｅｖｉｌ．ｃｏｍ', // full-width slash and colon fold to the ASCII ones
    'b​ob', // a zero-width space is not removed, so the name is refused
  ];
  for (const platform of IDS) {
    for (const value of hostile) {
      assert.equal(normalizeHandle(platform, value), null, `${platform}: ${JSON.stringify(value)}`);
      assert.equal(handleUrl(platform, value), null, `${platform} url: ${JSON.stringify(value)}`);
    }
  }
});

test('unknown platforms and values that are not strings are refused', () => {
  for (const platform of ['facebook', '', 'Instagram', 'X', 'constructor', '__proto__', 'toString', 'hasOwnProperty', null, undefined, 0, {}]) {
    assert.equal(normalizeHandle(platform, 'bobdraws'), null, String(platform));
    assert.equal(handleUrl(platform, 'bobdraws'), null, String(platform));
  }
  for (const value of [undefined, null, 0, 12345, true, ['bob'], { toString: () => 'bob' }]) {
    for (const platform of IDS) {
      assert.equal(normalizeHandle(platform, value), null, `${platform}: ${typeof value}`);
      assert.equal(handleUrl(platform, value), null, `${platform} url: ${typeof value}`);
    }
  }
  assert.equal(normalizeHandle('instagram', `${' '.repeat(400)}bob`), null, 'padded far past any handle length');
});

test('handleUrl builds exactly the four fixed-host links', () => {
  assert.equal(handleUrl('instagram', 'bob.draws'), 'https://www.instagram.com/bob.draws/');
  assert.equal(handleUrl('x', 'BobDraws'), 'https://x.com/BobDraws');
  assert.equal(handleUrl('tiktok', 'bob.draws_22'), 'https://www.tiktok.com/@bob.draws_22');
  assert.equal(handleUrl('youtube', 'Bob-Draws.Art'), 'https://www.youtube.com/@Bob-Draws.Art');
});

test('handleUrl answers null for everything normalizeHandle rejects, and a fixed https host otherwise', () => {
  for (const [platform, typed] of REJECTED) assert.equal(handleUrl(platform, typed), null, `${platform}: ${typed}`);
  const hosts = { instagram: 'www.instagram.com', x: 'x.com', tiktok: 'www.tiktok.com', youtube: 'www.youtube.com' };
  for (const [platform, typed, stored] of ACCEPTED) {
    const url = new URL(handleUrl(platform, typed));
    assert.equal(url.protocol, 'https:', `${platform}: ${typed}`);
    assert.equal(url.host, hosts[platform], `${platform}: ${typed}`);
    assert.equal(url.username + url.password + url.search + url.hash, '', `${platform}: ${typed}`);
    assert.ok(url.pathname.includes(stored), `${platform}: ${typed}`);
    // The link is built from the stored form, whatever was typed.
    assert.equal(handleUrl(platform, typed), handleUrl(platform, stored), `${platform}: ${typed}`);
  }
});

test('the module stays loadable in older browsers and on the server', () => {
  const source = readFileSync(new URL('../src/data/socialPlatforms.js', import.meta.url), 'utf8');
  assert.equal(/\(\?<[=!]/.test(source), false, 'no regular-expression lookbehind (older Safari)');
  assert.equal(/^\s*import\s/m.test(source), false, 'no imports');
  assert.equal(/\b(?:window|document|navigator|process|Buffer|require)\b/.test(source), false, 'no browser or Node globals');
});
