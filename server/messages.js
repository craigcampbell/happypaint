// Friend messages: short text messages between two accounts that accepted each
// other as friends. One JSON file per pair under DATA_DIR/.messages/, named by
// the pair's shared friend-room code, so a removed friendship's thread is
// unreachable by construction (re-friending mints a new code).
//
// The limits are constants on purpose: the public copy states "90 days", and a
// deploy setting must never be able to make that false. Tests pass small values.
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { cleanMessage, gateMessage, MESSAGE_MAX } from './messageGate.js';

const LIMITS = Object.freeze({ maxThreads: 2000, perThread: 100, retentionMs: 90 * 86_400_000 });
const KEY = /^[A-HJ-NP-Z2-9]{8}$/;
const FRIEND_CODE = /^[A-HJ-NP-Z2-9]{12}$/;
const THREAD_FILE = /^([A-HJ-NP-Z2-9]{8})\.json$/;
const CLIENT_ID = /^[a-f0-9]{16,32}$/;
const FLAGS = ['contact', 'concern'];
const PREVIEW_CHARS = 80;
const CONTEXT_CHARS = 24_000;

export class MessageError extends Error {
  constructor(status, code, detail) { super(code); this.status = status; this.code = code; this.detail = detail; }
}

const unavailable = () => new MessageError(503, 'messages_unavailable');
const chars = (text) => [...String(text || '')].length;
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

// The two profile ids of a pair as sorted strings, or null when they are not two different ids.
function sortPair(pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  const members = pair.map((id) => (typeof id === 'string' || typeof id === 'number' ? String(id) : '')).sort();
  return members[0] && members[1] && members[0] !== members[1] ? members : null;
}
const samePair = (a, b) => Boolean(a && b) && a[0] === b[0] && a[1] === b[1];

// A thread file written by this release, checked field by field. Anything else
// is not served: it is deleted at boot (or left alone when a newer release wrote it).
function validThread(data, key) {
  if (!data || typeof data !== 'object' || data.v !== 1 || data.key !== key) return false;
  const members = sortPair(data.members);
  if (!members || !samePair(members, data.members)) return false;
  if (!isCount(data.seq) || !Number.isFinite(data.createdAt)) return false;
  if (!Array.isArray(data.read) || data.read.length !== 2 || !data.read.every((n) => isCount(n) && n <= data.seq)) return false;
  if (!Array.isArray(data.client) || data.client.length !== 2
      || !data.client.every((c) => c === null || (c && typeof c.id === 'string' && CLIENT_ID.test(c.id) && isCount(c.msg)))) return false;
  if (!Array.isArray(data.messages)) return false;
  let last = 0;
  for (const m of data.messages) {
    if (!m || typeof m !== 'object' || !Number.isSafeInteger(m.id) || m.id <= last || m.id > data.seq) return false;
    if ((m.from !== 0 && m.from !== 1) || !Number.isFinite(m.ts)) return false;
    if (m.kind === undefined ? typeof m.text !== 'string' : m.kind !== 'invite' || m.text !== undefined) return false;
    if (m.flags !== undefined && (!Array.isArray(m.flags) || !m.flags.every((f) => FLAGS.includes(f)))) return false;
    last = m.id;
  }
  return true;
}

// What the store keeps in memory for one thread. Message bodies stay on disk.
function summarize(thread) {
  const { messages } = thread;
  const first = messages[0];
  const last = messages[messages.length - 1];
  const unread = [0, 1].map((i) => messages.filter((m) => m.from !== i && m.id > thread.read[i]).length);
  return {
    members: thread.members,
    seq: thread.seq,
    read: [...thread.read],
    firstTs: first ? first.ts : null,
    lastTs: last ? last.ts : null,
    lastFrom: last ? last.from : null,
    lastKind: last ? last.kind || 'text' : null,
    preview: last && !last.kind ? [...last.text].slice(0, PREVIEW_CHARS).join('') : '',
    unread,
  };
}

const wire = (m, me) => ({ id: m.id, mine: m.from === me, kind: m.kind || 'text', text: m.kind ? '' : m.text || '', ts: m.ts });

