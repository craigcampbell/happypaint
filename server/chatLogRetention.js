// Chat audit log retention (chat spec 4.4, step 4a): "kept for 90 days" true for every line, not only for rooms
// that go quiet. The sweep (server.js sweepChatLogs, every 6 hours) does two things per room log in
// DATA_DIR/.chatlog/<CODE>.jsonl:
//   - a log untouched for the whole TTL is deleted, as before;
//   - a log whose first line is older than the TTL is rewritten without its expired lines (a busy room's log was
//     otherwise bounded only by the 2 MB trim in appendChatAudit).
//
// Logs are append-only and in time order, so the expired lines are a prefix: the first kept line is found by a binary
// search over the line starts (a handful of JSON.parse calls, not one per line), and the rest is written to a
// temporary file and renamed over the log. Reads and writes are async; one file is handled per tick. The rename is
// the only synchronous step, and it happens only if the log has not changed since it was read (server.js appends with
// appendFileSync on the same thread, and the erasure scrub rewrites with writeFileSync), so no appended or scrubbed
// line is ever lost: a changed log simply waits for the next sweep.
import { promises as fsp, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

const tsOf = (line) => {
  try {
    const ts = JSON.parse(line)?.ts;
    return Number.isFinite(ts) ? ts : null;
  } catch {
    return null;
  }
};

// The character offset where the kept part of `text` starts: the first line whose ts is at or after `cutoff`.
// text.length when every line is older. A line with no readable ts goes with the old lines when a kept line follows
// it, and is kept when only unreadable lines follow it (a tail still being written is never cut).
export function keptOffset(text, cutoff) {
  const starts = [0];
  for (let at = text.indexOf('\n'); at !== -1 && at + 1 < text.length; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
  const lineAt = (i) => {
    const end = text.indexOf('\n', starts[i]);
    return text.slice(starts[i], end === -1 ? text.length : end);
  };
  // Binary search for the first line with ts >= cutoff; unreadable lines borrow the verdict of the next readable one.
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    let probe = mid;
    let ts = null;
    while (probe < starts.length && (ts = tsOf(lineAt(probe))) === null) probe += 1;
    if (ts === null || ts >= cutoff) hi = mid;
    else lo = probe + 1;
  }
  // Skip unreadable lines up to the first readable kept one, if there is one.
  let first = lo;
  while (first < starts.length && tsOf(lineAt(first)) === null) first += 1;
  if (first < starts.length) lo = first;
  return lo >= starts.length ? text.length : starts[lo];
}

// Rewrites one log without its lines older than `cutoff`. Returns 'kept' (nothing expired), 'trimmed', 'removed'
// (every line expired), 'busy' (the log changed while it was read; the next sweep tries again) or 'missing'.
// `afterRead` (tests) runs once the log has been read, before anything is written.
export async function trimChatLog(file, cutoff, { afterRead = null } = {}) {
  let before;
  let text;
  try {
    before = await fsp.stat(file);
    // Only the first line decides whether the file needs reading at all.
    const handle = await fsp.open(file, 'r');
    let head = '';
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
      head = buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
    const firstEnd = head.indexOf('\n');
    const firstTs = tsOf(firstEnd === -1 ? head : head.slice(0, firstEnd));
    if (firstTs !== null && firstTs >= cutoff) return 'kept';
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return 'missing';
  }
  const offset = keptOffset(text, cutoff);
  if (offset === 0) return 'kept';
  if (afterRead) afterRead();
  const kept = text.slice(offset);
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    if (kept.trim()) await fsp.writeFile(tmp, kept.endsWith('\n') ? kept : `${kept}\n`);
    // Synchronous from here: nothing can append between this check and the rename.
    const now = statSync(file);
    if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) {
      await fsp.unlink(tmp).catch(() => {});
      return 'busy';
    }
    if (!kept.trim()) {
      await fsp.unlink(file);
      return 'removed';
    }
    renameSync(tmp, file);
    return 'trimmed';
  } catch {
    await fsp.unlink(tmp).catch(() => {});
    return 'busy';
  }
}

// The whole sweep over a log directory: untouched logs older than the TTL are deleted, the rest lose their expired
// lines. One file per tick. Returns counts by outcome.
export async function sweepChatLogDir(dir, cutoff) {
  const counts = { deleted: 0, trimmed: 0, removed: 0, kept: 0, busy: 0, missing: 0 };
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return counts; }
  // A rewrite interrupted by a crash leaves its temporary file: gone after an hour.
  for (const f of names.filter((name) => /\.jsonl\.\d+\.[0-9a-z]+\.tmp$/.test(name))) {
    try {
      const st = await fsp.stat(join(dir, f));
      if (Date.now() - st.mtimeMs > 3_600_000) await fsp.unlink(join(dir, f));
    } catch { /* gone already */ }
  }
  const files = names.filter((f) => f.endsWith('.jsonl'));
  for (const f of files) {
    const path = join(dir, f);
    try {
      const st = await fsp.stat(path);
      if (st.mtimeMs < cutoff) {
        await fsp.unlink(path);
        counts.deleted += 1;
      } else {
        counts[await trimChatLog(path, cutoff)] += 1;
      }
    } catch {
      counts.missing += 1; // a locked or vanished file just waits for the next sweep
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  return counts;
}
