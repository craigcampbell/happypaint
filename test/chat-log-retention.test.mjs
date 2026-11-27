// Chat audit log retention per line (server/chatLogRetention.js; chat spec 4.4, step 4a, 10.1): a log with lines older
// and newer than the TTL keeps only the newer ones; the rewrite is atomic and never loses a line appended meanwhile;
// an untouched old log is still deleted whole.
//   node --test test/chat-log-retention.test.mjs
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { keptOffset, sweepChatLogDir, trimChatLog } from '../server/chatLogRetention.js';

const DAY = 86_400_000;
const NOW = Date.now();
const CUTOFF = NOW - 90 * DAY;
const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'chat-log-retention-'));
  dirs.push(dir);
  return dir;
}
const line = (daysAgo, message) => `${JSON.stringify({ ts: NOW - daysAgo * DAY, room: 'ROOM', userId: 'u1', profileId: null, name: 'Sam', message })}\n`;
const lines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).message);

test('a log with lines older and newer than the TTL keeps only the newer ones', async () => {
  const dir = scratch();
  const file = join(dir, 'ROOM.jsonl');
  writeFileSync(file, line(120, 'very old') + line(95, 'old') + line(91, 'just old') + line(89, 'kept 1') + line(2, 'kept 2') + line(0, 'kept 3'));
  const counts = await sweepChatLogDir(dir, CUTOFF);
  assert.deepEqual(counts, { deleted: 0, trimmed: 1, removed: 0, kept: 0, busy: 0, missing: 0 });
  assert.deepEqual(lines(file), ['kept 1', 'kept 2', 'kept 3']);
  assert.deepEqual(readdirSync(dir), ['ROOM.jsonl'], 'no temporary file is left');
  // Nothing older than the TTL: nothing changes (not even the file's time).
  const before = readFileSync(file, 'utf8');
  assert.equal(await trimChatLog(file, CUTOFF), 'kept');
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('an untouched old log is deleted whole; a recently touched log whose lines all expired is removed', async () => {
  const dir = scratch();
  const old = join(dir, 'OLD.jsonl');
  writeFileSync(old, line(200, 'a') + line(100, 'b'));
  utimesSync(old, (NOW - 100 * DAY) / 1000, (NOW - 100 * DAY) / 1000);
  const scrubbed = join(dir, 'SCRUB.jsonl'); // rewritten recently (an erasure scrub), every line old
  writeFileSync(scrubbed, line(150, '[deleted]') + line(120, 'x'));
  const fresh = join(dir, 'NEW.jsonl');
  writeFileSync(fresh, line(1, 'hello'));
  const counts = await sweepChatLogDir(dir, CUTOFF);
  assert.equal(counts.deleted, 1);
  assert.equal(counts.removed, 1);
  assert.equal(counts.kept, 1);
  assert.equal(existsSync(old), false);
  assert.equal(existsSync(scrubbed), false);
  assert.deepEqual(lines(fresh), ['hello']);
});

test('the rewrite never loses a line appended while the log was being read: it waits for the next sweep', async () => {
  const dir = scratch();
  const file = join(dir, 'BUSY.jsonl');
  writeFileSync(file, line(100, 'old') + line(1, 'new'));
  const outcome = await trimChatLog(file, CUTOFF, { afterRead: () => appendFileSync(file, line(0, 'appended meanwhile')) });
  assert.equal(outcome, 'busy');
  assert.deepEqual(lines(file), ['old', 'new', 'appended meanwhile']);
  assert.deepEqual(readdirSync(dir), ['BUSY.jsonl'], 'its temporary file is removed');
  assert.equal(await trimChatLog(file, CUTOFF), 'trimmed');
  assert.deepEqual(lines(file), ['new', 'appended meanwhile']);
});

test('unreadable lines: a broken line among old ones goes with them; a broken tail is kept', async () => {
  const dir = scratch();
  const file = join(dir, 'BROKEN.jsonl');
  writeFileSync(file, `not json\n${line(100, 'old')}{"half": \n${line(1, 'new')}{"ts": "x"\n`);
  assert.equal(await trimChatLog(file, CUTOFF), 'trimmed');
  assert.deepEqual(readFileSync(file, 'utf8').split('\n').filter(Boolean), [line(1, 'new').trim(), '{"ts": "x"']);
});

test('the binary search agrees with a straight scan on random logs', () => {
  for (let round = 0; round < 300; round += 1) {
    const n = Math.floor(Math.random() * 40);
    let day = 200;
    let text = '';
    for (let i = 0; i < n; i += 1) {
      day -= Math.random() * 12;
      text += Math.random() < 0.08 ? 'garbage\n' : line(Math.max(day, 0), `m${i}`);
    }
    // The rule, straight: keep from the first readable line at or after the cutoff; with none, keep the unreadable
    // lines after the last readable one; with none of those either, keep nothing.
    const parts = text.split('\n').slice(0, -1);
    const tsAt = (i) => { try { const v = JSON.parse(parts[i]).ts; return Number.isFinite(v) ? v : null; } catch { return null; } };
    const starts = parts.map((_, i) => parts.slice(0, i).reduce((n, p) => n + p.length + 1, 0));
    let expected = text.length;
    const kept = parts.findIndex((_, i) => tsAt(i) !== null && tsAt(i) >= CUTOFF);
    if (kept >= 0) expected = starts[kept];
    else {
      let lastReadable = -1;
      parts.forEach((_, i) => { if (tsAt(i) !== null) lastReadable = i; });
      if (lastReadable + 1 < parts.length) expected = starts[lastReadable + 1];
    }
    assert.equal(keptOffset(text, CUTOFF), expected, text);
  }
});

test('a temporary file left by a crash is cleaned up after an hour', async () => {
  const dir = scratch();
  const stale = join(dir, 'ROOM.jsonl.123.abc.tmp');
  const recent = join(dir, 'ROOM.jsonl.124.abd.tmp');
  writeFileSync(stale, 'x');
  writeFileSync(recent, 'y');
  utimesSync(stale, (NOW - 2 * 3_600_000) / 1000, (NOW - 2 * 3_600_000) / 1000);
  await sweepChatLogDir(dir, CUTOFF);
  assert.deepEqual(readdirSync(dir), ['ROOM.jsonl.124.abd.tmp']);
});