export function createMessages(dataDir, { now = Date.now, maxThreads = LIMITS.maxThreads, perThread = LIMITS.perThread, retentionMs = LIMITS.retentionMs } = {}) {
  const dir = join(dataDir, '.messages');
  const fileOf = (key) => join(dir, `${key}.json`);
  const index = new Map(); // key -> summary
  const byProfile = new Map(); // profile id -> Set of keys, for scrub
  const future = new Map(); // key -> members (or null) of a file a newer release wrote: never served, never overwritten
  const stuck = new Set(); // names of bad files that could not be deleted
  let ok = true;
  let warnedFull = false;

  function track(key, summary) {
    const old = index.get(key);
    if (old) for (const id of old.members) byProfile.get(id)?.delete(key);
    if (summary) {
      index.set(key, summary);
      for (const id of summary.members) {
        if (!byProfile.has(id)) byProfile.set(id, new Set());
        byProfile.get(id).add(key);
      }
    } else index.delete(key);
    for (const id of old?.members || []) if (byProfile.get(id)?.size === 0) byProfile.delete(id);
  }
  // Delete a file; missing is fine. Returns false when it is still there.
  function remove(path) {
    try { unlinkSync(path); return true; } catch (err) { return err.code === 'ENOENT'; }
  }

  // Boot: index every valid thread. An invalid file is useless to both people
  // and would block account deletion, so it is deleted, except a file that a
  // newer release wrote (numeric v above 1), which is left untouched so a
  // rollback cannot wipe every conversation.
  let names = null;
  try { names = readdirSync(dir); } catch (err) {
    if (err.code !== 'ENOENT') { ok = false; console.error('[messages] the message directory could not be read; friend messages are unavailable'); }
  }
  for (const name of names || []) {
    const match = THREAD_FILE.exec(name);
    let data = null;
    if (match) { try { data = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { data = null; } }
    if (match && validThread(data, match[1])) { track(match[1], summarize(data)); continue; }
    if (match && typeof data?.v === 'number' && data.v > 1) { future.set(match[1], Array.isArray(data.members) ? data.members.map(String) : null); continue; }
    if (!remove(join(dir, name))) stuck.add(name);
  }
  if (stuck.size) console.error(`[messages] ${stuck.size} unreadable message file(s) could not be deleted; account deletion will fail until these files are removed`);

  function ensure() { if (!ok) throw unavailable(); }
  // The stored thread, or null when there is none. Throws when it cannot be read.
  function load(key) {
    let data;
    try { data = JSON.parse(readFileSync(fileOf(key), 'utf8')); } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw unavailable();
    }
    if (!validThread(data, key)) throw unavailable();
    return data;
  }
  function write(thread) {
    const file = fileOf(thread.key);
    const tmp = `${file}.tmp`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify(thread), { mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      remove(tmp);
      throw unavailable();
    }
    track(thread.key, summarize(thread));
  }
  function drop(key) {
    if (!remove(fileOf(key))) return false;
    track(key, null);
    return true;
  }
  const fresh = (t) => (m) => t - m.ts < retentionMs;
  // The thread of exactly this pair: { members, me, summary }, or null. A stored
  // thread whose members differ is stale and is deleted.
  function thread(key, pair, profileId) {
    const members = KEY.test(String(key)) ? sortPair(pair) : null;
    const me = members ? members.indexOf(String(profileId)) : -1;
    if (me < 0) return null;
    const summary = index.get(key);
    if (summary && !samePair(summary.members, members)) {
      if (!drop(key)) throw unavailable();
      return { members, me, summary: null };
    }
    return { members, me, summary: summary || null };
  }

  function meta(key, profileId, pair = null) {
    ensure();
    const summary = index.get(key);
    const me = summary ? summary.members.indexOf(String(profileId)) : -1;
    if (me < 0 || (pair && !samePair(sortPair(pair), summary.members))) return null;
    return {
      unread: summary.unread[me],
      lastTs: summary.lastTs,
      lastMine: summary.lastFrom === null ? null : summary.lastFrom === me,
      lastKind: summary.lastKind,
      preview: summary.preview,
      seq: summary.seq,
    };
  }

  function read(key, pair, profileId, after = 0) {
    ensure();
    const found = thread(key, pair, profileId);
    if (!found?.summary) return { messages: [], last: 0 };
    const from = isCount(after) ? after : 0;
    if (from >= found.summary.seq) return { messages: [], last: found.summary.seq };
    const data = load(key);
    if (!data) { track(key, null); return { messages: [], last: 0 }; }
    // A message past retention is never shown, even before the next write or sweep removes it.
    const live = fresh(now());
    return { messages: data.messages.filter((m) => m.id > from && live(m)).map((m) => wire(m, found.me)), last: data.seq };
  }

  function append(key, pair, profileId, { kind = 'text', text = '', flags = [], clientId = null } = {}) {
    ensure();
    if (kind !== 'text' && kind !== 'invite') throw new TypeError('kind');
    if (kind === 'text' && (typeof text !== 'string' || !text)) throw new TypeError('text');
    const found = thread(key, pair, profileId);
    if (!found) throw new MessageError(404, 'thread_unavailable');
    if (future.has(key)) throw unavailable();
    const { members, me } = found;
    let data = found.summary ? load(key) : null;
    if (found.summary && !data) track(key, null);
    if (!data) {
      if (index.size >= maxThreads) throw new MessageError(507, 'messages_full');
      data = { v: 1, key, members, createdAt: now(), seq: 0, read: [0, 0], client: [null, null], messages: [] };
    }
    const retry = typeof clientId === 'string' && CLIENT_ID.test(clientId) ? clientId : null;
    if (retry && data.client[me]?.id === retry) {
      const earlier = data.messages.find((m) => m.id === data.client[me].msg);
      if (earlier) return { message: wire(earlier, me), duplicate: true };
    }
    const t = now();
    const id = data.seq + 1;
    const marks = Array.isArray(flags) ? FLAGS.filter((f) => flags.includes(f)) : [];
    const message = { id, from: me, ts: t, ...(kind === 'invite' ? { kind: 'invite' } : { text }), ...(marks.length ? { flags: marks } : {}) };
    const created = !index.has(key);
    data.messages = [...data.messages, message].filter(fresh(t)).slice(-perThread);
    data.seq = id;
    data.read = data.read.map((n, i) => (i === me ? id : n));
    if (retry) data.client = data.client.map((c, i) => (i === me ? { id: retry, msg: id } : c));
    write(data);
    if (created && !warnedFull && index.size >= Math.ceil(maxThreads * 0.9)) {
      warnedFull = true;
      console.warn(`[messages] ${index.size} of ${maxThreads} conversations are in use; new ones are refused at the cap`);
    }
    return { message: wire(message, me), duplicate: false };
  }

  function markRead(key, pair, profileId, upTo) {
    ensure();
    const found = thread(key, pair, profileId);
    if (!found?.summary) return 0;
    const { me, summary } = found;
    const target = Math.min(isCount(upTo) ? upTo : 0, summary.seq);
    if (target > summary.read[me]) {
      const data = load(key);
      if (!data) { track(key, null); return 0; }
      data.read = data.read.map((n, i) => (i === me ? Math.max(n, Math.min(target, data.seq)) : n));
      write(data);
    }
    return index.get(key)?.unread[me] ?? 0;
  }

  // The last `limit` stored messages, oldest first, for a report snapshot. Built
  // on the server only; a client never supplies report context.
  function context(key, pair, limit = 20) {
    ensure();
    const members = KEY.test(String(key)) ? sortPair(pair) : null;
    const summary = members ? index.get(key) : null;
    if (!summary || !samePair(summary.members, members)) return [];
    const data = load(key);
    if (!data) return [];
    const count = Number.isSafeInteger(limit) && limit > 0 ? limit : 20;
    const lines = data.messages.filter(fresh(now())).slice(-count)
      .map((m) => ({ from: m.from, ts: m.ts, kind: m.kind || 'text', text: m.kind ? '' : m.text, flags: m.flags ? [...m.flags] : [] }));
    let total = lines.reduce((n, m) => n + chars(m.text), 0);
    while (total > CONTEXT_CHARS && lines.length) total -= chars(lines.shift().text);
    return lines;
  }

  // The friendship ended: delete the pair's thread. A file a newer release
  // wrote is not indexed and is left alone.
  function close(key) {
    ensure();
    if (!index.has(key)) return;
    if (!drop(key)) throw unavailable();
  }

  // Account deletion: every thread the account is in, for both people.
  function scrub(profileId) {
    ensure();
    const id = String(profileId);
    for (const name of [...stuck]) if (remove(join(dir, name))) stuck.delete(name);
    let removed = 0;
    let failed = false;
    const keys = new Set(byProfile.get(id) || []);
    for (const [key, summary] of index) if (summary.members.includes(id)) keys.add(key);
    for (const key of keys) {
      if (drop(key)) removed += 1;
      else failed = true;
    }
    // A file a newer release wrote is otherwise left alone, but not when the
    // person in it asked for their account to be deleted.
    for (const [key, members] of [...future]) {
      if (!members?.includes(id)) continue;
      if (remove(fileOf(key))) { future.delete(key); removed += 1; } else failed = true;
    }
    if (failed || stuck.size) throw unavailable();
    return removed;
  }

  // `isLivePair(key, members)` false deletes the thread (the friendship ended);
  // null means retention only. One thread failing never stops the others.
  function sweep(isLivePair) {
    ensure();
    let removed = 0;
    let trimmed = 0;
    for (const [key, summary] of [...index]) {
      try {
        if (typeof isLivePair === 'function' && !isLivePair(key, [...summary.members])) {
          if (drop(key)) removed += 1;
          continue;
        }
        const t = now();
        if (summary.firstTs !== null && t - summary.firstTs < retentionMs) continue;
        const data = load(key);
        if (!data) { track(key, null); continue; }
        const keep = data.messages.filter(fresh(t));
        if (!keep.length) {
          if (drop(key)) removed += 1;
        } else if (keep.length < data.messages.length) {
          write({ ...data, messages: keep });
          trimmed += 1;
        }
      } catch { /* the next sweep tries this thread again */ }
    }
    return { removed, trimmed };
  }

  return {
    available: () => ok,
    meta, read, append, markRead, context, close, scrub, sweep,
    stats: () => ({ threads: index.size, available: ok, degraded: stuck.size > 0, retentionMs }),
  };
}

