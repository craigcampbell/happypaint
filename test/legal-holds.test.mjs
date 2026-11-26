/* eslint-env node */
// Legal holds (chat spec D19, 4.7, 10.1): preserve copies the report with its evidence and doodle images; the
// sweep deletes a hold only once it has expired (30 days for a CyberTipline hold without its number, a year once the
// number is recorded, 90 days renewable for the others); account erasure never touches a hold.
//
//   node --test test/legal-holds.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { chatAuthorKey, scrubChatReports } from '../server/chatPipeline.js';
import { createLegalHolds, LEGAL_HOLD_MS, registerLegalHolds } from '../server/legalHolds.js';

const DAY = 86_400_000;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
const quiet = { info() {}, warn() {}, error() {} };

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-legal-holds-'));
  const evidenceDir = join(dir, '.evidence');
  mkdirSync(evidenceDir);
  return { dir, evidenceDir, done: () => rmSync(dir, { recursive: true, force: true }) };
}
function clock(start = Date.UTC(2026, 10, 26, 12)) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}
function chatReport(id = 'rep_abc123') {
  return {
    id, room: 'FRND2345', kind: 'chat', reason: 'auto: room chat, safety concern: AI check: grooming', source: 'auto',
    reporterName: 'auto-mod', ts: Date.UTC(2026, 10, 26, 11), status: 'open', urgent: true,
    chat: { mode: 'checked', verdict: 'report', category: 'grooming', model: 'anthropic/claude-haiku-5.5', sender: { key: 'pb:sender1', name: 'Sam' } },
    chatContext: [
      { name: 'Lee', message: 'hi', ts: 1, k: chatAuthorKey('other1') },
      { name: 'Sam', message: 'is anyone home with you', ts: 2, k: chatAuthorKey('sender1'), held: true },
      { name: 'Sam', message: '(doodle)', ts: 3, doodle: 'd_1', k: chatAuthorKey('sender1') },
    ],
    evidence: { file: 'rep_abc123.png', mime: 'image/png' },
  };
}

test('construction and an empty list do no I/O', () => {
  const s = scratch();
  try {
    const holds = createLegalHolds(s.dir, { log: quiet });
    assert.deepEqual(holds.list(), []);
    assert.equal(existsSync(join(s.dir, '.legal-holds')), false);
  } finally { s.done(); }
});

test('preserve copies the report, its evidence image and its doodle images; the file is 0600 in a 0700 folder', () => {
  const s = scratch();
  try {
    writeFileSync(join(s.evidenceDir, 'rep_abc123.png'), PNG);
    const now = clock();
    const holds = createLegalHolds(s.dir, { now, evidenceDir: s.evidenceDir, doodleImage: (id) => (id === 'd_1' ? 'data:image/png;base64,AAAA' : null), log: quiet });
    const report = chatReport();
    const summary = holds.preserve(report, 'cybertipline');
    assert.equal(summary.id, 'rep_abc123');
    assert.equal(summary.awaitingNumber, true);
    assert.equal(summary.expiresAt, now() + LEGAL_HOLD_MS.awaitingNumber);
    const file = join(s.dir, '.legal-holds', 'rep_abc123.json');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(join(s.dir, '.legal-holds')).mode & 0o777, 0o700);
    const hold = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(hold.report.chatContext[1], report.chatContext[1]);
    assert.equal(hold.report.chatContext[2].doodleImage, 'data:image/png;base64,AAAA');
    assert.equal(hold.evidenceImage.base64, PNG.toString('base64'));
    assert.equal(hold.evidenceImage.sha256, createHash('sha256').update(PNG).digest('hex'));
    // A copy: changing (or evicting) the live report later changes nothing in the hold.
    report.chatContext = [];
    report.chat.sender = { key: null, name: '[deleted account]' };
    rmSync(join(s.evidenceDir, 'rep_abc123.png'));
    const full = holds.get('rep_abc123');
    assert.equal(full.report.chat.sender.key, 'pb:sender1');
    assert.equal(full.report.chatContext.length, 3);
    // The author keys stay in the file (erasure counts by them) but never reach a client.
    assert.equal(full.report.chatContext.some((line) => 'k' in line), false);
    assert.equal(full.report.chatContext[1].message, 'is anyone home with you');
    assert.equal(readFileSync(join(holds.dir, 'rep_abc123.json'), 'utf8').includes(chatAuthorKey('sender1')), true);
    // A second preserve while it holds is refused; bad input is refused.
    assert.throws(() => holds.preserve(chatReport(), 'legal_claim'), { status: 409, code: 'already_held' });
    assert.throws(() => holds.preserve(chatReport('rep_other1'), 'because'), { status: 400, code: 'bad_reason' });
    assert.throws(() => holds.preserve({ ...chatReport(), id: '../../etc' }, 'legal_claim'), { status: 400, code: 'bad_id' });
  } finally { s.done(); }
});

