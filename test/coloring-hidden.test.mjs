import test from 'node:test';
import assert from 'node:assert/strict';
import { HIDDEN_COLORING_SHEET_IDS, filterColoringIndex, isHiddenSheetPath } from '../server/coloringHidden.js';

const sheet = (id, extra = {}) => ({ id, title: id, q: id, age: '6-9', ip: null, ...extra });

test('the hidden list names the six horror and gore sheets', () => {
  assert.deepEqual([...HIDDEN_COLORING_SHEET_IDS].sort(), [
    'bloody-claws-coloring-page',
    'chucky-doll-horror-coloring-page',
    'ghostface-mask-coloring-page',
    'jason-voorhees-in-forest-coloring-page',
    'michael-myers-horror-coloring-page',
    'pennywise-the-clown-coloring-page',
  ]);
});

test('filterColoringIndex drops hidden sheets, keeps order and fields, and corrects count', () => {
  const index = {
    count: 4,
    version: 7,
    sheets: [sheet('cute-skull-coloring-page'), sheet('ghostface-mask-coloring-page', { age: '3-6' }), sheet('sugar-skull-coloring-page'), sheet('pennywise-the-clown-coloring-page')],
  };
  const { raw, sheets } = filterColoringIndex(JSON.stringify(index));
  assert.deepEqual(sheets.map((s) => s.id), ['cute-skull-coloring-page', 'sugar-skull-coloring-page']);
  const served = JSON.parse(raw);
  assert.equal(served.count, 2);
  assert.equal(served.version, 7);
  assert.deepEqual(served.sheets, sheets);
});

test('with nothing to hide the owner file is passed through byte for byte', () => {
  const text = '{ "count": 1, "sheets": [ {"id": "dancing-zombie-coloring-page", "title": "Dancing Zombie"} ] }';
  const { raw, sheets } = filterColoringIndex(text);
  assert.equal(raw, text);
  assert.equal(sheets.length, 1);
});

test('an index without a count gains none, and a file without sheets is an empty library', () => {
  const noCount = filterColoringIndex(JSON.stringify({ sheets: [sheet('chucky-doll-horror-coloring-page'), sheet('cat')] }));
  assert.equal('count' in JSON.parse(noCount.raw), false);
  assert.deepEqual(noCount.sheets.map((s) => s.id), ['cat']);
  const empty = filterColoringIndex('{"count":0}');
  assert.deepEqual(empty.sheets, []);
  assert.equal(empty.raw, '{"count":0}');
  assert.throws(() => filterColoringIndex('not json'));
});

test('isHiddenSheetPath matches the image routes for hidden ids only', () => {
  assert.equal(isHiddenSheetPath('/ghostface-mask-coloring-page.png'), true);
  assert.equal(isHiddenSheetPath('/ghostface-mask-coloring-page.webp'), true);
  assert.equal(isHiddenSheetPath('ghostface-mask-coloring-page.png'), true);
  assert.equal(isHiddenSheetPath('/%67hostface-mask-coloring-page.png'), true);
  assert.equal(isHiddenSheetPath('/ghostface-mask-coloring-page'), true);
  assert.equal(isHiddenSheetPath('/cute-skull-coloring-page.png'), false);
  assert.equal(isHiddenSheetPath('/ghostface-mask-coloring-page-2.png'), false);
  assert.equal(isHiddenSheetPath('/%E0%A4%A.png'), false);
  assert.equal(isHiddenSheetPath(''), false);
  assert.equal(isHiddenSheetPath(undefined), false);
});