// ---- Routes ------------------------------------------------------------------

const DAY = 86_400_000;
const HOUR = 3_600_000;
const DELETED = '[deleted account]';
// New automatic reports an hour, one budget per kind and two scopes. Each sender account has its own, so one
// person's many accounts cannot use up the room a real report needs; the site-wide one is a valve that keeps a
// flood from pushing people's own reports out of the moderators' queue. The kinds are separate, so ordinary
// flagged talk ("signals") never touches the room for a blocked word or an alert phrase. Adding lines to a report
// that is still open spends nothing. A report a budget holds back is not lost: it waits, with any refused
// message, and the thread's next message of any kind or the retry every few minutes files it.
export const AUTO_REPORT_CAPS = Object.freeze({
  blocked: Object.freeze({ sender: 4, site: 90 }),
  alert: Object.freeze({ sender: 4, site: 60 }),
  signals: Object.freeze({ sender: 4, site: 20 }),
});
// A second budget a strong report may use once its kind's usual one is full (gate round 3, SAFE2-10 and ORD2-22). The
// gate calls a report strong unless it came only from a known-ambiguous rule (everyday exaggeration, a bare disclosure,
// a death phrase games use too), so ordinary talk that trips those rules, however much of it, never delays a clear
// grooming, self-harm or contact report: not site-wide, and not for a child whose own everyday talk filed the first four.
export const STRONG_REPORT_RESERVE = Object.freeze({
  blocked: Object.freeze({ sender: 4, site: 40 }),
  alert: Object.freeze({ sender: 4, site: 40 }),
});
export const HELD_REPORT_RETRY_MS = 5 * 60_000;
const MAX_TRACKED = 5000; // per map: every stamp, held report and refused line here lives in memory only
const FIRST_LINES = 20; // lines in an automatic report's first snapshot
const MAX_LINES = 100; // lines an open automatic report can grow to
const REFUSED_KEPT = 3; // a sender's last refused messages in a thread, shown in the signals report