test('a CyberTipline hold lapses after 30 days without its number, and lasts a year once it is recorded', async () => {
  const s = scratch();
  try {
    const now = clock();
    const holds = createLegalHolds(s.dir, { now, log: quiet });
    holds.preserve(chatReport('rep_lapse1'), 'cybertipline');
    holds.preserve(chatReport('rep_kept1'), 'cybertipline');
    now.advance(10 * DAY);
    assert.throws(() => holds.record('rep_kept1', '12a'), { status: 400, code: 'bad_number' });
    assert.throws(() => holds.record('rep_kept1', '1'.repeat(21)), { status: 400, code: 'bad_number' });
    const recorded = holds.record('rep_kept1', '123456789');
    assert.equal(recorded.cybertipline, '123456789');
    assert.equal(recorded.awaitingNumber, false);
    assert.equal(recorded.expiresAt, now() + 365 * DAY);
    assert.throws(() => holds.renew('rep_kept1'), { status: 409, code: 'not_renewable' });
    now.advance(20 * DAY + 1);
    assert.equal(await holds.sweep(), 1, 'the hold without a number lapsed');
    assert.deepEqual(holds.list().map((h) => h.id), ['rep_kept1']);
    now.advance(344 * DAY);
    assert.equal(await holds.sweep(), 0, 'still inside the year');
    now.advance(2 * DAY);
    assert.equal(await holds.sweep(), 1, 'deleted after the year');
    assert.deepEqual(holds.list(), []);
    // After it lapsed the report can be preserved again.
    assert.equal(holds.preserve(chatReport('rep_lapse1'), 'legal_claim').reason, 'legal_claim');
  } finally { s.done(); }
});

test('law enforcement and legal claim holds last 90 days and can be renewed', async () => {
  const s = scratch();
  try {
    const now = clock();
    const holds = createLegalHolds(s.dir, { now, log: quiet });
    assert.equal(holds.preserve(chatReport('rep_police1'), 'law_enforcement').expiresAt, now() + 90 * DAY);
    now.advance(80 * DAY);
    const renewed = holds.renew('rep_police1');
    assert.equal(renewed.expiresAt, now() + 90 * DAY);
    now.advance(89 * DAY);
    assert.equal(await holds.sweep(), 0);
    now.advance(2 * DAY);
    assert.equal(await holds.sweep(), 1);
    assert.throws(() => holds.renew('rep_police1'), { status: 404, code: 'no_hold' });
  } finally { s.done(); }
});

test('account erasure does not touch a hold; countFor only counts the holds that mention the account', async () => {
  const s = scratch();
  try {
    const holds = createLegalHolds(s.dir, { authorKey: chatAuthorKey, log: quiet });
    const live = [chatReport('rep_sender1')];
    holds.preserve(live[0], 'cybertipline');
    holds.preserve({ id: 'rep_dm1', kind: 'dm', room: '@MESSAGES', ts: 1, chatContext: [], dm: { parties: [{ key: 'pb:friendA', name: 'A' }, { key: 'pb:friendB', name: 'B' }] } }, 'legal_claim');
    const before = readFileSync(join(s.dir, '.legal-holds', 'rep_sender1.json'));
    assert.equal(await holds.countFor('sender1'), 1, 'the sender');
    assert.equal(await holds.countFor('other1'), 1, 'the author of a context line');
    assert.equal(await holds.countFor('friendB'), 1, 'a friend-message party');
    assert.equal(await holds.countFor('nobody'), 0);
    // The live report is scrubbed by erasure; the hold stays byte for byte.
    assert.equal(scrubChatReports(live, 'sender1'), 1);
    assert.equal(live[0].chat.sender.key, null);
    assert.deepEqual(readFileSync(join(s.dir, '.legal-holds', 'rep_sender1.json')), before);
  } finally { s.done(); }
});

