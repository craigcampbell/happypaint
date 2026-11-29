/* eslint-env node */
// The share sheet's QR code generator (src/utils/qrCode.js), against the QR standard's
// worked examples. The two matrix fingerprints were recorded after the generator's output
// was compared module by module with the qrcode package for all eight masks (2026-11-29).
//   node --test test/qr-code.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { dataCodewords, formatBits, qrMatrix, rsDivisor, rsRemainder, versionBits } from '../src/utils/qrCode.js';

test('Reed-Solomon: the "HELLO WORLD" 1-M example', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsRemainder(data, rsDivisor(10)), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('format and version information', () => {
  const table = ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'];
  table.forEach((bits, mask) => assert.equal(formatBits(mask).toString(2).padStart(15, '0'), bits, `mask ${mask}`));
  assert.equal(versionBits(7).toString(2).padStart(18, '0'), '000111110010010100');
  assert.equal(versionBits(10).toString(2).padStart(18, '0'), '001010010011010011');
  assert.deepEqual([1, 2, 3, 4, 10].map(dataCodewords), [16, 28, 44, 64, 216]);
});

const fingerprint = (q) => createHash('sha256').update(q.modules.map((r) => r.map((d) => (d ? 1 : 0)).join('')).join('/')).digest('hex');

test('structure: finders, timing, the dark module, versions', () => {
  const q = qrMatrix('hello');
  assert.equal(q.version, 1);
  assert.equal(q.size, 21);
  const m = q.modules;
  for (const [x0, y0] of [[0, 0], [14, 0], [0, 14]]) {
    for (let i = 0; i < 7; i += 1) {
      assert.equal(m[y0][x0 + i], true);
      assert.equal(m[y0 + 6][x0 + i], true);
      assert.equal(m[y0 + i][x0], true);
    }
    assert.equal(m[y0 + 1][x0 + 1], false);
    assert.equal(m[y0 + 3][x0 + 3], true);
  }
  for (let i = 8; i < 13; i += 1) assert.equal(m[6][i], i % 2 === 0);
  assert.equal(m[q.size - 8][8], true, 'the dark module');
  assert.equal(qrMatrix('https://drawesome.art/ist?=sunny_otter_42').version, 3);
  assert.equal(qrMatrix('z'.repeat(213)).version, 10);
  assert.throws(() => qrMatrix('z'.repeat(400)), /too_long/);
});

test('matrices match the recorded, cross-checked fingerprints', () => {
  assert.equal(fingerprint(qrMatrix('https://drawesome.art/ist?=sunny_otter_42', { mask: 3 })), '94591f2ea8b5c18179e4a4a5ec7bfa7ba3dd0fca6977f534cc17340a5e9ad3d0');
  assert.equal(fingerprint(qrMatrix('z'.repeat(213), { mask: 1 })), '7ee583c662b8cebf490eb6cf806e9484779cb44be206025af7f9733a0617ddc8');
});