const reasonOf = (kind, parts) => (kind === 'blocked' ? `blocked words: ${parts.join(', ')}`
  : kind === 'alert' ? `safety concern: ${parts.join('; ')}`
    : `repeated contact or concern signals (latest: ${parts.at(-1)})`);
const union = (a, b) => [...new Set([...a, ...b])];

// The automatic reports of one registration. `ctx` is a resolved thread (see resolve() below): the sender, the
// pair, both names and the stored conversation. Refused messages are never stored or delivered; the moderator's
// copy of a report is the only place they are kept, and the lines held here wait for that copy in memory.
function createAutoReports({ now, fileReport, updateReport, warn }) {
  const last = new Map(); // `${kind}:${key}:${pid}` -> { ts, id, parts }: the report that sender last caused of that kind there
  const held = new Map(); // same key -> { ctx, kind, parts, urgent, lines, strong }: a report a budget held back
  const refused = new Map(); // `${key}:${pid}` -> [{ text, ts }]: that sender's last refused messages in that thread
  const spent = new Map(); // budget key -> report times inside the last hour
  const keep = (map) => { if (map.size > MAX_TRACKED) map.delete(map.keys().next().value); };

  // Spends one report from the first of these scope sets with room in every scope; returns the full scope or null.
  function spend(t, scopes) {
    const windows = scopes.map(([key]) => (spent.get(key) || []).filter((ts) => t - ts < HOUR));
    const full = scopes.find(([, cap], i) => windows[i].length >= cap);
    scopes.forEach(([key], i) => {
      if (!full) windows[i].push(t);
      if (windows[i].length) spent.set(key, windows[i]); else spent.delete(key);
    });
    return full || null;
  }
  function takeBudget(kind, pid, strong) {
    const t = now();
    const caps = AUTO_REPORT_CAPS[kind];
    let full = spend(t, [[`${kind}:site`, caps.site, 'site'], [`${kind}:${pid}`, caps.sender, 'sender']]);
    const reserve = strong ? STRONG_REPORT_RESERVE[kind] : null;
    if (full && reserve) {
      warn(kind, full[2], 'reserve');
      full = spend(t, [[`${kind}:reserve:site`, reserve.site, 'reserve site'], [`${kind}:reserve:${pid}`, reserve.sender, 'reserve sender']]);
    }
    if (spent.size > MAX_TRACKED) for (const [key, times] of spent) if (!times.some((ts) => t - ts < HOUR)) spent.delete(key);
    if (full) warn(kind, full[2], 'held');
    return !full;
  }
  const refusedLine = (ctx, text, ts = now()) => ({ name: ctx.names[ctx.mine], message: text, ts, by: ctx.mine, refused: true });
  // The stored conversation and the extra (refused) lines, in time order, the newest `limit`.
  const snapshot = (ctx, extra, limit = FIRST_LINES) => [...ctx.contextLines(limit), ...extra].sort((a, b) => a.ts - b.ts).slice(-limit).map((line) => ({ ...line }));

  function file(ctx, kind, parts, urgent, lines, strong = false) {
    const id = `${kind}:${ctx.key}:${ctx.pid}`;
    if (!takeBudget(kind, ctx.pid, strong)) {
      held.delete(id);
      held.set(id, { ctx, kind, parts, urgent, lines: lines.slice(-MAX_LINES), strong });
      if (held.size > MAX_TRACKED) {
        held.delete(held.keys().next().value);
        console.error('[messages] too many held automatic reports: the oldest was dropped');
      }
      return 'held';
    }
    try {
      const report = fileReport({ kind: 'dm', source: 'auto', urgent, reporterName: 'auto-mod', reason: `auto: friend messages, ${reasonOf(kind, parts)}`,
        chatContext: snapshot(ctx, lines), dm: { reporter: null, about: ctx.mine, parties: ctx.parties.map((party) => ({ ...party })) } });
      last.set(id, { ts: now(), id: report?.id ?? null, kind, parts });
      keep(last);
      return 'filed';
    } catch {
      console.error('[messages] an automatic report could not be filed');
      return 'failed';
    }
  }
  // A later blocked word, alert or signal from the same sender in the same thread the same day: the report that is still
  // open grows (its newer lines and its reason), so the moderator's copy shows the escalation. A closed one is not
  // reopened; the caller files a new report instead (an alert or a blocked word) or nothing (signals, one a day). A signals
  // report's reason names the latest signal.
  function extend(ctx, prev, parts, lines) {
    if (!updateReport || !prev.id) return false;
    const grown = prev.kind === 'signals' ? [...prev.parts.filter((part) => !parts.includes(part)), ...parts] : union(prev.parts, parts);
    const done = updateReport(prev.id, (report) => {
      const context = Array.isArray(report.chatContext) ? report.chatContext : [];
      const seen = new Set(context.map((c) => `${c.ts}|${c.by}|${c.message}`));
      const after = context.at(-1)?.ts ?? 0;
      const newer = snapshot(ctx, lines, MAX_LINES).filter((c) => c.ts >= after && !seen.has(`${c.ts}|${c.by}|${c.message}`));
      report.chatContext = [...context, ...newer].slice(-MAX_LINES);
      report.reason = `auto: friend messages, ${reasonOf(prev.kind, grown)}`.slice(0, 300);
      report.updatedTs = now();
    });
    if (done) prev.parts = grown;
    return Boolean(done);
  }

  return {
    refusedLine,
    // kind: 'blocked' | 'alert' | 'signals'; parts: the matched words (blocked), the alert classes (alert) or what
    // the latest signal was (signals); lines: refused messages to show after the stored conversation; strong: the gate's
    // word that this report may use the reserve (STRONG_REPORT_RESERVE).
    report(ctx, kind, parts, urgent, lines = [], strong = false) {
      const id = `${kind}:${ctx.key}:${ctx.pid}`;
      const pending = held.get(id);
      if (pending) {
        held.delete(id);
        return file(ctx, kind, union(pending.parts, parts), urgent || pending.urgent, [...pending.lines, ...lines], strong || pending.strong);
      }
      const prev = last.get(id);
      if (prev && now() - prev.ts < DAY) {
        if (!updateReport) return 'skipped';
        if (extend(ctx, prev, parts, lines)) return 'updated';
        if (kind === 'signals') return 'skipped'; // one signals report per sender, thread and day
      }
      return file(ctx, kind, parts, urgent, lines, strong);
    },
    // A refused message, kept (in memory, at most three a sender and thread, for a day) for the signals report.
    remember(ctx, text) {
      const id = `${ctx.key}:${ctx.pid}`;
      const t = now();
      const list = [...(refused.get(id) || []).filter((r) => t - r.ts < DAY), { text, ts: t }].slice(-REFUSED_KEPT);
      refused.delete(id);
      refused.set(id, list);
      keep(refused);
    },
    refusedLines(ctx) {
      const t = now();
      return (refused.get(`${ctx.key}:${ctx.pid}`) || []).filter((r) => t - r.ts < DAY).map((r) => refusedLine(ctx, r.text, r.ts));
    },
    // Held reports of one thread (its next message), or of every thread (the retry timer), oldest first.
    retry(key = null) {
      let filed = 0;
      for (const [id, pending] of [...held]) {
        if (key !== null && pending.ctx.key !== key) continue;
        held.delete(id);
        if (file(pending.ctx, pending.kind, pending.parts, pending.urgent, pending.lines, pending.strong) === 'filed') filed += 1;
      }
      return filed;
    },
    held: () => held.size,
    // An account is being deleted: drop its stamps and refused lines, and take its name and key out of any held
    // report (the report itself still files, like a filed report keeps its text: scrubMessageReports).
    forget(profileId) {
      const pid = String(profileId);
      for (const map of [last, refused]) for (const id of [...map.keys()]) if (id.endsWith(`:${pid}`)) map.delete(id);
      for (const id of [...spent.keys()]) if (id.endsWith(`:${pid}`)) spent.delete(id);
      for (const pending of held.values()) {
        const i = pending.ctx.order.indexOf(pid);
        if (i < 0) continue;
        pending.ctx.names[i] = DELETED;
        pending.ctx.parties[i] = { key: null, name: DELETED };
        for (const line of pending.lines) if (line.by === i) line.name = DELETED;
      }
    },
  };
}

