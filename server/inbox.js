// The account inbox (chat spec D20 to D23, 4.3, 4.7, 5.10): mentions of your name in a private room while you were
// away, and room invitations from friends, stored per account; friend requests and unread friend messages are read
// live from their own stores. Accounts only, behind INBOX_ENABLED; with it off every route answers 503
// inbox_disabled and nothing is written.
//
// Files (DATA_DIR/.inbox, the folder 0700, every file 0600, written atomically):
//   <first 32 hex of sha256('inbox:' + profileId)>.json
//       { v: 1, read: ms, prefs: { mentions: true }, items: [{ id, kind: 'mention' | 'invite', ts, room, msgId?,
//         roomTitle?, fromName, fromKey, expires? }] }
//       at most 100 items; items older than 30 days and expired invitations are dropped on write. `fromKey` is
//       sha256('inbox:' + the sender's profileId), so erasure can rename the sender in other people's items.
//   away.json
//       { v: 1, rooms: { <CODE>: [[nameLower, profileId, at], ...] } }: who left which private room, so a later
//       @mention of them can reach their inbox. At most 30 rows a room, rows older than 14 days dropped, at most
//       5,000 rooms. Kept in memory and written at most every 5 s (and on stop()).
//
// The mentioned line itself is never stored: GET /api/inbox reads it live from the room's recent chat, so erasure
// ("[deleted]") and moderation apply, and it is hidden from a reader who was kicked from the room.
//
// Construction does no I/O. start() loads the away roster (when the inbox is on). scrub() works whether or not the
// inbox is on, and never creates the folder.
import { createHash, randomBytes } from 'node:crypto';
import { promises as fsp, chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;
const HOUR = 3_600_000;
export const INBOX_LIMITS = Object.freeze({
  items: 100,
  itemMs: 30 * DAY,
  awayMs: 14 * DAY,
  awayPerRoom: 30,
  awayRooms: 5000,
  inviteMs: 7 * DAY,
  mentionsPerHour: 6, // per recipient and room
  invitesPerHour: 10, // per sender
  invitesPerPairDay: 3, // per sender and friend
});
const DELETED = '[deleted account]';
const BOX_FILE = /^[a-f0-9]{32}\.json$/;
const ITEM_ID = /^i[a-f0-9]{12}$/;
const FRIEND_CODE = /^[A-HJ-NP-Z2-9]{12}$/;
const ROOM_CODE = /^[A-Z0-9_-]{1,16}$/;

export class InboxError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

export const inboxKey = (profileId) => createHash('sha256').update(`inbox:${profileId}`).digest('hex');
const boxName = (profileId) => `${inboxKey(profileId).slice(0, 32)}.json`;
const emptyBox = () => ({ v: 1, read: 0, prefs: { mentions: true }, items: [] });
const newId = () => `i${randomBytes(6).toString('hex')}`;
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : null);

function validBox(data) {
  if (!data || data.v !== 1 || !Array.isArray(data.items) || typeof data.prefs !== 'object' || !data.prefs) throw new Error('shape');
  return { v: 1, read: Number.isSafeInteger(data.read) ? data.read : 0, prefs: { mentions: data.prefs.mentions !== false }, items: data.items.filter((i) => i && ITEM_ID.test(i.id)) };
}

function writeAtomic(dir, name, data) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    renameSync(tmp, file);
    chmodSync(file, 0o600);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* no temporary file */ }
    throw err;
  }
}