test('an unreadable hold is listed as such and never deleted by the sweep', async () => {
  const s = scratch();
  try {
    const now = clock();
    const holds = createLegalHolds(s.dir, { now, log: quiet });
    holds.preserve(chatReport('rep_fine1'), 'legal_claim');
    writeFileSync(join(s.dir, '.legal-holds', 'rep_broken1.json'), '{not json', { mode: 0o600 });
    now.advance(400 * DAY);
    assert.equal(await holds.sweep(), 1);
    assert.deepEqual(holds.list(), [{ id: 'rep_broken1', unreadable: true }]);
    assert.equal(existsSync(join(s.dir, '.legal-holds', 'rep_broken1.json')), true);
  } finally { s.done(); }
});

test('the admin routes: guarded, no-store, preserve, list, record and renew', async () => {
  const s = scratch();
  const app = express();
  app.use(express.json());
  const reports = [chatReport('rep_route1')];
  const holds = createLegalHolds(s.dir, { log: quiet });
  registerLegalHolds(app, {
    holds, log: quiet, findReport: (id) => reports.find((r) => r.id === id) || null,
    adminGuard: (req, res) => { if (req.get('x-admin-key') === 'k') return true; res.status(401).json({ error: 'unauthorized' }); return false; },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, key = 'k' } = {}) => fetch(base + path, {
    method, headers: { 'x-admin-key': key, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  try {
    assert.equal((await call('/api/admin/legal-holds', { key: 'wrong' })).status, 401);
    assert.equal((await call('/api/admin/reports/rep_route1/preserve', { method: 'POST', body: { reason: 'cybertipline' }, key: 'wrong' })).status, 401);
    assert.equal(existsSync(join(s.dir, '.legal-holds')), false);
    assert.equal((await call('/api/admin/reports/rep_nothere/preserve', { method: 'POST', body: { reason: 'cybertipline' } })).status, 404);
    const made = await call('/api/admin/reports/rep_route1/preserve', { method: 'POST', body: { reason: 'cybertipline' } });
    assert.equal(made.status, 201);
    assert.equal(made.headers.get('cache-control'), 'private, no-store');
    assert.equal((await call('/api/admin/reports/rep_route1/preserve', { method: 'POST', body: { reason: 'cybertipline' } })).status, 409);
    const listed = await (await call('/api/admin/legal-holds')).json();
    assert.equal(listed.holds.length, 1);
    assert.equal(listed.holds[0].awaitingNumber, true);
    assert.equal('report' in listed.holds[0], false, 'the list carries no report text');
    assert.equal((await call('/api/admin/legal-holds/rep_route1', { method: 'PATCH', body: { cybertipline: 'abc' } })).status, 400);
    const recorded = await call('/api/admin/legal-holds/rep_route1', { method: 'PATCH', body: { cybertipline: '987654' } });
    assert.equal(recorded.status, 200);
    assert.equal((await recorded.json()).hold.cybertipline, '987654');
    assert.equal((await call('/api/admin/legal-holds/rep_route1', { method: 'PATCH', body: { renew: true } })).status, 409);
    const full = await (await call('/api/admin/legal-holds/rep_route1')).json();
    assert.equal(full.hold.report.chat.sender.key, 'pb:sender1');
    assert.equal((await call('/api/admin/legal-holds/..%2Fx')).status, 400);
  } finally {
    await new Promise((done) => server.close(done));
    s.done();
  }
});