// Registered before the global 16 MB body parser, so non-GET routes mount their
// own 4 KB one. Nothing here may call rateOk while registering: the limiter's
// state is declared further down server.js. Every call below runs in a request
// or a timer.
export function registerMessages(app, { store, friends, configured, enabled, handles, identity, ip, isBlocked, rateOk, fileReport, updateReport = null, maskMessage, expireReports, now = Date.now }) {
  const handlesOn = Boolean(handles);
  const reports = createAutoReports({ now, fileReport, updateReport, warn: (kind, scope, outcome) => {
    if (!rateOk(`msg-auto-warn:${kind}:${scope}`, 1, HOUR)) return;
    console.warn(`[messages] automatic report budget reached (${kind}, ${scope}); ${outcome === 'reserve'
      ? 'strong reports use the reserve' : "held reports are filed by the thread's next message or the retry"}`);
  } });
  const json = express.json({ limit: '4kb' });
  const limits = { text: MESSAGE_MAX };
  const blocked = (id) => isBlocked(id);

  app.use('/api/messages', async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store').vary('Authorization');
    if (!configured) return res.status(503).json({ error: 'accounts_unconfigured' });
    if (!enabled) return res.status(503).json({ error: 'messages_disabled' });
    const address = ip(req);
    if (!rateOk(`msg-ip:${address}`, 600, 60_000)) return res.status(429).json({ error: 'rate_limited' });
    let who = null;
    try { who = await identity(req); } catch { who = null; }
    if (!who?.profileId) return res.status(401).json({ error: 'signin_required' });
    const pid = String(who.profileId);
    if (isBlocked(pid, address)) return res.status(403).json({ error: 'blocked' });
    const allowed = req.method === 'GET' ? rateOk(`msg-read:${pid}`, 120, 60_000) : rateOk(`msg-write:${pid}`, 60, 60_000);
    if (!allowed) return res.status(429).json({ error: 'rate_limited' });
    res.locals.messages = { pid, address };
    next();
  });
  const route = (fn) => (req, res, next) => { try { fn(req, res); } catch (err) { next(err); } };

  // The caller's accepted, unblocked friends with their thread summaries.
  function threadsOf(pid) {
    return friends.friendsOf(pid, blocked).map((friend) => ({
      friend,
      meta: KEY.test(String(friend.roomCode || '')) ? store.meta(friend.roomCode, pid, [pid, friend.id]) : null,
    }));
  }
  const friendWire = (friend) => ({
    code: friend.code, name: friend.name, roomCode: friend.roomCode, canMessage: !friend.messagesOff,
    ...(handlesOn && friend.handles ? { handles: friend.handles } : {}),
  });

  // The one way every route finds the caller, the friend and their thread.
  function resolve(req, res) {
    const { pid, address } = res.locals.messages;
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!FRIEND_CODE.test(code)) throw new MessageError(400, 'invalid_code');
    const me = friends.profileOf(pid);
    const friend = me ? friends.friend(pid, code, blocked) : null;
    if (!me || !friend || !KEY.test(String(friend.roomCode || ''))) throw new MessageError(404, 'thread_unavailable');
    const key = friend.roomCode;
    const pair = [pid, String(friend.id)];
    const order = [...pair].sort(); // thread member order
    const mine = order.indexOf(pid);
    const names = order.map((id) => (id === pid ? me.name : friend.name));
    const parties = order.map((id, i) => ({ key: `pb:${id}`, name: names[i] }));
    const contextLines = (limit) => store.context(key, pair, limit).map((m) => ({
      name: names[m.from], message: m.kind === 'invite' ? '(invited to draw)' : m.text, ts: m.ts, by: m.from, ...(m.flags.length ? { flags: m.flags } : {}),
    }));
    const ctx = { pid, key, mine, order, names, parties, contextLines };
    // The third signal from one sender in one thread within a day files a report; it shows the refused ones too.
    const softSignal = (what, refusedText = '') => {
      if (refusedText) reports.remember(ctx, refusedText);
      if (!rateOk(`msg-soft:${pid}:${key}`, 2, DAY)) reports.report(ctx, 'signals', [what], false, reports.refusedLines(ctx));
    };
    return { pid, address, me, friend, key, pair, mine, parties, contextLines, ctx, softSignal };
  }
  function canWrite(ctx) {
    if (ctx.me.messagesOff) throw new MessageError(403, 'messages_off');
    if (ctx.friend.messagesOff) throw new MessageError(403, 'friend_messages_off');
  }
  function total(pid) {
    return threadsOf(pid).reduce((n, { meta }) => n + (meta?.unread || 0), 0);
  }

  app.get('/api/messages/unread', route((req, res) => {
    const { pid } = res.locals.messages;
    const me = friends.profileOf(pid);
    if (me?.messagesOff) return res.json({ enabled: true, off: true, unread: 0 });
    res.json({ enabled: true, off: false, unread: me ? total(pid) : 0 });
  }));

  app.get('/api/messages', route((req, res) => {
    const { pid } = res.locals.messages;
    const me = friends.profileOf(pid);
    if (!me) return res.json({ enabled: true, off: false, self: null, unread: 0, limits, threads: [] });
    const self = { code: me.code, name: me.name };
    if (me.messagesOff) return res.json({ enabled: true, off: true, self, unread: 0, limits, threads: [] });
    const threads = threadsOf(pid).map(({ friend, meta }) => ({
      ...friendWire(friend),
      unread: meta?.unread || 0,
      lastTs: meta?.lastTs ?? null,
      lastMine: meta?.lastMine ?? null,
      lastKind: meta?.lastKind ?? null,
      preview: meta?.preview || '',
    }));
    threads.sort((a, b) => (b.lastTs ?? -Infinity) - (a.lastTs ?? -Infinity) || a.name.localeCompare(b.name));
    res.json({ enabled: true, off: false, self, unread: threads.reduce((n, t) => n + t.unread, 0), limits, threads });
  }));

  app.get('/api/messages/:code', route((req, res) => {
    const ctx = resolve(req, res);
    if (ctx.me.messagesOff) throw new MessageError(403, 'messages_off');
    const after = typeof req.query.after === 'string' && /^\d{1,15}$/.test(req.query.after) ? Number(req.query.after) : 0;
    const { messages, last } = store.read(ctx.key, ctx.pair, ctx.pid, after);
    res.json({ friend: friendWire(ctx.friend), messages, last });
  }));

  app.post('/api/messages/:code', json, route((req, res) => {
    const ctx = resolve(req, res);
    canWrite(ctx);
    if (!rateOk(`msg-send:${ctx.pid}`, 20, 60_000) || !rateOk(`msg-send-h:${ctx.pid}`, 300, 3_600_000)) {
      return res.status(429).json({ error: 'slow_down' });
    }
    // A report a budget held back for this thread is filed by its next message of any kind, after that message.
    try {
      const verdict = gateMessage(req.body?.text, { maskMessage });
      // Each alert class and the words that matched it, so the moderator's queue says which ("self-harm (the sender may
      // be at risk)" reads differently from "home alone or unsupervised").
      const concern = (refusedAs = '') => (verdict.concern || []).map(({ label, text }) => `${label} ("${text}"${refusedAs})`);
      if (!verdict.ok) {
        const refusedText = cleanMessage(req.body?.text);
        if (verdict.error === 'language') {
          // Not stored or delivered. The report shows the conversation before it and the whole refused message,
          // so the moderator judges the sentence and not only the matched words; the reason names the words.
          if (verdict.report) reports.report(ctx.ctx, 'blocked', verdict.terms, true, [reports.refusedLine(ctx.ctx, refusedText)], verdict.strong !== false);
          return res.status(422).json({ error: 'language' });
        }
        if (verdict.error === 'contact_details') {
          // A contact detail that is also a grooming phrase ("r u home alone? text me 555 123 4567") files the urgent
          // alert report with the refused message as its last line; every refusal also counts as a signal.
          if (verdict.alert) reports.report(ctx.ctx, 'alert', concern(', refused: contact details'), true, [reports.refusedLine(ctx.ctx, refusedText)], true);
          ctx.softSignal(`rejected ${verdict.rule}`, refusedText);
          return res.status(422).json({ error: 'contact_details' });
        }
        return res.status(400).json({ error: verdict.error });
      }
      const clientId = typeof req.body?.clientId === 'string' && /^[a-f0-9]{16,32}$/.test(req.body.clientId) ? req.body.clientId : null;
      const { message, duplicate } = store.append(ctx.key, ctx.pair, ctx.pid, { text: verdict.text, flags: verdict.flags, clientId });
      if (!duplicate) {
        if (verdict.alert) reports.report(ctx.ctx, 'alert', concern(), true, [], Boolean(verdict.strong));
        else if (verdict.flags.length) ctx.softSignal(`flagged ${verdict.flags.join(' and ')}`);
      }
      res.status(duplicate ? 200 : 201).json({ message, masked: verdict.masked });
    } finally {
      try { reports.retry(ctx.key); } catch { /* the retry timer tries again */ }
    }
  }));

  app.post('/api/messages/:code/read', json, route((req, res) => {
    const ctx = resolve(req, res);
    if (ctx.me.messagesOff) throw new MessageError(403, 'messages_off');
    const upTo = req.body?.upTo;
    if (!Number.isSafeInteger(upTo) || upTo < 0) return res.status(400).json({ error: 'invalid_request' });
    store.markRead(ctx.key, ctx.pair, ctx.pid, upTo);
    res.json({ ok: true, unread: total(ctx.pid) });
  }));

  app.post('/api/messages/:code/invite', json, route((req, res) => {
    const ctx = resolve(req, res);
    canWrite(ctx);
    if (!rateOk(`msg-invite:${ctx.pid}:${ctx.key}`, 6, 3_600_000)) return res.status(429).json({ error: 'slow_down', roomCode: ctx.friend.roomCode });
    const { message } = store.append(ctx.key, ctx.pair, ctx.pid, { kind: 'invite' });
    try { reports.retry(ctx.key); } catch { /* the retry timer tries again */ }
    res.status(201).json({ message, roomCode: ctx.friend.roomCode });
  }));

  // A caller with messages off may still report.
  app.post('/api/messages/:code/report', json, route((req, res) => {
    const ctx = resolve(req, res);
    if (!rateOk(`msg-report:${ctx.pid}:${ctx.key}`, 1, 600_000) || !rateOk(`msg-report:${ctx.pid}`, 5, 600_000)
        || !rateOk(`msg-report-ip:${ctx.address}`, 12, 600_000)) return res.status(429).json({ error: 'slow_down' });
    const given = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    // The whole stored conversation (up to 100 messages), so filler sent after an abusive message cannot push it out.
    const report = fileReport({ kind: 'dm', source: 'user', reporterName: ctx.me.name,
      reason: `[friend messages] ${(given || 'reported from messages').slice(0, 280)}`,
      chatContext: ctx.contextLines(100), dm: { reporter: ctx.mine, about: 1 - ctx.mine, parties: ctx.parties } });
    res.json({ ok: true, received: true, urgent: Boolean(report?.urgent) });
  }));

  app.use('/api/messages', (err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof MessageError) return res.status(err.status).json({ ...err.detail, error: err.code });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
    if (err?.status >= 400 && err.status < 500) return res.status(400).json({ error: 'invalid_request' });
    return res.status(503).json({ error: 'messages_unavailable' });
  });

  // Daily: threads whose friendship ended, messages past retention, and report
  // snapshots older than the retention. Runs whenever accounts are configured,
  // even with messages switched off, so old threads still age out.
  const sweep = () => {
    let isLivePair = null; // null = retention only, delete no conversation
    try {
      // Removing threads whose friendship is gone needs a friends directory that
      // loaded AND is not empty. A missing .friends.json loads as an empty
      // directory; without this check every conversation would be deleted.
      if (friends.profileCount() > 0) {
        isLivePair = (key, members) => { const pair = friends.roomPair(key); return Boolean(pair) && [...pair].map(String).sort().join('|') === members.join('|'); };
      } else if (store.stats().threads > 0) {
        console.warn('[messages] the friends directory is empty: conversations kept, only retention applied');
      }
    } catch { /* friends directory unavailable: retention only */ }
    try { store.sweep(isLivePair); } catch { /* store unavailable */ }
    try { expireReports?.(now() - store.stats().retentionMs); } catch { /* next sweep */ }
  };
  if (configured) {
    setTimeout(() => {
      sweep();
      setInterval(sweep, DAY).unref?.();
    }, 60_000).unref?.();
    // Held automatic reports, for threads that go quiet after one was held back.
    setInterval(() => { try { reports.retry(); } catch { /* next time */ } }, HELD_REPORT_RETRY_MS).unref?.();
  }
  // Compile the gate's patterns once at boot (about a quarter of a second), so the first message after a restart
  // does not wait for it.
  if (configured && enabled) setTimeout(() => { try { gateMessage('warm up', { maskMessage }); } catch { /* the first send compiles them */ } }, 0).unref?.();
  // `retryHeldReports` runs the retry now (tests), `heldReports` counts them, `forget` is part of account deletion.
  return { sweep, retryHeldReports: () => reports.retry(), heldReports: () => reports.held(), forget: (profileId) => reports.forget(profileId) };
}