// createInbox(dataDir, { enabled, now, rateOk, nameMentioned, hint, log, flushMs, timers })
//   enabled         INBOX_ENABLED with accounts configured; off, the note* hooks do nothing
//   rateOk          server.js's limiter (key, max, windowMs)
//   nameMentioned   server.js's whole-token @name test (lowerText, lowerName)
//   hint(profileId) tells that account's open sockets to refresh (`inbox_hint`, no content)
export function createInbox(dataDir, { enabled = false, now = Date.now, rateOk = () => true, nameMentioned, hint = () => {}, log = console, flushMs = 5000, timers = { set: setTimeout, clear: clearTimeout } } = {}) {
  const dir = join(dataDir, '.inbox');
  const awayFile = join(dir, 'away.json');
  let away = new Map(); // CODE -> [[nameLower, profileId, at]]
  let loaded = false;
  let dirty = false;
  let flushTimer = null;
  const chains = new Map(); // file name -> the promise of its last operation

  // ---- The away roster ----------------------------------------------------------------------------------------

  function loadAway() {
    if (loaded) return;
    let data = null;
    try { data = JSON.parse(readFileSync(awayFile, 'utf8')); } catch (err) {
      if (err.code !== 'ENOENT') log.error?.('[inbox] the away roster could not be read; it starts empty');
    }
    const t = now();
    const next = new Map();
    for (const [code, rows] of Object.entries(data?.v === 1 && data.rooms && typeof data.rooms === 'object' ? data.rooms : {})) {
      if (!ROOM_CODE.test(code) || !Array.isArray(rows)) continue;
      const kept = rows.filter((r) => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'string' && Number.isFinite(r[2]) && r[2] > t - INBOX_LIMITS.awayMs);
      if (kept.length) next.set(code, kept.slice(-INBOX_LIMITS.awayPerRoom));
    }
    // Rows noted before the load (none in practice: start() runs at boot) win over the file's.
    for (const [code, rows] of away) next.set(code, [...(next.get(code) || []).filter((r) => !rows.some((m) => m[1] === r[1])), ...rows]);
    away = next;
    loaded = true;
  }

  function flushAway() {
    if (flushTimer) { timers.clear(flushTimer); flushTimer = null; }
    if (!dirty) return;
    const rooms = {};
    const cutoff = now() - INBOX_LIMITS.awayMs;
    for (const [code, rows] of away) {
      const kept = rows.filter((r) => r[2] > cutoff);
      if (kept.length) rooms[code] = kept;
    }
    writeAtomic(dir, 'away.json', { v: 1, rooms });
    dirty = false;
  }

  function markDirty() {
    dirty = true;
    if (flushTimer) return;
    flushTimer = timers.set(() => {
      flushTimer = null;
      try { flushAway(); } catch { log.error?.('[inbox] the away roster could not be written; retrying'); markDirty(); }
    }, flushMs);
    flushTimer?.unref?.();
  }

  // A signed-in member is back in the room: they are no longer away there.
  function noteJoined(room, user) {
    if (!enabled || !user?.profileId || !room?.code) return;
    const rows = away.get(room.code);
    if (!rows?.some((r) => r[1] === String(user.profileId))) return;
    const kept = rows.filter((r) => r[1] !== String(user.profileId));
    if (kept.length) away.set(room.code, kept);
    else away.delete(room.code);
    markDirty();
  }

  // A signed-in member left a private room, and no other socket of the same account is still in it.
  function noteLeft(room, user) {
    if (!enabled || !user?.profileId || room?.audience !== 'friends' || !room.code) return;
    const pid = String(user.profileId);
    for (const other of room.users?.values?.() || []) if (other !== user && String(other.profileId || '') === pid) return;
    const name = String(user.name || '').trim().toLowerCase();
    if (!name) return;
    const rows = (away.get(room.code) || []).filter((r) => r[1] !== pid);
    rows.push([name, pid, now()]);
    away.delete(room.code); // the most recently used room goes last; the oldest go first at the cap
    away.set(room.code, rows.slice(-INBOX_LIMITS.awayPerRoom));
    while (away.size > INBOX_LIMITS.awayRooms) away.delete(away.keys().next().value);
    markDirty();
  }

  // The names of a room's away members, for the gate's mention-aware reading (an @name of someone away is a mention).
  function awayNames(code) {
    if (!enabled) return [];
    const cutoff = now() - INBOX_LIMITS.awayMs;
    return (away.get(code) || []).filter((r) => r[2] > cutoff).map((r) => r[0]);
  }

  // ---- Per-account files --------------------------------------------------------------------------------------

  // One operation at a time per file, in the order they were asked for.
  function serial(name, op) {
    const next = (chains.get(name) || Promise.resolve()).then(op, op);
    const tail = next.catch(() => {});
    chains.set(name, tail);
    tail.then(() => { if (chains.get(name) === tail) chains.delete(name); });
    return next;
  }

  // Runs `fn(box)` on one file (serially). `fn` returns { result, changed }; a change is tidied and written.
  function withFile(name, fn) {
    return serial(name, async () => {
      let box = emptyBox();
      try {
        box = validBox(JSON.parse(await fsp.readFile(join(dir, name), 'utf8')));
      } catch (err) {
        if (err.code !== 'ENOENT') throw new InboxError(503, 'inbox_unavailable');
      }
      const out = fn(box) || {};
      if (out.changed) {
        const t = now();
        box.items = box.items
          .filter((i) => i.ts > t - INBOX_LIMITS.itemMs && !(i.kind === 'invite' && i.expires <= t))
          .slice(-INBOX_LIMITS.items);
        try { writeAtomic(dir, name, box); } catch { throw new InboxError(503, 'inbox_unavailable'); }
      }
      return out.result;
    });
  }
  const withBox = (profileId, fn) => withFile(boxName(profileId), fn);

  // An @mention in a private room of members who are away from it (D21). Never for public rooms, the sender, someone
  // present now, rows older than 14 days, a recipient who turned mentions off, or past 6 an hour per recipient and room.
  function noteMentions(room, entry, sender) {
    if (!enabled || room?.audience !== 'friends' || !room.code || !entry) return;
    const message = typeof entry.message === 'string' ? entry.message : '';
    if (!message.includes('@') || typeof nameMentioned !== 'function') return;
    const rows = away.get(room.code);
    if (!rows?.length) return;
    const lower = message.toLowerCase();
    const t = now();
    const present = new Set();
    for (const u of room.users?.values?.() || []) if (u.profileId) present.add(String(u.profileId));
    const self = sender?.profileId ? String(sender.profileId) : '';
    for (const [name, pid, at] of rows) {
      if (pid === self || present.has(pid) || at <= t - INBOX_LIMITS.awayMs || !nameMentioned(lower, name)) continue;
      withBox(pid, (box) => {
        if (box.prefs.mentions === false) return {};
        if (!rateOk(`inbox-mention:${pid}:${room.code}`, INBOX_LIMITS.mentionsPerHour, HOUR)) return {};
        box.items.push({
          id: newId(), kind: 'mention', ts: t, room: room.code, msgId: entry.id,
          roomTitle: text(room.title, 60), fromName: text(sender?.name, 40) || 'someone', fromKey: self ? inboxKey(self) : null,
        });
        return { result: true, changed: true };
      }).then((added) => { if (added) hint(pid); }).catch(() => { log.error?.('[inbox] a mention could not be stored'); });
    }
  }

  // ---- Reads and writes for the routes --------------------------------------------------------------------------

  const readBox = (profileId) => withBox(profileId, (box) => ({ result: box }));

  function invite(profileId, { room, roomTitle, fromId, fromName }) {
    const t = now();
    const fromKey = inboxKey(fromId);
    return withBox(profileId, (box) => {
      box.items = box.items.filter((i) => !(i.kind === 'invite' && i.room === room && i.fromKey === fromKey));
      box.items.push({ id: newId(), kind: 'invite', ts: t, room, roomTitle: text(roomTitle, 60), fromName: text(fromName, 40) || 'A friend', fromKey, expires: t + INBOX_LIMITS.inviteMs });
      return { result: true, changed: true };
    }).then((ok) => { hint(profileId); return ok; });
  }

  const markRead = (profileId, upTo) => withBox(profileId, (box) => {
    const value = Math.min(upTo, now());
    if (value <= box.read) return { result: box };
    box.read = value;
    return { result: box, changed: true };
  });

  const dismiss = (profileId, id) => withBox(profileId, (box) => {
    const at = box.items.findIndex((i) => i.id === id);
    if (at < 0) return { result: null };
    const [item] = box.items.splice(at, 1);
    return { result: { item, box }, changed: true };
  });

  const item = (profileId, id) => withBox(profileId, (box) => ({ result: box.items.find((i) => i.id === id) || null }));

  const setPrefs = (profileId, prefs) => withBox(profileId, (box) => {
    if (box.prefs.mentions === prefs.mentions) return { result: box };
    box.prefs = { ...box.prefs, mentions: prefs.mentions };
    return { result: box, changed: true };
  });

  // ---- Erasure (chat spec 5.8) ----------------------------------------------------------------------------------

  // The account's own file, its away rows, and its name in other people's items. Throws InboxError(503,
  // 'inbox_erasure_failed') when anything may remain, including an unreadable file that could hold the name.
  async function scrub(profileId) {
    if (!profileId) return;
    const pid = String(profileId);
    const key = inboxKey(pid);
    const own = boxName(pid);
    try {
      loadAway();
      let changed = false;
      for (const [code, rows] of [...away]) {
        if (!rows.some((r) => r[1] === pid)) continue;
        const kept = rows.filter((r) => r[1] !== pid);
        if (kept.length) away.set(code, kept);
        else away.delete(code);
        changed = true;
      }
      if (changed) { dirty = true; flushAway(); }
      await serial(own, async () => {
        try { await fsp.unlink(join(dir, own)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      });
      let names = [];
      try { names = await fsp.readdir(dir); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      for (const name of names) {
        if (!BOX_FILE.test(name) || name === own) continue;
        await withFile(name, (box) => {
          let touched = false;
          for (const i of box.items) {
            if (i.fromKey === key) { i.fromName = DELETED; i.fromKey = null; touched = true; }
          }
          return { changed: touched };
        });
      }
    } catch {
      throw new InboxError(503, 'inbox_erasure_failed');
    }
  }

  function start() {
    if (enabled) loadAway();
  }
  function stop() {
    try { flushAway(); } catch { log.error?.('[inbox] the away roster could not be written at shutdown'); }
  }

  return { enabled, start, stop, noteJoined, noteLeft, noteMentions, awayNames, readBox, invite, markRead, dismiss, item, setPrefs, scrub, dir };
}

// ---- Routes (4.3) ----------------------------------------------------------------------------------------------------

// registerInbox(app, deps), after the global JSON parser:
//   inbox, configured, enabled, identity(req), ip(req), isBlocked(id, address), rateOk, friends (server/friends.js)
//   messageThreads(pid)    [{ code, name, unread, preview }] of friends with unread messages, or null when off
//   roomTitle(code)        the live room's title, or null
//   mentionLine(code, msgId, pid)  the line while it is in the room's recent chat, else null (and null when the reader
//                          was kicked from the room, or the line was erased)
//   inviteRoom(pid, code)  { title } when the account is in that room now, else { error: 'not_in_room' | 'solo_room' }
//   reportMention(pid, item, reporterName)  files the `kind: 'chat'` user report; returns the report
export function registerInbox(app, { inbox, configured, enabled, identity, ip, isBlocked, rateOk, friends, messageThreads, roomTitle, mentionLine, inviteRoom, reportMention, log = console }) {
  const on = Boolean(configured && enabled);
  const blocked = (id) => isBlocked(id);
  app.use('/api/inbox', async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store').vary('Authorization');
    if (!on) return res.status(503).json({ error: 'inbox_disabled' });
    const address = ip(req);
    if (!rateOk(`inbox-ip:${address}`, 300, 60_000)) return res.status(429).json({ error: 'rate_limited' });
    let who = null;
    try { who = await identity(req); } catch { who = null; }
    if (!who?.profileId) return res.status(401).json({ error: 'signin_required' });
    const pid = String(who.profileId);
    if (isBlocked(pid, address)) return res.status(403).json({ error: 'blocked' });
    const allowed = req.method === 'GET' ? rateOk(`inbox-read:${pid}`, 120, 60_000) : rateOk(`inbox-write:${pid}`, 60, 60_000);
    if (!allowed) return res.status(429).json({ error: 'rate_limited' });
    res.locals.inbox = { pid, address };
    return next();
  });
  const route = (fn) => (req, res, next) => { Promise.resolve().then(() => fn(req, res)).catch(next); };

  function requestsOf(pid) {
    try {
      return friends.view(pid, blocked, { at: true }).incoming.map(({ code, name, at }) => ({ code, name, at: at || 0 }))
        .sort((a, b) => b.at - a.at);
    } catch {
      return [];
    }
  }
  function threadsOf(pid) {
    try { return messageThreads(pid); } catch { return null; }
  }
  // Items newer than `read`, incoming requests, and unread friend messages.
  function unreadOf(box, requests, messages, t) {
    const items = box.items.filter((i) => i.ts > box.read && !(i.kind === 'invite' && i.expires <= t)).length;
    return items + requests.length + (messages || []).reduce((n, m) => n + (m.unread || 0), 0);
  }
  const unreadFor = async (pid) => unreadOf(await inbox.readBox(pid), requestsOf(pid), threadsOf(pid), Date.now());

  app.get('/api/inbox/unread', route(async (req, res) => {
    res.json({ enabled: true, unread: await unreadFor(res.locals.inbox.pid) });
  }));

  app.get('/api/inbox', route(async (req, res) => {
    const { pid } = res.locals.inbox;
    const t = Date.now();
    const box = await inbox.readBox(pid);
    const requests = requestsOf(pid);
    const messages = threadsOf(pid);
    const live = box.items.filter((i) => !(i.kind === 'invite' && i.expires <= t)).sort((a, b) => b.ts - a.ts);
    const invites = live.filter((i) => i.kind === 'invite').map((i) => ({
      id: i.id, room: i.room, roomTitle: roomTitle(i.room) ?? i.roomTitle ?? null, fromName: i.fromName, ts: i.ts, expires: i.expires,
    }));
    const mentions = live.filter((i) => i.kind === 'mention').map((i) => ({
      id: i.id, room: i.room, roomTitle: roomTitle(i.room) ?? i.roomTitle ?? null, fromName: i.fromName, ts: i.ts,
      line: mentionLine(i.room, i.msgId, pid),
    }));
    res.json({ requests, invites, mentions, messages, prefs: { mentions: box.prefs.mentions !== false }, read: box.read, unread: unreadOf(box, requests, messages, t) });
  }));

  app.post('/api/inbox/read', route(async (req, res) => {
    const upTo = req.body?.upTo;
    if (!Number.isSafeInteger(upTo) || upTo < 0) return res.status(400).json({ error: 'invalid_request' });
    const { pid } = res.locals.inbox;
    await inbox.markRead(pid, upTo);
    return res.json({ ok: true, unread: await unreadFor(pid) });
  }));

  app.delete('/api/inbox/items/:id', route(async (req, res) => {
    const id = String(req.params.id || '');
    if (!ITEM_ID.test(id)) return res.status(400).json({ error: 'invalid_request' });
    const { pid } = res.locals.inbox;
    const out = await inbox.dismiss(pid, id);
    if (!out) return res.status(404).json({ error: 'no_item' });
    return res.json({ ok: true, unread: await unreadFor(pid) });
  }));

  app.post('/api/inbox/prefs', route(async (req, res) => {
    if (typeof req.body?.mentions !== 'boolean') return res.status(400).json({ error: 'invalid_request' });
    const box = await inbox.setPrefs(res.locals.inbox.pid, { mentions: req.body.mentions });
    return res.json({ ok: true, prefs: { mentions: box.prefs.mentions !== false } });
  }));

  // A room invitation to an accepted friend (D22): 10 an hour per sender, 3 a day per pair, expiring in 7 days.
  app.post('/api/inbox/invite', route(async (req, res) => {
    const { pid } = res.locals.inbox;
    const code = typeof req.body?.friend === 'string' ? req.body.friend.trim().toUpperCase() : '';
    const room = typeof req.body?.room === 'string' ? req.body.room.trim().toUpperCase() : '';
    if (!FRIEND_CODE.test(code) || !ROOM_CODE.test(room)) return res.status(400).json({ error: 'invalid_request' });
    let me = null;
    let friend = null;
    try {
      me = friends.profileOf(pid);
      friend = me ? friends.friend(pid, code, blocked) : null;
    } catch { return res.status(503).json({ error: 'inbox_unavailable' }); }
    if (!me || !friend) return res.status(403).json({ error: 'not_friends' });
    const where = inviteRoom(pid, room);
    if (!where || where.error) return res.status(409).json({ error: where?.error || 'not_in_room' });
    if (!rateOk(`inbox-invite:${pid}`, INBOX_LIMITS.invitesPerHour, HOUR) || !rateOk(`inbox-invite-pair:${pid}:${friend.id}`, INBOX_LIMITS.invitesPerPairDay, DAY)) {
      return res.status(429).json({ error: 'slow_down' });
    }
    await inbox.invite(String(friend.id), { room, roomTitle: where.title || null, fromId: pid, fromName: me.name });
    return res.status(201).json({ ok: true });
  }));

  // Report a mention: a `kind: 'chat'` user report with the room's recent chat as its context.
  app.post('/api/inbox/items/:id/report', route(async (req, res) => {
    const { pid, address } = res.locals.inbox;
    const id = String(req.params.id || '');
    if (!ITEM_ID.test(id)) return res.status(400).json({ error: 'invalid_request' });
    if (!rateOk(`inbox-report:${pid}`, 5, 600_000) || !rateOk(`inbox-report-ip:${address}`, 12, 600_000)) return res.status(429).json({ error: 'slow_down' });
    const found = await inbox.item(pid, id);
    if (!found || found.kind !== 'mention') return res.status(404).json({ error: 'no_item' });
    let name = null;
    try { name = friends.profileOf(pid)?.name || null; } catch { name = null; }
    const report = reportMention(pid, found, name);
    return res.json({ ok: true, received: true, urgent: Boolean(report?.urgent) });
  }));

  app.use('/api/inbox', (err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof InboxError) return res.status(err.status).json({ error: err.code });
    log.error?.('[inbox] request failed', err?.message || err);
    return res.status(503).json({ error: 'inbox_unavailable' });
  });
}
