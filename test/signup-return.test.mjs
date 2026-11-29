import test from 'node:test';
import assert from 'node:assert/strict';
import { safeSignInReturn } from '../src/utils/signInReturn.js';

const accepts = path => safeSignInReturn(path) === path;

test('sign-in preserves sketchbook entry and exact scoped invite return', () => {
  assert.equal(accepts('/sketchbook'), true);
  assert.equal(accepts('/sketchbook/invite/sbk_Abc012_-xyz'), true);
  assert.equal(accepts('/sketchbook/sb_0123456789abcdef'), true);
});
test('existing return destinations remain valid', () => {
  for (const path of ['/family', '/jam-pass', '/coloring-book', '/rooms', '/join/ABC234']) assert.equal(accepts(path), true, path);
});
test('return allowlist rejects external URLs, traversal and injected queries', () => {
  for (const path of ['//evil.test', 'https://evil.test', '/sketchbook/../rooms', '/sketchbook/invite/', '/sketchbook/invite/abc?redirect=//evil.test', '/sketchbook/invite/abc#evil', '/sketchbook/invite/' + 'a'.repeat(97)]) assert.equal(accepts(path), false, path);
});
test('credits return keeps a known pack and rejects any other query', () => {
  assert.equal(accepts('/credits'), true);
  assert.equal(accepts('/credits?pack=pages_25'), true);
  for (const path of ['/credits?pack=pages_99', '/credits?pack=pages_10&pack=pages_25', '/credits?return=//evil.test', '/credits?pack=PAGES_10']) assert.equal(accepts(path), false, path);
});
test('gift returns: /gift and /gift/buy are kept; the code itself never rides the return parameter', () => {
  for (const path of ['/gift', '/gift/buy?plan=year']) assert.equal(accepts(path), true, path);
  for (const path of ['/gift#22222222222222222222', '/gift?22222222222222222222', '/gift/buy?plan=year#x']) assert.equal(accepts(path), false, path);
});
