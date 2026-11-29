/* eslint-env node */
// The /ist?=<handle> address (docs/specs/sketchbook.md 4.2, test plan 16.1).
//   node --test test/ist-url.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import { HANDLE_RE, istPath, istUrl, parseIstQuery } from '../src/utils/istUrl.js';

test('the owner\'s exact form and its accepted variants', () => {
  assert.deepEqual(parseIstQuery('?=sunny_otter_42'), { handle: 'sunny_otter_42', page: null });
  assert.deepEqual(parseIstQuery('?u=Sunny_Otter_42'), { handle: 'sunny_otter_42', page: null });
  assert.deepEqual(parseIstQuery('?=@sunny_fox'), { handle: 'sunny_fox', page: null });
  assert.deepEqual(parseIstQuery('?sunny_fox'), { handle: 'sunny_fox', page: null });
  assert.deepEqual(parseIstQuery('?=sunny_fox&p=3'), { handle: 'sunny_fox', page: 3 });
  assert.deepEqual(parseIstQuery('?p=3&=sunny_fox'), { handle: 'sunny_fox', page: 3 });
  assert.deepEqual(parseIstQuery('=sunny_fox'), { handle: 'sunny_fox', page: null }, 'no leading ?');
  assert.deepEqual(parseIstQuery('?=%73unny_fox'), { handle: 'sunny_fox', page: null }, 'escapes decode');
});

test('the first handle wins and other parts are ignored', () => {
  assert.equal(parseIstQuery('?=first_one&u=second_one').handle, 'first_one');
  assert.equal(parseIstQuery('?utm_source=x&=sunny_fox&fbclid=abc').handle, 'sunny_fox');
});

test('bad handles are null, never a throw', () => {
  for (const search of ['?=bad%ZZ', '?=ab', '?=1abc', '?=a__b', '?=abc_', '?', '', '?=', '?u=', '?=sunny fox', '?=a'.padEnd(30, 'b'), '?=%E0%A4%A']) {
    assert.equal(parseIstQuery(search).handle, null, search);
  }
  assert.deepEqual(parseIstQuery(undefined), { handle: null, page: null });
  assert.deepEqual(parseIstQuery(42), { handle: null, page: null });
});

test('page numbers are integers 1 to 100000', () => {
  for (const p of ['0', '-1', 'abc', '999999', '1.5', '']) assert.equal(parseIstQuery(`?=sunny_fox&p=${p}`).page, null, p);
  assert.equal(parseIstQuery('?=sunny_fox&p=100000').page, 100000);
  assert.equal(parseIstQuery('?=sunny_fox&p=1').page, 1);
});

test('istPath and istUrl round-trip', () => {
  assert.equal(istPath('sunny_otter_42'), '/ist?=sunny_otter_42');
  assert.equal(istPath('sunny_otter_42', 3), '/ist?=sunny_otter_42&p=3');
  assert.equal(istPath('sunny_otter_42', 0), '/ist?=sunny_otter_42');
  assert.equal(istPath('Not Valid'), '/ist');
  assert.equal(istUrl('sunny_otter_42'), 'https://drawesome.art/ist?=sunny_otter_42');
  assert.equal(istUrl('sunny_otter_42', 7, 'http://127.0.0.1:9/'), 'http://127.0.0.1:9/ist?=sunny_otter_42&p=7');
  for (const [handle, page] of [['sunny_otter_42', null], ['brave_comet', 12]]) {
    const parsed = parseIstQuery(istPath(handle, page).slice('/ist'.length));
    assert.deepEqual(parsed, { handle, page });
  }
  assert.equal(HANDLE_RE.test('sunny_otter_42'), true);
});