// Account deletion: take the account's name and key out of friend-message
// reports. The reported text stays until the snapshot expires (90 days after
// the report), so a reported person cannot erase the evidence by deleting the
// account. Returns how many reports changed.
export function scrubMessageReports(reports, profileId) {
  const key = `pb:${profileId}`;
  let changed = 0;
  for (const report of Array.isArray(reports) ? reports : []) {
    if (report?.kind !== 'dm' || !Array.isArray(report.dm?.parties)) continue;
    const i = report.dm.parties.findIndex((p) => p?.key === key);
    if (i < 0) continue;
    report.dm.parties[i] = { key: null, name: DELETED };
    for (const line of Array.isArray(report.chatContext) ? report.chatContext : []) if (line?.by === i) line.name = DELETED;
    if (report.dm.reporter === i) report.reporterName = DELETED;
    changed += 1;
  }
  return changed;
}

// Empty the message snapshot of friend-message reports filed before `cutoff`.
export function expireMessageReports(reports, cutoff) {
  let changed = 0;
  for (const report of Array.isArray(reports) ? reports : []) {
    if (report?.kind !== 'dm' || !(report.ts < cutoff) || !Array.isArray(report.chatContext) || !report.chatContext.length) continue;
    report.chatContext = [];
    report.snapshotExpired = true;
    changed += 1;
  }
  return changed;
}
