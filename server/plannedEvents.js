// Planned events: a signed-in host plans a drawing event for one of their own rooms (a
// private room they own or co-host, or their artist studio) and shares an unguessable
// link, /plan/<id>. Spec 4.10, 4.11, 4.13 and 5.3.
//
// - Link-only: a plan is never listed, searched or indexed. Its id is 16 random bytes.
// - Its words (a title and a theme) pass checkPlanText (server/eventText.js).
// - The planner's time zone is shown to the planner only; everyone else gets the instant
//   and sees it in their own zone (PublicView has no `tz`).
// - Off unless accounts are configured AND EVENT_PLANNING_ENABLED=true (`enabled`).
//   Erasure, the sweep and the room hold keep working when it is off, so switching
//   planning off never strands anyone's data.
// - One file per plan, DATA_DIR/.plans/<id>.json, and one saved list per account,
//   DATA_DIR/.plans/saved/<profileId>.json. Writes are temp + fsync + rename (0600);
//   memory changes only after the rename. A plan file is deleted 7 days after it ends,
//   or 24 hours after it was cancelled when nobody reported it.
//
// A plan stays true to its room and its owner: whenever it is read, ticked or edited
// it is cancelled ('host_left') once canPlanFor(room, owner) fails, and it reads as
// removed while its owner is on the block list.
import express from 'express';
import {
  readdirSync, readFileSync, mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync, existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createHmac } from 'node:crypto';
import { checkPlanText } from './eventText.js';
import { calendarFile, planEvent } from '../src/utils/ics.js';
import { isTimeZone } from '../src/utils/zonedTime.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const PLAN_LIMITS = Object.freeze({
  titleMax: 48,
  themeMax: 100,
  minLeadMs: 5 * MINUTE,
  maxLeadMs: 90 * DAY,
  durations: Object.freeze([30, 45, 60, 90, 120, 180, 240]),
  tzMax: 64,
  upcomingPerOwner: 10,
  filesPerOwner: 20,
  maxFiles: 2000,
  savedPerAccount: 50,
  invitedPerPlan: 20,
  reportersPerPlan: 10,
  holdAtReporters: 2,
  liveBeforeMs: 30 * MINUTE,
  holdRoomAfterMs: DAY,
  pruneAfterMs: 7 * DAY,
  cancelledKeepMs: DAY,
  roomLookupsPerMin: 40,
  reportReasonMax: 300,
});
const PLAN_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const PLAN_FILE_RE = /^([A-Za-z0-9_-]{22})\.json$/;
const PROFILE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ROOM_RE = /^[A-Z0-9_-]{1,16}$/;
const CALENDAR_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STATUSES = ['scheduled', 'cancelled', 'held', 'removed'];
const REASONS = [null, 'host', 'room_closed', 'host_left', 'reports', 'moderator'];
const FIELDS = ['title', 'theme', 'themeRef', 'startsAt', 'durationMin', 'tz'];
const SWEEP_MS = HOUR;

const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const endOf = (plan) => plan.startsAt + plan.durationMin * MINUTE;
// When a plan file may be deleted: 7 days after the plan ends, or 24 hours after it was
// cancelled (so cancelling and planning again cannot fill the file cap), unless someone
// reported it (a moderator may still want to see it).
const changedAt = (plan) => (Number.isSafeInteger(plan.updatedAt) ? plan.updatedAt : plan.startsAt);
const prunable = (plan, ms) => endOf(plan) + PLAN_LIMITS.pruneAfterMs < ms
  || (plan.status === 'cancelled' && !plan.reporters.length && changedAt(plan) + PLAN_LIMITS.cancelledKeepMs < ms);
// A reporter is stored as one entry of hashed keys joined by '.': the account's and the
// address's for a signed-in reporter, the address's alone otherwise.
const entryKeys = (entry) => String(entry).split('.');

function validStored(plan, id) {
  return plainObject(plan) && plan.version === 1 && plan.id === id
    && typeof plan.owner === 'string' && PROFILE_RE.test(plan.owner)
    && typeof plan.room === 'string' && ROOM_RE.test(plan.room)
    && typeof plan.title === 'string' && plan.title.length > 0
    && typeof plan.theme === 'string' && plan.theme.length > 0
    && (plan.themeRef === null || (plainObject(plan.themeRef) && plan.themeRef.kind === 'calendar' && CALENDAR_ID_RE.test(plan.themeRef.id || '')))
    && Number.isSafeInteger(plan.startsAt) && PLAN_LIMITS.durations.includes(plan.durationMin)
    && typeof plan.tz === 'string' && plan.tz.length <= PLAN_LIMITS.tzMax
    && Number.isSafeInteger(plan.sequence) && plan.sequence >= 0
    && STATUSES.includes(plan.status) && REASONS.includes(plan.statusReason)
    && Array.isArray(plan.invited) && plan.invited.every((p) => typeof p === 'string')
    && Array.isArray(plan.reporters) && plan.reporters.every((r) => typeof r === 'string');
}

// Account deletion (spec 4.13): in every @PLANS report about a deleted plan, the words
// after the "[plan:<id> room:<code>]" prefix (the plan's title and the reporter's note)
// become "[deleted]", as friend-message reports are redacted. Pure; returns how many
// reports changed.
export function redactPlanReports(reports, ids) {
  if (!Array.isArray(reports) || !ids || !(ids.length || ids.size)) return 0;
  const gone = new Set(ids);
  let changed = 0;
  for (const report of reports) {
    if (!report || report.room !== '@PLANS' || typeof report.reason !== 'string') continue;
    const m = /^\[plan:([A-Za-z0-9_-]{22})[^\]]*\]/.exec(report.reason);
    if (!m || !gone.has(m[1])) continue;
    const next = `${m[0]} [deleted]`;
    if (report.reason !== next) { report.reason = next; changed += 1; }
  }
  return changed;
}

export function createPlannedEvents({
  dataDir,
  now = Date.now,
  enabled = false,
  accountsConfigured = false,
  invitesEnabled = false,
  maxFiles = PLAN_LIMITS.maxFiles,
  siteOrigin = () => 'https://drawesome.art',
} = {}) {
  const dir = join(dataDir, '.plans');
  const savedDir = join(dir, 'saved');
  const plans = new Map(); // id -> stored plan
  const byRoom = new Map(); // room code -> Set(id)
  const byOwner = new Map(); // profile id -> Set(id)
  // Hooks into server.js, set by registerRoutes (the room and block-list lookups, and
  // the friends directory for invitations).
  let hooks = { canPlanFor: null, isBlocked: () => false };
  let friendHooks = { friend: () => null, friendsOf: () => [] };

  const index = (map, key, id, add) => {
    if (add) {
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(id);
    } else if (map.has(key)) {
      map.get(key).delete(id);
      if (!map.get(key).size) map.delete(key);
    }
  };
  const remember = (plan) => {
    plans.set(plan.id, plan);
    index(byRoom, plan.room, plan.id, true);
    index(byOwner, plan.owner, plan.id, true);
  };
  const forget = (plan) => {
    plans.delete(plan.id);
    index(byRoom, plan.room, plan.id, false);
    index(byOwner, plan.owner, plan.id, false);
  };

  // ---- Load (an unreadable file is skipped and logged, like the Wall loader) ----
  let names = [];
  try { names = readdirSync(dir); } catch { names = []; }
  for (const name of names) {
    const m = PLAN_FILE_RE.exec(name);
    if (!m) continue;
    try {
      const plan = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (!validStored(plan, m[1])) throw new Error('invalid');
      remember(plan);
    } catch {
      console.warn('[plans] Skipped an unreadable plan file');
    }
  }

  // A secret for hashing reporter keys (an account id or an address), kept in a 0600
  // file beside the plans, so a stored key can't be reversed by guessing addresses.
  let reporterSecret = null;
  function secret() {
    if (reporterSecret) return reporterSecret;
    const file = join(dir, '.reporter-key');
    try { reporterSecret = readFileSync(file, 'utf8').trim() || null; } catch { reporterSecret = null; }
    if (!reporterSecret) {
      reporterSecret = randomBytes(32).toString('hex');
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(file, reporterSecret, { mode: 0o600 });
      } catch { /* kept in memory for this run */ }
    }
    return reporterSecret;
  }
  const reporterKey = (raw) => createHmac('sha256', secret()).update(String(raw)).digest('hex').slice(0, 24);

  // ---- Files -----------------------------------------------------------------------
  function atomicWrite(file, value) {
    mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    let fd;
    try {
      fd = openSync(temp, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify(value));
      fsyncSync(fd); closeSync(fd); fd = undefined;
      renameSync(temp, file);
    } finally {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(temp); } catch { /* renamed, or never created */ }
    }
  }
  const planFile = (id) => join(dir, `${id}.json`);
  // Write first, then replace the plan in memory. Throws when the write fails.
  function save(next) {
    atomicWrite(planFile(next.id), next);
    const before = plans.get(next.id);
    if (before) forget(before);
    remember(next);
    return next;
  }
  function drop(plan) {
    try { unlinkSync(planFile(plan.id)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    forget(plan);
  }
  const savedFile = (pid) => join(savedDir, `${pid}.json`);
  function readSaved(pid) {
    if (!PROFILE_RE.test(String(pid || ''))) return [];
    try {
      const data = JSON.parse(readFileSync(savedFile(pid), 'utf8'));
      return Array.isArray(data.ids) ? data.ids.filter((id) => typeof id === 'string' && PLAN_ID_RE.test(id)) : [];
    } catch {
      return [];
    }
  }
  function writeSaved(pid, ids) {
    if (!ids.length) {
      try { unlinkSync(savedFile(pid)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      return;
    }
    atomicWrite(savedFile(pid), { version: 1, ids });
  }

  // ---- State on read ----------------------------------------------------------------
  const blocked = (plan) => {
    try { return !!hooks.isBlocked(plan.owner); } catch { return true; }
  };
  // Settle a plan before anyone sees or uses it: a scheduled plan whose owner no longer
  // hosts its room (or whose room is gone) is cancelled. Returns the current plan.
  function settle(plan, ms = now()) {
    if (!plan || plan.status !== 'scheduled' || ms >= endOf(plan) || typeof hooks.canPlanFor !== 'function') return plan;
    let verdict;
    try { verdict = hooks.canPlanFor(plan.room, plan.owner); } catch { verdict = { ok: true }; }
    if (verdict && verdict.ok) return plan;
    const reason = verdict && verdict.reason === 'no_room' ? 'room_closed' : 'host_left';
    try {
      return save({ ...plan, status: 'cancelled', statusReason: reason, sequence: plan.sequence + 1, updatedAt: ms });
    } catch {
      console.error('[plans] Could not record a cancelled plan');
      return { ...plan, status: 'cancelled', statusReason: reason };
    }
  }
  // The plan as people may see it: null when unknown, removed, or its owner is blocked.
  function visiblePlan(id, ms = now()) {
    if (typeof id !== 'string' || !PLAN_ID_RE.test(id)) return null; // never touches the disk
    const plan = plans.get(id);
    if (!plan || plan.status === 'removed' || blocked(plan)) return null;
    return settle(plan, ms);
  }

  // ---- Friend invitations (spec 4.11, 5.3) -------------------------------------------
  // An invitation shows the host's words to someone who opened no link, which is what a
  // friend message does, so it follows the friend-message switch (`invitesEnabled`):
  // while that is off nobody is shown as invited, and the invite route answers 503.
  // `owner`'s accepted friends as a Map of profile id -> friend row; empty when the
  // directory is unavailable. Rows carry the friend's code, name and messagesOff.
  function friendsById(owner) {
    try {
      const rows = friendHooks.friendsOf(owner) || [];
      return new Map(rows.filter((row) => row && typeof row.id === 'string').map((row) => [row.id, row]));
    } catch {
      return new Map();
    }
  }
  // Whether `pid` sees `plan` as an invitation now: invites are on, the host invited them,
  // the two are still accepted friends and `pid` has not turned messages off. `cache`
  // (owner -> friendsById) saves lookups when many plans are checked at once.
  function invitedNow(plan, pid, cache = null) {
    if (!invitesEnabled || !pid || pid === plan.owner || !plan.invited.includes(pid)) return false;
    let friends = cache?.get(plan.owner);
    if (!friends) {
      friends = friendsById(plan.owner);
      cache?.set(plan.owner, friends);
    }
    const row = friends.get(pid);
    return !!row && row.messagesOff !== true;
  }
  // The friends the owner invited who can see the invitation now, as { code, name }.
  function invitedFriendsOf(plan) {
    if (!invitesEnabled || !plan.invited.length) return [];
    const friends = friendsById(plan.owner);
    return plan.invited.map((id) => friends.get(id))
      .filter((row) => row && row.messagesOff !== true)
      .map((row) => ({ code: row.code, name: row.name }));
  }

  // ---- Views -----------------------------------------------------------------------
  let roomInfo = () => null;
  let calendarLabel = () => null;
  function themeRefView(ref) {
    if (!ref) return null;
    let label = null;
    try { label = calendarLabel(ref.id); } catch { label = null; }
    return label ? { kind: 'calendar', id: label.id, title: label.title, href: label.href } : null;
  }
  function roomView(code) {
    let info = null;
    try { info = roomInfo(code); } catch { info = null; }
    return { code, title: info?.title || null, kind: info?.kind === 'studio' ? 'studio' : 'private' };
  }
  function publicView(plan, pid = null) {
    const held = plan.status === 'held';
    return {
      id: plan.id,
      title: held ? null : plan.title,
      theme: held ? null : plan.theme,
      themeRef: held ? null : themeRefView(plan.themeRef),
      startsAt: plan.startsAt,
      endsAt: endOf(plan),
      status: plan.status,
      statusReason: plan.statusReason,
      room: held ? null : roomView(plan.room),
      sequence: plan.sequence,
      mine: !!pid && plan.owner === pid,
      saved: !!pid && readSaved(pid).includes(plan.id),
      invited: invitedNow(plan, pid),
    };
  }
  function ownerView(plan) {
    return {
      ...publicView(plan, plan.owner),
      tz: plan.tz,
      invitedFriends: invitedFriendsOf(plan),
      reports: plan.status === 'held' ? plan.reporters.length : 0,
    };
  }
  function adminView(plan) {
    const { reporters, ...rest } = plan;
    return { ...rest, endsAt: endOf(plan), reports: reporters.length, ownerBlocked: blocked(plan) };
  }
  const viewFor = (plan, pid) => (pid && plan.owner === pid ? ownerView(plan) : publicView(plan, pid));

  // ---- Room hooks (server.js) -------------------------------------------------------
  // A scheduled or held plan for `code` that ends after ms - 24 h keeps the room out of
  // the idle sweep.
  function holdsRoom(code, ms = now()) {
    const ids = byRoom.get(code);
    if (!ids) return false;
    for (const id of ids) {
      const plan = plans.get(id);
      if (plan && (plan.status === 'scheduled' || plan.status === 'held') && endOf(plan) > ms - PLAN_LIMITS.holdRoomAfterMs) return true;
    }
    return false;
  }
  // The room is being closed: its scheduled plans that have not ended are cancelled.
  function roomClosed(code, ms = now()) {
    const ids = byRoom.get(code);
    if (!ids) return 0;
    let cancelled = 0;
    for (const id of [...ids]) {
      const plan = plans.get(id);
      if (!plan || plan.status !== 'scheduled' || endOf(plan) <= ms) continue;
      try {
        save({ ...plan, status: 'cancelled', statusReason: 'room_closed', sequence: plan.sequence + 1, updatedAt: ms });
        cancelled += 1;
      } catch {
        console.error('[plans] Could not record a plan cancelled with its room');
      }
    }
    return cancelled;
  }
  // The scheduled plan whose words show in the room now (from 30 minutes before it
  // starts until it ends): one already under way wins, else the soonest.
  function livePlan(code, ms) {
    const ids = byRoom.get(code);
    if (!ids) return null;
    let best = null;
    for (const id of ids) {
      const plan = plans.get(id);
      if (!plan || plan.status !== 'scheduled') continue;
      if (ms < plan.startsAt - PLAN_LIMITS.liveBeforeMs || ms >= endOf(plan)) continue;
      const started = plan.startsAt <= ms;
      const bestStarted = best && best.startsAt <= ms;
      if (!best || (started && !bestStarted) || (started && bestStarted && plan.startsAt > best.startsAt)
        || (!started && !bestStarted && plan.startsAt < best.startsAt)) best = plan;
    }
    if (!best || blocked(best)) return null;
    const current = settle(best, ms);
    return current.status === 'scheduled' ? current : null;
  }
  // '🎉 <title>: <theme>' in a private (friends) room during a scheduled plan; null in an
  // artist studio (anyone can watch one) and everywhere else.
  function liveTheme(code, ms = now(), audience = null) {
    if (!enabled || audience !== 'friends' || !byRoom.has(code)) return null;
    const plan = livePlan(code, ms);
    return plan ? `🎉 ${plan.title}: ${plan.theme}` : null;
  }
  // Room codes with a plan in its live window (the 60-second prompt tick checks them).
  function liveRooms(ms = now()) {
    if (!enabled) return [];
    const out = [];
    for (const code of byRoom.keys()) if (livePlan(code, ms)) out.push(code);
    return out;
  }

  // ---- Erasure and sweep --------------------------------------------------------------
  // Account deletion: the account's plan files, its saved list, its id in other plans'
  // invitations and its hashed key in their reporters. Returns the deleted plan ids.
  // Throws when a file cannot be changed (the caller answers 503 and the client retries).
  function scrub(profileId) {
    const pid = String(profileId || '');
    if (!pid) return [];
    const gone = [];
    for (const id of [...(byOwner.get(pid) || [])]) {
      const plan = plans.get(id);
      if (!plan) continue;
      drop(plan);
      gone.push(id);
    }
    if (PROFILE_RE.test(pid)) writeSaved(pid, []);
    // The reporter key is only worked out when some plan has reporters, so erasure with
    // planning unused writes nothing (the key file is created on first use).
    const anyReporters = [...plans.values()].some((plan) => plan.reporters.length > 0);
    const key = anyReporters ? reporterKey(`pb:${pid}`) : null;
    for (const plan of [...plans.values()]) {
      const invited = plan.invited.filter((p) => p !== pid);
      const reporters = key ? plan.reporters.filter((r) => !entryKeys(r).includes(key)) : plan.reporters;
      if (invited.length !== plan.invited.length || reporters.length !== plan.reporters.length) {
        save({ ...plan, invited, reporters });
      }
    }
    return gone;
  }
  // The ids of the account's plans (erasure redacts the reports quoting them before
  // scrub deletes the files, so a retry after a partial failure still finds them).
  function ownedIds(profileId) {
    return [...(byOwner.get(String(profileId || '')) || [])];
  }
  // Delete plans 7 days after they end (or 24 hours after an unreported cancel); every
  // saved list drops ids whose plan is gone.
  function sweep(ms = now()) {
    let pruned = 0;
    for (const plan of [...plans.values()]) {
      if (prunable(plan, ms)) {
        try { drop(plan); pruned += 1; } catch { console.error('[plans] Could not delete an expired plan'); }
      }
    }
    let lists = [];
    try { lists = readdirSync(savedDir); } catch { lists = []; }
    for (const name of lists) {
      const m = /^([A-Za-z0-9_-]{1,64})\.json$/.exec(name);
      if (!m) continue;
      const ids = readSaved(m[1]);
      const kept = ids.filter((id) => plans.has(id));
      if (kept.length !== ids.length) {
        try { writeSaved(m[1], kept); } catch { console.error('[plans] Could not prune a saved list'); }
      }
    }
    return pruned;
  }
  sweep();
  const sweepTimer = setInterval(() => sweep(), SWEEP_MS);
  sweepTimer.unref?.();
  function stop() { clearInterval(sweepTimer); }

  // ---- Validation ---------------------------------------------------------------------
  // Checks the editable fields present in `body` (all of them on create). Returns
  // { fields } or { status, body } for the error answer.
  function validateFields(body, { creating, ms }) {
    const out = {};
    if (creating || body.startsAt !== undefined) {
      const startsAt = body.startsAt;
      if (!Number.isSafeInteger(startsAt) || startsAt < ms + PLAN_LIMITS.minLeadMs || startsAt > ms + PLAN_LIMITS.maxLeadMs) {
        return { status: 400, body: { error: 'bad_time' } };
      }
      out.startsAt = startsAt;
    }
    if (creating || body.durationMin !== undefined) {
      if (!PLAN_LIMITS.durations.includes(body.durationMin)) return { status: 400, body: { error: 'bad_duration' } };
      out.durationMin = body.durationMin;
    }
    if (creating || body.tz !== undefined) {
      if (typeof body.tz !== 'string' || !body.tz || body.tz.length > PLAN_LIMITS.tzMax || !isTimeZone(body.tz)) {
        return { status: 400, body: { error: 'bad_tz' } };
      }
      out.tz = body.tz;
    }
    if (body.themeRef !== undefined && body.themeRef !== null) {
      const ref = body.themeRef;
      let label = null;
      if (plainObject(ref) && Object.keys(ref).every((k) => k === 'kind' || k === 'id') && ref.kind === 'calendar'
        && typeof ref.id === 'string' && CALENDAR_ID_RE.test(ref.id)) {
        try { label = calendarLabel(ref.id); } catch { label = null; }
      }
      if (!label) return { status: 400, body: { error: 'bad_theme_ref' } };
      out.themeRef = { kind: 'calendar', id: label.id };
    } else if (creating || body.themeRef === null) {
      out.themeRef = null;
    }
    for (const [field, max] of [['title', PLAN_LIMITS.titleMax], ['theme', PLAN_LIMITS.themeMax]]) {
      if (!creating && body[field] === undefined) continue;
      const checked = checkPlanText(body[field], { max });
      if (!checked.ok) return { status: 422, body: { error: 'text_refused', field, reason: checked.reason }, report: checked.report, text: body[field] };
      out[field] = checked.text;
    }
    return { fields: out };
  }
  const upcomingFor = (pid, ms) => [...(byOwner.get(pid) || [])]
    .map((id) => plans.get(id))
    .filter((p) => p && (p.status === 'scheduled' || p.status === 'held') && endOf(p) > ms).length;
  // Every file the owner has (any status) that the sweep would not delete yet.
  const filesFor = (pid, ms) => [...(byOwner.get(pid) || [])]
    .map((id) => plans.get(id)).filter((p) => p && !prunable(p, ms)).length;
  // The global cap counts live plans only (scheduled or held, owner not blocked), so
  // cancelled plans waiting for the sweep never lock planning for everyone.
  const countedFiles = (ms) => [...plans.values()]
    .filter((p) => (p.status === 'scheduled' || p.status === 'held') && !prunable(p, ms) && !blocked(p)).length;
  function newId() {
    for (;;) {
      const id = randomBytes(16).toString('base64url');
      if (PLAN_ID_RE.test(id) && !plans.has(id) && !existsSync(planFile(id))) return id;
    }
  }

  // ---- Routes ----------------------------------------------------------------------------
  function registerRoutes(app, {
    identity, isBlocked = () => false, ip = () => '', rateOk = () => true, fileReport = () => null, adminGuard,
    canPlanFor, roomInfo: roomInfoHook, friends = null, calendarLabel: labelHook, myRooms = () => [],
    roomLookupsPerMin = PLAN_LIMITS.roomLookupsPerMin,
  }) {
    hooks = { canPlanFor, isBlocked: (owner) => isBlocked(owner) };
    if (typeof roomInfoHook === 'function') roomInfo = roomInfoHook;
    if (typeof labelHook === 'function') calendarLabel = labelHook;
    if (friends && typeof friends.friend === 'function' && typeof friends.friendsOf === 'function') friendHooks = friends;

    const noStore = (res) => res.set('Cache-Control', 'private, no-store').set('Vary', 'Authorization');
    const fail = (res, status, body) => res.status(status).json(body);
    // Planning switched off: accounts unconfigured (except the public read), or the flag.
    const gate = (publicRead = false) => (req, res, next) => {
      noStore(res);
      if (!accountsConfigured && !publicRead) return fail(res, 503, { error: 'accounts_unconfigured' });
      if (!enabled) return fail(res, 503, { error: 'planning_disabled' });
      next();
    };
    const limit = (key, max, windowMs) => (req, res, next) => {
      if (!rateOk(`${key}:${ip(req)}`, max, windowMs)) return fail(res, 429, { error: 'slow_down' });
      next();
    };
    async function whoIs(req) {
      try {
        const who = await identity(req);
        return who && who.profileId ? String(who.profileId) : null;
      } catch {
        return null;
      }
    }
    // Signed in and not blocked, or the answer has been sent.
    async function signedIn(req, res) {
      const pid = await whoIs(req);
      if (!pid) { fail(res, 401, { error: 'signin_required' }); return null; }
      if (isBlocked(pid, ip(req))) { fail(res, 403, { error: 'blocked' }); return null; }
      return pid;
    }
    const json = express.json({ limit: '4kb' });
    const body = (req) => (plainObject(req.body) ? req.body : {});
    const onlyKeys = (value, keys) => Object.keys(value).every((k) => keys.includes(k));
    function persistFailed(res) {
      console.error('[plans] A plan write failed; nothing changed');
      return fail(res, 503, { error: 'persistence_failed' });
    }
    // A severe word in refused plan text files an automatic report, as the Wall does.
    function reportRefused(outcome, room) {
      if (!outcome.report) return;
      try {
        fileReport({ room: '@PLANS', reason: `[plan-text room:${room}] refused for language: "${String(outcome.text ?? '').slice(0, 120)}"`, reporterName: 'plan-filter', source: 'auto' });
      } catch { /* a report never blocks the answer */ }
    }
    // Creates and edits: 10 an hour per account, 30 an hour per address (counted once a
    // request is valid); refused text is bounded separately so the filter can't be probed.
    const writeOk = (pid, req) => rateOk(`plans-write:pb:${pid}`, 10, HOUR) && rateOk(`plans-write-ip:${ip(req)}`, 30, HOUR);
    const refusedOk = (req) => rateOk(`plans-refused:${ip(req)}`, 20, 10 * MINUTE);

    app.use('/api/plans', (req, res, next) => (req.method === 'GET' && /^\/[A-Za-z0-9_-]{1,40}$/.test(req.path) && req.path !== '/rooms'
      ? gate(true)(req, res, next) : gate(false)(req, res, next)));
    app.use('/api/me/plans', gate(false));
    app.use(['/api/plans', '/api/me/plans'], json);

    // The rooms this person may plan for (private rooms they own or co-host, their studios).
    app.get('/api/plans/rooms', limit('plans-read', 60, MINUTE), async (req, res) => {
      const pid = await signedIn(req, res);
      if (!pid) return;
      let list = [];
      try { list = myRooms(pid) || []; } catch { list = []; }
      const out = [];
      for (const room of list) {
        const verdict = canPlanFor(room.code, pid);
        if (verdict && verdict.ok) out.push({ code: room.code, title: verdict.title || room.title || null, kind: verdict.kind });
      }
      res.json({ rooms: out });
    });

    app.post('/api/plans', async (req, res) => {
      const pid = await signedIn(req, res);
      if (!pid) return;
      const input = body(req);
      if (!onlyKeys(input, ['room', ...FIELDS])) return fail(res, 400, { error: 'invalid_request' });
      // A private room's code is its only secret, so this route must not tell codes apart:
      // room lookups share the WebSocket join-miss budget per address (and have their own
      // per account), and "no such room" and "not a room you host" get the same answer.
      if (!rateOk(`plans-room:pb:${pid}`, roomLookupsPerMin, MINUTE) || !rateOk(`joinmiss:${ip(req)}`, roomLookupsPerMin, MINUTE)) {
        return fail(res, 429, { error: 'slow_down' });
      }
      const room = typeof input.room === 'string' ? input.room.trim().toUpperCase() : '';
      if (!ROOM_RE.test(room)) return fail(res, 400, { error: 'bad_room' });
      const verdict = canPlanFor(room, pid);
      if (!verdict || !verdict.ok) return fail(res, 400, { error: 'bad_room' });
      const ms = now();
      const outcome = validateFields(input, { creating: true, ms });
      if (!outcome.fields) {
        if (outcome.status === 422) {
          if (!refusedOk(req)) return fail(res, 429, { error: 'slow_down' });
          reportRefused(outcome, room);
        }
        return fail(res, outcome.status, outcome.body);
      }
      if (upcomingFor(pid, ms) >= PLAN_LIMITS.upcomingPerOwner) return fail(res, 409, { error: 'too_many_plans' });
      if (filesFor(pid, ms) >= PLAN_LIMITS.filesPerOwner) return fail(res, 409, { error: 'too_many_recent' });
      if (countedFiles(ms) >= maxFiles) return fail(res, 503, { error: 'planning_full' });
      if (!writeOk(pid, req)) return fail(res, 429, { error: 'slow_down' });
      const plan = {
        version: 1,
        id: newId(),
        owner: pid,
        room,
        ...outcome.fields,
        sequence: 0,
        status: 'scheduled',
        statusReason: null,
        invited: [],
        reporters: [],
        createdAt: ms,
        updatedAt: ms,
      };
      try { save(plan); } catch { return persistFailed(res); }
      res.status(201).json({ plan: ownerView(plan) });
    });

    app.get('/api/me/plans', limit('plans-read', 60, MINUTE), async (req, res) => {
      const pid = await signedIn(req, res);
      if (!pid) return;
      const ms = now();
      const recent = (plan) => plan && endOf(plan) > ms - PLAN_LIMITS.pruneAfterMs;
      const byStart = (a, b) => a.startsAt - b.startsAt || (a.id < b.id ? -1 : 1);
      const created = [...(byOwner.get(pid) || [])]
        .map((id) => visiblePlan(id, ms)).filter(recent).sort(byStart).map(ownerView);
      const saved = readSaved(pid)
        .map((id) => visiblePlan(id, ms)).filter((plan) => recent(plan) && plan.owner !== pid).sort(byStart)
        .map((plan) => publicView(plan, pid));
      // Plans an accepted friend invited this person to, while invites are on (dormant
      // otherwise: friend messages are off by default).
      const cache = new Map();
      const invited = !invitesEnabled ? [] : [...plans.values()]
        .filter((plan) => plan.owner !== pid && plan.invited.includes(pid))
        .map((plan) => visiblePlan(plan.id, ms))
        .filter((plan) => recent(plan) && invitedNow(plan, pid, cache))
        .sort(byStart)
        .map((plan) => publicView(plan, pid));
      res.json({ created, saved, invited });
    });

    app.get('/api/plans/:id', limit('plans-get', 120, MINUTE), async (req, res) => {
      const plan = visiblePlan(req.params.id);
      if (!plan) return fail(res, 404, { error: 'not_found' });
      const pid = await whoIs(req);
      res.json({ plan: viewFor(plan, pid) });
    });

    app.get('/api/plans/:id/event.ics', limit('plans-get', 120, MINUTE), (req, res) => {
      const plan = visiblePlan(req.params.id);
      if (!plan || plan.status === 'held') return fail(res, 404, { error: 'not_found' });
      res.set('Content-Type', 'text/calendar; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="drawesome-event.ics"');
      const origin = String(siteOrigin() || 'https://drawesome.art').replace(/\/+$/, '');
      res.send(calendarFile([planEvent({ ...plan, endsAt: endOf(plan) }, origin)], { name: 'Drawesome', now: now() }));
    });

    // The owner's own plan (anyone else gets 404), settled.
    async function ownPlan(req, res) {
      const pid = await signedIn(req, res);
      if (!pid) return null;
      const plan = visiblePlan(req.params.id);
      if (!plan || plan.owner !== pid) { fail(res, 404, { error: 'not_found' }); return null; }
      return { pid, plan };
    }

    app.patch('/api/plans/:id', async (req, res) => {
      const own = await ownPlan(req, res);
      if (!own) return;
      const input = body(req);
      if (!onlyKeys(input, FIELDS) || !Object.keys(input).length) return fail(res, 400, { error: 'invalid_request' });
      const ms = now();
      const { plan } = own;
      if (plan.status !== 'scheduled' || ms >= endOf(plan)) return fail(res, 409, { error: 'not_editable' });
      const outcome = validateFields(input, { creating: false, ms });
      if (!outcome.fields) {
        if (outcome.status === 422) {
          if (!refusedOk(req)) return fail(res, 429, { error: 'slow_down' });
          reportRefused(outcome, plan.room);
        }
        return fail(res, outcome.status, outcome.body);
      }
      if (!writeOk(own.pid, req)) return fail(res, 429, { error: 'slow_down' });
      const next = { ...plan, ...outcome.fields, sequence: plan.sequence + 1, updatedAt: ms };
      try { save(next); } catch { return persistFailed(res); }
      res.json({ plan: ownerView(next) });
    });

    app.delete('/api/plans/:id', async (req, res) => {
      const own = await ownPlan(req, res);
      if (!own) return;
      const { plan } = own;
      if (plan.status === 'cancelled') return res.json({ plan: ownerView(plan) });
      const next = { ...plan, status: 'cancelled', statusReason: 'host', sequence: plan.sequence + 1, updatedAt: now() };
      try { save(next); } catch { return persistFailed(res); }
      res.json({ plan: ownerView(next) });
    });

    // Invite accepted friends by their friend codes (the owner only; at most 20 a plan).
    // A code that is not an accepted friend refuses the whole request (400 not_friends,
    // naming the codes); friends who turned messages off are skipped and named. Inviting
    // changes no words, so the plan's sequence stays. Only while friend messages are on.
    app.post('/api/plans/:id/invite', async (req, res) => {
      if (!invitesEnabled) { noStore(res); return fail(res, 503, { error: 'invites_off' }); }
      const own = await ownPlan(req, res);
      if (!own) return;
      const input = body(req);
      const raw = input.codes;
      if (!onlyKeys(input, ['codes']) || !Array.isArray(raw) || !raw.length || raw.length > PLAN_LIMITS.invitedPerPlan
        || !raw.every((code) => typeof code === 'string' && code.length <= 32)) {
        return fail(res, 400, { error: 'invalid_request' });
      }
      const ms = now();
      const { pid, plan } = own;
      if (plan.status !== 'scheduled' || ms >= endOf(plan)) return fail(res, 409, { error: 'not_editable' });
      if (!rateOk(`plans-invite:pb:${pid}`, 30, HOUR)) return fail(res, 429, { error: 'slow_down' });
      const codes = [...new Set(raw.map((code) => code.trim().toUpperCase()))];
      const notFriends = [];
      const skipped = [];
      const adding = [];
      for (const code of codes) {
        let row = null;
        try { row = friendHooks.friend(pid, code); } catch { row = null; }
        if (!row || typeof row.id !== 'string' || row.id === pid) notFriends.push(code);
        else if (row.messagesOff === true) skipped.push(code);
        else adding.push(row.id);
      }
      if (notFriends.length) return fail(res, 400, { error: 'not_friends', codes: notFriends });
      // Invitations of people who are no longer friends are dropped as the list changes.
      const friends = friendsById(pid);
      const invited = [...new Set([...plan.invited.filter((id) => friends.has(id)), ...adding])];
      if (invited.length > PLAN_LIMITS.invitedPerPlan) return fail(res, 409, { error: 'too_many_invited' });
      let next = plan;
      if (invited.length !== plan.invited.length || invited.some((id, i) => id !== plan.invited[i])) {
        next = { ...plan, invited, updatedAt: ms };
        try { save(next); } catch { return persistFailed(res); }
      }
      res.json({ plan: ownerView(next), skipped });
    });

    async function setSaved(req, res, wanted) {
      const pid = await signedIn(req, res);
      if (!pid) return;
      if (!rateOk(`plans-save:pb:${pid}`, 60, 10 * MINUTE)) return fail(res, 429, { error: 'slow_down' });
      const plan = visiblePlan(req.params.id);
      if (!plan) return fail(res, 404, { error: 'not_found' });
      if (!PROFILE_RE.test(pid)) return fail(res, 400, { error: 'bad_account' });
      const ids = readSaved(pid).filter((id) => plans.has(id));
      const has = ids.includes(plan.id);
      if (wanted && !has && ids.length >= PLAN_LIMITS.savedPerAccount) return fail(res, 409, { error: 'too_many_saved' });
      const next = wanted ? (has ? ids : [...ids, plan.id]) : ids.filter((id) => id !== plan.id);
      try { writeSaved(pid, next); } catch { return persistFailed(res); }
      res.json({ saved: wanted });
    }
    app.put('/api/plans/:id/save', (req, res) => setSaved(req, res, true));
    app.delete('/api/plans/:id/save', (req, res) => setSaved(req, res, false));

    // Anyone with the link may report. The second distinct reporter (never the owner) holds
    // the plan until a moderator decides. A signed-in reporter is keyed by the account AND
    // the address, and a report repeats one already made when either key matches, so one
    // person signed in and again signed out counts once. Reports go to the
    // fixed @PLANS label, never the room, so no private room's chat is copied into them.
    app.post('/api/plans/:id/report', limit('plans-report', 5, 10 * MINUTE), async (req, res) => {
      if (!visiblePlan(req.params.id)) return fail(res, 404, { error: 'not_found' });
      const input = body(req);
      const note = typeof input.reason === 'string' ? input.reason.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, PLAN_LIMITS.reportReasonMax) : '';
      const pid = await whoIs(req);
      // Read the plan again after the await: a moderator's Remove, the owner's edit or
      // another report may have landed meanwhile, and saving the copy read before it
      // would undo that.
      const plan = visiblePlan(req.params.id);
      if (!plan) return fail(res, 404, { error: 'not_found' });
      if (pid && pid === plan.owner) return res.json({ ok: true });
      const keys = [...(pid ? [reporterKey(`pb:${pid}`)] : []), reporterKey(`ip:${ip(req)}`)];
      if (plan.reporters.some((entry) => entryKeys(entry).some((k) => keys.includes(k)))) return res.json({ ok: true });
      const entry = keys.join('.');
      const reporters = plan.reporters.length < PLAN_LIMITS.reportersPerPlan ? [...plan.reporters, entry] : plan.reporters;
      const hold = plan.status === 'scheduled' && plan.reporters.length + 1 >= PLAN_LIMITS.holdAtReporters;
      const next = { ...plan, reporters, ...(hold ? { status: 'held', statusReason: 'reports' } : {}), updatedAt: now() };
      try { save(next); } catch { return persistFailed(res); }
      try {
        fileReport({
          room: '@PLANS',
          reason: `[plan:${plan.id} room:${plan.room}] "${plan.title}" / "${plan.theme}"${note ? ` (${note})` : ''}`.slice(0, 300),
          reporterName: 'plan-report',
          source: 'user',
        });
      } catch { /* the hold above already protects viewers */ }
      res.json({ ok: true });
    });

    // ---- Admin (behind the admin login and 2FA); available even with planning off, so a
    // moderator can still act on plans made before it was switched off.
    app.use('/api/admin/plans', (req, res, next) => { noStore(res); if (adminGuard(req, res)) next(); });
    app.get('/api/admin/plans', (req, res) => {
      const filter = req.query.filter === 'upcoming' ? 'upcoming' : 'reported';
      const ms = now();
      let list = [...plans.values()];
      if (filter === 'reported') {
        list = list.filter((p) => p.reporters.length > 0 || p.status === 'held' || p.status === 'removed')
          .sort((a, b) => Number(b.status === 'held') - Number(a.status === 'held') || b.reporters.length - a.reporters.length || b.updatedAt - a.updatedAt);
      } else {
        list = list.filter((p) => p.status === 'scheduled' && endOf(p) > ms).sort((a, b) => a.startsAt - b.startsAt);
      }
      res.json({ plans: list.slice(0, 200).map(adminView), total: plans.size, cap: maxFiles, enabled });
    });
    function moderate(status) {
      return (req, res) => {
        const id = req.params.id;
        const plan = typeof id === 'string' && PLAN_ID_RE.test(id) ? plans.get(id) : null;
        if (!plan) return fail(res, 404, { error: 'not_found' });
        // Restore brings back a held or removed plan (and forgets its reporters, the
        // moderator having decided); anything else is left as it is.
        if (status === 'scheduled' && plan.status !== 'held' && plan.status !== 'removed') return res.json({ plan: adminView(plan) });
        const next = status === 'removed'
          ? { ...plan, status: 'removed', statusReason: 'moderator', updatedAt: now() }
          : { ...plan, status: 'scheduled', statusReason: null, reporters: [], updatedAt: now() };
        try { save(next); } catch { return persistFailed(res); }
        res.json({ plan: adminView(settle(next)) });
      };
    }
    app.post('/api/admin/plans/:id/remove', moderate('removed'));
    app.post('/api/admin/plans/:id/restore', moderate('scheduled'));

    app.use(['/api/plans', '/api/me/plans'], (error, _req, res, next) => {
      if (error.type === 'entity.too.large') return fail(res, 413, { error: 'body_too_large' });
      if (error.type === 'entity.parse.failed') return fail(res, 400, { error: 'invalid_json' });
      next(error);
    });
  }

  return {
    enabled,
    registerRoutes,
    holdsRoom,
    roomClosed,
    liveTheme,
    liveRooms,
    scrub,
    ownedIds,
    redactPlanReports,
    sweep,
    stop,
    // For tests and the admin page.
    count: () => plans.size,
    get: (id) => (plans.has(id) ? { ...plans.get(id) } : null),
  };
}
