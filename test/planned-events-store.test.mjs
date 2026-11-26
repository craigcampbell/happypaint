/* eslint-env node */
// Planned events (server/plannedEvents.js) on an ephemeral Express app with fake hooks
// (accounts, rooms, block list, reports), a scratch data folder and an injected clock.
// Spec 10.1, test/planned-events-store.test.mjs. No server.js, no accounts service.
//   node --test test/planned-events-store.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlannedEvents, redactPlanReports, PLAN_LIMITS } from '../server/plannedEvents.js';
import { parseIcs } from './harness/icsReader.mjs';

const ADMIN = 'plans-admin-key';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const START = Date.parse('2027-02-01T12:00:00Z');

async function fixture(t, { enabled = true, accountsConfigured = true, maxFiles, dataDir = null, invitesEnabled = false, rateOk = () => true } = {}) {
  const dir = dataDir || mkdtempSync(join(tmpdir(), 'drawesome-plans-store-'));
  const clock = { ms: START };
  const rooms = new Map([
    ['PL1', { audience: 'friends', owner: 'host', coHosts: ['cohost'], title: 'Dragon den' }],
    ['PL2', { audience: 'friends', owner: 'host', coHosts: [], title: null }],
    ['ST1', { audience: 'artist_public', owner: 'host', coHosts: [], title: 'Class studio' }],
    ['PUB', { audience: 'kid_safe', owner: 'host', coHosts: [] }],
  ]);
  for (let i = 0; i < 8; i += 1) rooms.set(`OW${i}`, { audience: 'friends', owner: `owner${i}`, coHosts: [] });
  const blockedIds = new Set();
  const reports = [];
  // The friends directory: owner profile id -> accepted friend rows ({ id, code, name, messagesOff }).
  const friendRows = new Map();
  const canPlanFor = (code, pid) => {
    const room = rooms.get(code);
    if (!room) return { ok: false, reason: 'no_room' };
    const kind = room.audience === 'friends' ? 'private' : room.audience === 'artist_public' ? 'studio' : null;
    if (!kind) return { ok: false, reason: 'bad_room' };
    if (room.owner !== pid && !room.coHosts.includes(pid)) return { ok: false, reason: 'not_host' };
    return { ok: true, title: room.title || null, kind };
  };
  const plans = createPlannedEvents({
    dataDir: dir, now: () => clock.ms, enabled, accountsConfigured, invitesEnabled, siteOrigin: () => 'https://example.test',
    ...(maxFiles ? { maxFiles } : {}),
  });
  const app = express();
  plans.registerRoutes(app, {
    identity: async (req) => {
      const m = /^Bearer tok_([A-Za-z0-9_-]+)$/.exec(req.get('authorization') || '');
      return m ? { profileId: m[1] } : null;
    },
    isBlocked: (id) => blockedIds.has(id),
    ip: (req) => req.get('x-test-ip') || '10.0.0.1',
    rateOk,
    fileReport: (report) => { reports.push(report); return report; },
    adminGuard: (req, res) => {
      if (req.get('x-admin-key') === ADMIN) return true;
      res.status(401).json({ error: 'unauthorized' });
      return false;
    },
    canPlanFor,
    roomInfo: (code) => {
      const room = rooms.get(code);
      return room ? { title: room.title || null, kind: room.audience === 'artist_public' ? 'studio' : 'private' } : null;
    },
    myRooms: () => [...rooms.keys()].map((code) => ({ code, title: rooms.get(code).title || null })),
    calendarLabel: (id) => (id === 'valentines-day' ? { id, title: "Valentine's Day", href: '/events/valentines-day' } : null),
    friends: {
      friend: (id, code) => (friendRows.get(id) || []).find((row) => row.code === code) || null,
      friendsOf: (id) => friendRows.get(id) || [],
    },
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    plans.stop();
    server.close();
    if (!dataDir) rmSync(dir, { recursive: true, force: true });
  });
  const request = async (path, { method = 'GET', body, as = null, ip = null, admin = false } = {}) => {
    const headers = {};
    if (as) headers.authorization = `Bearer tok_${as}`;
    if (ip) headers['x-test-ip'] = ip;
    if (admin) headers['x-admin-key'] = ADMIN;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() };
  };
  const draft = (extra = {}) => ({
    room: 'PL1', title: 'Dragon drawing party', theme: 'Dragons who bake cookies',
    startsAt: clock.ms + 2 * DAY, durationMin: 60, tz: 'America/Los_Angeles', ...extra,
  });
  const create = async (as = 'host', extra = {}, ip = null) => request('/api/plans', { method: 'POST', as, ip, body: draft(extra) });
  // Make two accounts accepted friends (both rows, as the directory keeps them).
  const befriend = (a, b, { messagesOff = false } = {}) => {
    const code = (id) => id.toUpperCase().padEnd(12, 'Z').slice(0, 12);
    friendRows.set(a, [...(friendRows.get(a) || []).filter((r) => r.id !== b), { id: b, code: code(b), name: b, messagesOff }]);
    friendRows.set(b, [...(friendRows.get(b) || []).filter((r) => r.id !== a), { id: a, code: code(a), name: a, messagesOff: false }]);
    return code(b);
  };
  const unfriend = (a, b) => {
    friendRows.set(a, (friendRows.get(a) || []).filter((r) => r.id !== b));
    friendRows.set(b, (friendRows.get(b) || []).filter((r) => r.id !== a));
  };
  return { dir, clock, plans, rooms, blockedIds, reports, request, draft, create, friendRows, befriend, unfriend };
}

test('create, read and the views: the id is the capability; guests never see the owner or the time zone', async (t) => {
  const f = await fixture(t);
  const made = await f.create();
  assert.equal(made.status, 201);
  const plan = made.body.plan;
  assert.match(plan.id, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(plan.tz, 'America/Los_Angeles');
  assert.equal(plan.mine, true);
  assert.equal(plan.sequence, 0);
  assert.equal(plan.endsAt, plan.startsAt + 60 * MIN);
  assert.deepEqual(plan.room, { code: 'PL1', title: 'Dragon den', kind: 'private' });
  assert.equal(made.headers.get('cache-control'), 'private, no-store');
  assert.equal(made.headers.get('vary'), 'Authorization');
  const file = join(f.dir, '.plans', `${plan.id}.json`);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(stored.owner, 'host');
  assert.equal(stored.status, 'scheduled');

  const guest = await f.request(`/api/plans/${plan.id}`);
  assert.equal(guest.status, 200);
  assert.equal(guest.headers.get('cache-control'), 'private, no-store');
  for (const key of ['tz', 'owner', 'reporters', 'invitedFriends']) assert.equal(Object.hasOwn(guest.body.plan, key), false, key);
  assert.equal(guest.body.plan.mine, false);
  assert.equal(guest.body.plan.title, 'Dragon drawing party');
  assert.equal(JSON.stringify(guest.body).includes('host'), false);
  const other = await f.request(`/api/plans/${plan.id}`, { as: 'cousin' });
  assert.equal(other.body.plan.mine, false);
  assert.equal(Object.hasOwn(other.body.plan, 'tz'), false);
  const owner = await f.request(`/api/plans/${plan.id}`, { as: 'host' });
  assert.equal(owner.body.plan.mine, true);
  assert.equal(owner.body.plan.tz, 'America/Los_Angeles');

  // A calendar idea links back to its event.
  const withRef = await f.create('host', { themeRef: { kind: 'calendar', id: 'valentines-day' } });
  assert.deepEqual(withRef.body.plan.themeRef, { kind: 'calendar', id: 'valentines-day', title: "Valentine's Day", href: '/events/valentines-day' });
  assert.equal((await f.create('host', { themeRef: { kind: 'calendar', id: 'not-an-event' } })).body.error, 'bad_theme_ref');

  // Malformed and unknown ids are 404 and never read from disk.
  for (const id of ['short', 'A'.repeat(23), '..%2F..%2Fetc', 'B'.repeat(22)]) {
    assert.equal((await f.request(`/api/plans/${id}`)).status, 404, id);
  }
});

test('who may plan, and the refused inputs', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/plans', { method: 'POST', body: f.draft() })).status, 401);
  // Someone else's room answers exactly like a room that does not exist (fix round 1, D1).
  assert.deepEqual((await f.create('cousin')).body, { error: 'bad_room' });
  assert.equal((await f.create('cousin')).status, 400);
  assert.equal((await f.create('cohost')).status, 201);
  assert.equal((await f.create('host', { room: 'ST1' })).body.plan.room.kind, 'studio');
  for (const room of ['PUB', 'NOPE', 'bad code!', '']) {
    const res = await f.create('host', { room });
    assert.equal(res.status, 400, room);
    assert.equal(res.body.error, 'bad_room', room);
  }
  const ms = f.clock.ms;
  for (const startsAt of [ms + 4 * MIN, ms + 91 * DAY, 'soon', 1.5]) assert.equal((await f.create('host', { startsAt })).body.error, 'bad_time');
  assert.equal((await f.create('host', { startsAt: ms + 5 * MIN })).status, 201);
  assert.equal((await f.create('host', { startsAt: ms + 90 * DAY })).status, 201);
  assert.equal((await f.create('host', { durationMin: 50 })).body.error, 'bad_duration');
  for (const tz of ['Mars/Base', '', 'x'.repeat(65), 7]) assert.equal((await f.create('host', { tz })).body.error, 'bad_tz');
  assert.equal((await f.create('host', { extra: 1 })).body.error, 'invalid_request');
  f.blockedIds.add('host');
  assert.equal((await f.create('host')).status, 403);
  f.blockedIds.delete('host');
  const rooms = await f.request('/api/plans/rooms', { as: 'host' });
  assert.deepEqual(rooms.body.rooms.map((r) => r.code), ['PL1', 'PL2', 'ST1']);
  assert.equal((await f.request('/api/plans/rooms')).status, 401);
});

test('plan text: refused words answer 422 with the field and reason; severe words file an automatic @PLANS report', async (t) => {
  const f = await fixture(t);
  let res = await f.create('host', { title: 'win 1000 robux party' });
  assert.equal(res.status, 422);
  assert.deepEqual(res.body, { error: 'text_refused', field: 'title', reason: 'lure' });
  res = await f.create('host', { theme: 'text me 555 123 4567' });
  assert.deepEqual(res.body, { error: 'text_refused', field: 'theme', reason: 'contact_details' });
  res = await f.create('host', { title: 'a'.repeat(49) });
  assert.deepEqual(res.body, { error: 'text_refused', field: 'title', reason: 'too_long' });
  assert.equal(f.reports.length, 0);
  res = await f.create('host', { title: 'porn jam' });
  assert.deepEqual(res.body, { error: 'text_refused', field: 'title', reason: 'language' });
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].room, '@PLANS');
  assert.equal(f.reports[0].source, 'auto');
  assert.equal(readdirSync(f.dir).includes('.plans') ? readdirSync(join(f.dir, '.plans')).filter((n) => n.endsWith('.json')).length : 0, 0);
});

test('edit (sequence + 1), cancel, and what the owner alone may do; the calendar file follows', async (t) => {
  const f = await fixture(t);
  const { id } = (await f.create()).body.plan;
  let ics = parseIcs((await f.request(`/api/plans/${id}/event.ics`)).body);
  assert.equal(ics.events[0].SEQUENCE, '0');
  assert.equal(ics.events[0].UID, `plan-${id}@drawesome.art`);
  assert.match(ics.events[0].DTSTART, /^\d{8}T\d{6}Z$/);
  assert.ok(!JSON.stringify(ics).includes('PL1'), 'no room code in the file');
  assert.equal(ics.events[0].URL, `https://example.test/plan/${id}`);

  assert.equal((await f.request(`/api/plans/${id}`, { method: 'PATCH', as: 'cousin', body: { title: 'Mine now' } })).status, 404);
  assert.equal((await f.request(`/api/plans/${id}`, { method: 'PATCH', body: { title: 'Mine now' } })).status, 401);
  assert.equal((await f.request(`/api/plans/${id}`, { method: 'PATCH', as: 'host', body: { room: 'PL2' } })).body.error, 'invalid_request');
  assert.equal((await f.request(`/api/plans/${id}`, { method: 'PATCH', as: 'host', body: { startsAt: f.clock.ms } })).body.error, 'bad_time');
  let res = await f.request(`/api/plans/${id}`, { method: 'PATCH', as: 'host', body: { title: 'Dragon party', durationMin: 90 } });
  assert.equal(res.status, 200);
  assert.equal(res.body.plan.title, 'Dragon party');
  assert.equal(res.body.plan.sequence, 1);
  assert.equal(res.body.plan.endsAt - res.body.plan.startsAt, 90 * MIN);
  ics = parseIcs((await f.request(`/api/plans/${id}/event.ics`)).body);
  assert.equal(ics.events[0].SEQUENCE, '1');

  assert.equal((await f.request(`/api/plans/${id}`, { method: 'DELETE', as: 'cousin' })).status, 404);
  res = await f.request(`/api/plans/${id}`, { method: 'DELETE', as: 'host' });
  assert.equal(res.body.plan.status, 'cancelled');
  assert.equal(res.body.plan.statusReason, 'host');
  assert.equal(res.body.plan.sequence, 2);
  ics = parseIcs((await f.request(`/api/plans/${id}/event.ics`)).body);
  assert.equal(ics.events[0].STATUS, 'CANCELLED');
  assert.equal((await f.request(`/api/plans/${id}`, { method: 'PATCH', as: 'host', body: { title: 'Back on' } })).body.error, 'not_editable');
  // An ended plan cannot be edited either.
  const later = (await f.create()).body.plan;
  f.clock.ms = later.endsAt + MIN;
  assert.equal((await f.request(`/api/plans/${later.id}`, { method: 'PATCH', as: 'host', body: { title: 'Again' } })).body.error, 'not_editable');
});

test('reports: the owner never counts; the second distinct reporter holds the plan; a moderator restores or removes it', async (t) => {
  const f = await fixture(t);
  const { id } = (await f.create()).body.plan;
  await f.request(`/api/plans/${id}/report`, { method: 'POST', as: 'host', body: { reason: 'me' } });
  assert.equal(f.plans.get(id).reporters.length, 0);
  assert.equal(f.reports.length, 0);
  await f.request(`/api/plans/${id}/report`, { method: 'POST', ip: '10.0.0.7', body: { reason: 'rude' } });
  await f.request(`/api/plans/${id}/report`, { method: 'POST', ip: '10.0.0.7', body: { reason: 'again' } });
  assert.equal(f.plans.get(id).status, 'scheduled');
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].room, '@PLANS');
  assert.equal(f.reports[0].reporterName, 'plan-report');
  assert.match(f.reports[0].reason, new RegExp(`^\\[plan:${id} room:PL1\\] "Dragon drawing party"`));
  assert.ok(!f.plans.get(id).reporters.some((k) => k.includes('10.0.0.7')), 'reporter keys are hashed');
  await f.request(`/api/plans/${id}/report`, { method: 'POST', as: 'cousin', body: {} });
  assert.equal(f.plans.get(id).status, 'held');
  assert.equal(f.plans.get(id).statusReason, 'reports');
  const view = (await f.request(`/api/plans/${id}`)).body.plan;
  assert.equal(view.status, 'held');
  assert.equal(view.title, null);
  assert.equal(view.theme, null);
  assert.equal(view.room, null);
  const ownerView = (await f.request(`/api/plans/${id}`, { as: 'host' })).body.plan;
  assert.equal(ownerView.reports, 2);
  assert.equal(ownerView.title, null);
  assert.equal((await f.request(`/api/plans/${id}/event.ics`)).status, 404);
  assert.equal(f.plans.liveTheme('PL1', JSON.parse(readFileSync(join(f.dir, '.plans', `${id}.json`), 'utf8')).startsAt, 'friends'), null);

  assert.equal((await f.request('/api/admin/plans')).status, 401);
  const listed = (await f.request('/api/admin/plans?filter=reported', { admin: true })).body;
  assert.equal(listed.plans[0].id, id);
  assert.equal(listed.plans[0].reports, 2);
  assert.equal(listed.plans[0].owner, 'host');
  assert.equal(Object.hasOwn(listed.plans[0], 'reporters'), false);
  let res = await f.request(`/api/admin/plans/${id}/restore`, { method: 'POST', admin: true });
  assert.equal(res.body.plan.status, 'scheduled');
  assert.equal(res.body.plan.reports, 0);
  assert.equal((await f.request(`/api/plans/${id}`)).body.plan.title, 'Dragon drawing party');
  res = await f.request(`/api/admin/plans/${id}/remove`, { method: 'POST', admin: true });
  assert.equal(res.body.plan.status, 'removed');
  assert.equal((await f.request(`/api/plans/${id}`)).status, 404);
  assert.equal((await f.request(`/api/plans/${id}`, { as: 'host' })).status, 404);
  assert.equal((await f.request('/api/me/plans', { as: 'host' })).body.created.length, 0);
});

test('room lookups are bounded per account and per address before the room is looked up, and misses all look alike', async (t) => {
  // A counting limiter like server.js's rateOk.
  const hits = new Map();
  const rateOk = (key, max) => {
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    return n <= max;
  };
  const f = await fixture(t, { rateOk });
  const answers = new Set();
  for (let i = 0; i < PLAN_LIMITS.roomLookupsPerMin; i += 1) {
    const res = await f.create('cousin', { room: i % 2 ? 'PL1' : `NO${i}` });
    answers.add(`${res.status} ${JSON.stringify(res.body)}`);
  }
  assert.deepEqual([...answers], ['400 {"error":"bad_room"}'], 'a real room and a made-up code answer the same');
  const limited = await f.create('cousin', { room: 'PL1' });
  assert.deepEqual([limited.status, limited.body], [429, { error: 'slow_down' }]);
  assert.equal(hits.get('plans-room:pb:cousin'), PLAN_LIMITS.roomLookupsPerMin + 1);
  // The address budget is the WebSocket join-miss budget: another account behind it is limited too.
  assert.equal((await f.create('host')).status, 429);
  assert.ok(hits.get('joinmiss:10.0.0.1') > PLAN_LIMITS.roomLookupsPerMin);
  assert.equal((await f.create('host', { room: 'PL1' }, '10.0.0.2')).status, 201);
});

test('one person reporting signed in and again signed out (or from a second account at the same address) counts once', async (t) => {
  const f = await fixture(t);
  const { id } = (await f.create()).body.plan;
  await f.request(`/api/plans/${id}/report`, { method: 'POST', as: 'rep1', ip: '192.0.2.201', body: {} });
  await f.request(`/api/plans/${id}/report`, { method: 'POST', ip: '192.0.2.201', body: {} });
  await f.request(`/api/plans/${id}/report`, { method: 'POST', as: 'rep2', ip: '192.0.2.201', body: {} });
  await f.request(`/api/plans/${id}/report`, { method: 'POST', as: 'rep1', ip: '192.0.2.202', body: {} });
  assert.equal(f.plans.get(id).status, 'scheduled');
  assert.equal(f.plans.get(id).reporters.length, 1);
  assert.equal(f.reports.length, 1);
  // Anonymous first, then signed in from the same address: still one.
  const other = (await f.create('host', { room: 'PL2' })).body.plan;
  await f.request(`/api/plans/${other.id}/report`, { method: 'POST', ip: '192.0.2.9', body: {} });
  await f.request(`/api/plans/${other.id}/report`, { method: 'POST', as: 'rep3', ip: '192.0.2.9', body: {} });
  assert.equal(f.plans.get(other.id).status, 'scheduled');
  // A second person (another account at another address) holds it.
  await f.request(`/api/plans/${id}/report`, { method: 'POST', as: 'rep4', ip: '198.51.100.4', body: {} });
  assert.equal(f.plans.get(id).status, 'held');
  assert.equal(f.plans.get(id).reporters.length, 2);
  // Erasing rep1 takes their entry out (both keys went in together).
  f.plans.scrub('rep1');
  assert.equal(f.plans.get(id).reporters.length, 1);
});

test('cancelled plans: gone 24 hours after an unreported cancel, never counted toward planning_full; 20 files per owner', async (t) => {
  const f = await fixture(t, { maxFiles: 3 });
  // Cancel-and-plan-again cycling fills neither the global cap nor the disk for long.
  for (let i = 0; i < 6; i += 1) {
    const made = await f.create('owner0', { room: 'OW0' });
    assert.equal(made.status, 201, `cycle ${i}`);
    assert.equal((await f.request(`/api/plans/${made.body.plan.id}`, { method: 'DELETE', as: 'owner0' })).body.plan.status, 'cancelled');
  }
  assert.equal(f.plans.count(), 6);
  assert.equal((await f.create('owner1', { room: 'OW1' })).status, 201, 'a newcomer is not locked out by cancelled plans');
  // Every file the owner has counts toward their own 20, cancelled ones included.
  for (let i = 6; i < PLAN_LIMITS.filesPerOwner; i += 1) {
    const made = await f.create('owner0', { room: 'OW0' });
    assert.equal(made.status, 201, `cycle ${i}`);
    await f.request(`/api/plans/${made.body.plan.id}`, { method: 'DELETE', as: 'owner0' });
  }
  assert.deepEqual((await f.create('owner0', { room: 'OW0' })).body, { error: 'too_many_recent' });
  // A reported cancelled plan is kept for the moderator; the rest go a day after cancelling.
  const reported = (await f.create('owner2', { room: 'OW2' })).body.plan;
  await f.request(`/api/plans/${reported.id}/report`, { method: 'POST', ip: '10.9.9.9', body: {} });
  await f.request(`/api/plans/${reported.id}`, { method: 'DELETE', as: 'owner2' });
  assert.equal(f.plans.sweep(f.clock.ms + 23 * HOUR), 0);
  assert.equal(f.plans.sweep(f.clock.ms + 25 * HOUR), PLAN_LIMITS.filesPerOwner);
  assert.notEqual(f.plans.get(reported.id), null);
  f.clock.ms += 25 * HOUR;
  assert.equal((await f.create('owner0', { room: 'OW0' })).status, 201);
});

test('caps: 10 upcoming per owner, 50 saved per account, the file cap; a blocked owner reads as removed and does not count', async (t) => {
  const f = await fixture(t, { maxFiles: 12 });
  for (let i = 0; i < PLAN_LIMITS.upcomingPerOwner; i += 1) assert.equal((await f.create('host', { startsAt: f.clock.ms + (i + 1) * HOUR })).status, 201);
  assert.deepEqual((await f.create('host')).body, { error: 'too_many_plans' });
  assert.equal((await f.create('host')).status, 409);
  assert.equal((await f.create('owner0', { room: 'OW0' })).status, 201);
  assert.equal((await f.create('owner1', { room: 'OW1' })).status, 201);
  assert.deepEqual((await f.create('owner2', { room: 'OW2' })).body, { error: 'planning_full' });
  // A blocked owner's plans read as removed and leave room under the cap.
  const hostPlans = (await f.request('/api/me/plans', { as: 'host' })).body.created;
  assert.equal(hostPlans.length, 10);
  f.blockedIds.add('host');
  assert.equal((await f.request(`/api/plans/${hostPlans[0].id}`)).status, 404);
  assert.equal(f.plans.liveTheme('PL1', hostPlans[0].startsAt, 'friends'), null);
  assert.equal((await f.create('owner2', { room: 'OW2' })).status, 201);
});

test('saved lists: save, unsave, 50 at most; /api/me/plans lists created and saved plans by start', async (t) => {
  const f = await fixture(t);
  const ids = [];
  for (let o = 0; o < 6; o += 1) {
    for (let i = 0; i < 9; i += 1) ids.push((await f.create(`owner${o}`, { room: `OW${o}`, startsAt: f.clock.ms + (o * 9 + i + 1) * HOUR })).body.plan.id);
  }
  assert.equal(ids.length, 54);
  let res = await f.request(`/api/plans/${ids[3]}/save`, { method: 'PUT', as: 'cousin' });
  assert.deepEqual(res.body, { saved: true });
  assert.equal((await f.request(`/api/plans/${ids[3]}`, { as: 'cousin' })).body.plan.saved, true);
  const me = (await f.request('/api/me/plans', { as: 'cousin' })).body;
  assert.deepEqual(me.saved.map((p) => p.id), [ids[3]]);
  assert.equal(Object.hasOwn(me.saved[0], 'tz'), false);
  assert.deepEqual(me.created, []);
  assert.deepEqual(me.invited, []);
  res = await f.request(`/api/plans/${ids[3]}/save`, { method: 'DELETE', as: 'cousin' });
  assert.deepEqual(res.body, { saved: false });
  assert.deepEqual((await f.request('/api/me/plans', { as: 'cousin' })).body.saved, []);
  assert.equal((await f.request(`/api/plans/${ids[3]}/save`, { method: 'PUT' })).status, 401);
  assert.equal((await f.request(`/api/plans/${'C'.repeat(22)}/save`, { method: 'PUT', as: 'cousin' })).status, 404);
  for (let i = 0; i < 50; i += 1) assert.equal((await f.request(`/api/plans/${ids[i]}/save`, { method: 'PUT', as: 'cousin' })).status, 200);
  res = await f.request(`/api/plans/${ids[50]}/save`, { method: 'PUT', as: 'cousin' });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, { error: 'too_many_saved' });
  const list = (await f.request('/api/me/plans', { as: 'cousin' })).body.saved;
  assert.equal(list.length, 50);
  assert.deepEqual(list.map((p) => p.startsAt), [...list.map((p) => p.startsAt)].sort((a, b) => a - b));
  assert.equal((await f.request('/api/me/plans')).status, 401);
});

test('the room hooks: holdsRoom until end + 24 h, roomClosed cancels only future scheduled plans, the live theme window', async (t) => {
  const f = await fixture(t);
  const soon = (await f.create('host', { startsAt: f.clock.ms + 2 * HOUR })).body.plan;
  const studio = (await f.create('host', { room: 'ST1', startsAt: f.clock.ms + 2 * HOUR })).body.plan;
  assert.equal(f.plans.holdsRoom('PL1'), true);
  assert.equal(f.plans.holdsRoom('PL1', soon.endsAt + DAY - 1), true);
  assert.equal(f.plans.holdsRoom('PL1', soon.endsAt + DAY + 1), false);
  assert.equal(f.plans.holdsRoom('ZZZ'), false);

  // Live theme: from 30 minutes before the start until the end, private rooms only.
  assert.equal(f.plans.liveTheme('PL1', soon.startsAt - 31 * MIN, 'friends'), null);
  assert.equal(f.plans.liveTheme('PL1', soon.startsAt - 30 * MIN, 'friends'), '🎉 Dragon drawing party: Dragons who bake cookies');
  assert.equal(f.plans.liveTheme('PL1', soon.endsAt - 1, 'friends'), '🎉 Dragon drawing party: Dragons who bake cookies');
  assert.equal(f.plans.liveTheme('PL1', soon.endsAt, 'friends'), null);
  assert.equal(f.plans.liveTheme('ST1', studio.startsAt, 'artist_public'), null);
  assert.equal(f.plans.liveTheme('PL1', soon.startsAt, 'kid_safe'), null);
  assert.deepEqual(f.plans.liveRooms(soon.startsAt).sort(), ['PL1', 'ST1']);
  assert.deepEqual(f.plans.liveRooms(soon.startsAt - HOUR), []);

  // A past plan and a cancelled one are left alone; the future one is cancelled.
  const past = (await f.create('host', { room: 'PL2', startsAt: f.clock.ms + 10 * MIN })).body.plan;
  const future = (await f.create('host', { room: 'PL2', startsAt: f.clock.ms + 5 * HOUR })).body.plan;
  const dropped = (await f.create('host', { room: 'PL2', startsAt: f.clock.ms + 6 * HOUR })).body.plan;
  await f.request(`/api/plans/${dropped.id}`, { method: 'DELETE', as: 'host' });
  f.clock.ms = past.endsAt + MIN;
  assert.equal(f.plans.roomClosed('PL2'), 1);
  assert.equal(f.plans.get(past.id).status, 'scheduled');
  assert.equal(f.plans.get(future.id).status, 'cancelled');
  assert.equal(f.plans.get(future.id).statusReason, 'room_closed');
  assert.equal(f.plans.get(future.id).sequence, 1);
  assert.equal(f.plans.get(dropped.id).statusReason, 'host');
  assert.equal(f.plans.liveTheme('PL2', future.startsAt, 'friends'), null);
});

test('a plan stays true to its room: a demoted co-host or a public room cancels it on read; a gone room reads room_closed', async (t) => {
  const f = await fixture(t);
  const byCohost = (await f.create('cohost')).body.plan;
  const other = (await f.create('host', { room: 'PL2' })).body.plan;
  assert.equal(f.plans.liveTheme('PL1', byCohost.startsAt, 'friends'), '🎉 Dragon drawing party: Dragons who bake cookies');
  f.rooms.get('PL1').coHosts = [];
  assert.equal(f.plans.liveTheme('PL1', byCohost.startsAt, 'friends'), null);
  const read = (await f.request(`/api/plans/${byCohost.id}`)).body.plan;
  assert.equal(read.status, 'cancelled');
  assert.equal(read.statusReason, 'host_left');
  assert.equal(read.sequence, 1);
  f.rooms.delete('PL2');
  const gone = (await f.request(`/api/plans/${other.id}`)).body.plan;
  assert.equal(gone.status, 'cancelled');
  assert.equal(gone.statusReason, 'room_closed');
});

test('sweep: a plan file goes 7 days after its end, and saved lists drop it', async (t) => {
  const f = await fixture(t);
  const plan = (await f.create()).body.plan;
  const keep = (await f.create('host', { startsAt: f.clock.ms + 30 * DAY })).body.plan;
  await f.request(`/api/plans/${plan.id}/save`, { method: 'PUT', as: 'cousin' });
  await f.request(`/api/plans/${keep.id}/save`, { method: 'PUT', as: 'cousin' });
  assert.equal(f.plans.sweep(plan.endsAt + 7 * DAY - 1), 0);
  f.clock.ms = plan.endsAt + 6 * DAY;
  assert.deepEqual((await f.request('/api/me/plans', { as: 'host' })).body.created.map((p) => p.id), [plan.id, keep.id]);
  assert.equal(f.plans.sweep(plan.endsAt + 7 * DAY + 1), 1);
  assert.equal(existsSync(join(f.dir, '.plans', `${plan.id}.json`)), false);
  assert.equal((await f.request(`/api/plans/${plan.id}`)).status, 404);
  const saved = JSON.parse(readFileSync(join(f.dir, '.plans', 'saved', 'cousin.json'), 'utf8'));
  assert.deepEqual(saved, { version: 1, ids: [keep.id] });
});

test('erasure: scrub deletes owned plans and the saved list, and the account from invitations and reporters; reports are redacted', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-plans-scrub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A plan from an earlier run that invited "friend" (invitations arrive with spec step 12).
  mkdirSync(join(dir, '.plans'), { recursive: true });
  const invitedId = 'InvitedPlanAAAAAAAAAAA';
  writeFileSync(join(dir, '.plans', `${invitedId}.json`), JSON.stringify({
    version: 1, id: invitedId, owner: 'owner3', room: 'OW3', title: 'Cousins jam', theme: 'Robots', themeRef: null,
    startsAt: START + DAY, durationMin: 60, tz: 'UTC', sequence: 0, status: 'scheduled', statusReason: null,
    invited: ['friend', 'other'], reporters: [], createdAt: START, updatedAt: START,
  }));
  const f = await fixture(t, { dataDir: dir });
  const mine = (await f.create('host')).body.plan;
  const mine2 = (await f.create('host', { room: 'ST1' })).body.plan;
  const theirs = (await f.create('owner1', { room: 'OW1', title: 'Robot races' })).body.plan;
  await f.request(`/api/plans/${theirs.id}/save`, { method: 'PUT', as: 'host' });
  await f.request(`/api/plans/${theirs.id}/report`, { method: 'POST', as: 'host', body: { reason: 'test' } });
  await f.request(`/api/plans/${mine.id}/report`, { method: 'POST', as: 'cousin', body: { reason: 'rude title' } });
  assert.equal(f.plans.get(theirs.id).reporters.length, 1);
  assert.ok(existsSync(join(dir, '.plans', 'saved', 'host.json')));

  assert.deepEqual(f.plans.ownedIds('host').sort(), [mine.id, mine2.id].sort());
  const gone = f.plans.scrub('host');
  assert.deepEqual(f.plans.ownedIds('host'), []);
  assert.deepEqual(gone.sort(), [mine.id, mine2.id].sort());
  assert.equal(existsSync(join(dir, '.plans', `${mine.id}.json`)), false);
  assert.equal(existsSync(join(dir, '.plans', `${mine2.id}.json`)), false);
  assert.equal(existsSync(join(dir, '.plans', 'saved', 'host.json')), false);
  assert.equal(f.plans.get(theirs.id).reporters.length, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '.plans', `${theirs.id}.json`), 'utf8')).reporters, []);
  f.plans.scrub('friend');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '.plans', `${invitedId}.json`), 'utf8')).invited, ['other']);

  // The @PLANS report quoting the deleted plan's title is redacted; others are untouched.
  const reports = [
    ...f.reports.map((r) => ({ ...r })),
    { room: '@PLANS', reason: `[plan:${theirs.id} room:OW1] "Keep me"` },
    { room: 'PL1', reason: `[plan:${mine.id} room:PL1] "not a plan report"` },
  ];
  assert.equal(redactPlanReports(reports, gone), 1);
  const redacted = reports.find((r) => r.reason.startsWith(`[plan:${mine.id}`) && r.room === '@PLANS');
  assert.equal(redacted.reason, `[plan:${mine.id} room:PL1] [deleted]`);
  assert.ok(!JSON.stringify(reports.filter((r) => r.room === '@PLANS')).includes('Dragon drawing party'));
  assert.ok(reports.some((r) => r.reason.includes('Keep me')));
  assert.ok(reports.some((r) => r.reason.includes('not a plan report')));
  assert.equal(f.plans.redactPlanReports(reports, []), 0);
});

test('erasure with planning unused writes nothing: no .plans folder, no reporter key', async (t) => {
  const f = await fixture(t, { enabled: false });
  assert.equal(existsSync(join(f.dir, '.plans')), false);
  assert.deepEqual(f.plans.scrub('host'), []);
  assert.equal(existsSync(join(f.dir, '.plans')), false);
});

test('loading: a corrupt plan file and a badly named one are skipped; plans survive a restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-plans-load-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = await fixture(t, { dataDir: dir });
  const plan = (await first.create()).body.plan;
  first.plans.stop();
  writeFileSync(join(dir, '.plans', 'CorruptPlanAAAAAAAAAAA.json'), '{"version":1,');
  writeFileSync(join(dir, '.plans', 'short.json'), JSON.stringify({ ...first.plans.get(plan.id), id: 'short' }));
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  let second;
  try { second = await fixture(t, { dataDir: dir }); } finally { console.warn = original; }
  assert.deepEqual(warnings, ['[plans] Skipped an unreadable plan file']);
  assert.equal(second.plans.count(), 1);
  assert.equal((await second.request(`/api/plans/${plan.id}`)).body.plan.title, 'Dragon drawing party');
  assert.equal((await second.request('/api/plans/short')).status, 404);
});

test('switched off: planning_disabled, or accounts_unconfigured except the public read; no live theme', async (t) => {
  const off = await fixture(t, { enabled: false, accountsConfigured: true });
  for (const [path, method] of [['/api/plans', 'POST'], ['/api/plans/AAAAAAAAAAAAAAAAAAAAAA', 'GET'], ['/api/plans/rooms', 'GET'], ['/api/me/plans', 'GET'],
    ['/api/plans/AAAAAAAAAAAAAAAAAAAAAA/event.ics', 'GET'], ['/api/plans/AAAAAAAAAAAAAAAAAAAAAA/save', 'PUT'], ['/api/plans/AAAAAAAAAAAAAAAAAAAAAA/report', 'POST']]) {
    const res = await off.request(path, { method, as: 'host', body: method === 'GET' ? undefined : {} });
    assert.equal(res.status, 503, path);
    assert.deepEqual(res.body, { error: 'planning_disabled' }, path);
  }
  assert.equal(off.plans.liveTheme('PL1', START, 'friends'), null);
  assert.deepEqual(off.plans.liveRooms(START), []);
  const none = await fixture(t, { enabled: false, accountsConfigured: false });
  assert.deepEqual((await none.request('/api/plans/AAAAAAAAAAAAAAAAAAAAAA')).body, { error: 'planning_disabled' });
  for (const [path, method] of [['/api/plans', 'POST'], ['/api/plans/rooms', 'GET'], ['/api/me/plans', 'GET'], ['/api/plans/AAAAAAAAAAAAAAAAAAAAAA/event.ics', 'GET'],
    ['/api/plans/AAAAAAAAAAAAAAAAAAAAAA', 'PATCH'], ['/api/plans/AAAAAAAAAAAAAAAAAAAAAA', 'DELETE']]) {
    const res = await none.request(path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : {} });
    assert.equal(res.status, 503, path);
    assert.deepEqual(res.body, { error: 'accounts_unconfigured' }, path);
  }
});

test('friend invites: accepted friends only, messages-off friends skipped, 20 at most; shown while still friends; off without friend messages', async (t) => {
  const f = await fixture(t, { invitesEnabled: true });
  const plan = (await f.create()).body.plan;
  assert.deepEqual(plan.invitedFriends, []);
  const cousin = f.befriend('host', 'cousin');
  const quiet = f.befriend('host', 'quiet', { messagesOff: true });
  let res = await f.request(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'host', body: { codes: [cousin.toLowerCase(), quiet] } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.skipped, [quiet]);
  assert.deepEqual(res.body.plan.invitedFriends, [{ code: cousin, name: 'cousin' }]);
  assert.equal(res.body.plan.sequence, 0, 'inviting changes no words');
  assert.deepEqual(JSON.parse(readFileSync(join(f.dir, '.plans', `${plan.id}.json`), 'utf8')).invited, ['cousin']);
  // The invitee sees it under "invited" and as invited on the page; nobody else does.
  let me = (await f.request('/api/me/plans', { as: 'cousin' })).body;
  assert.deepEqual(me.invited.map((p) => p.id), [plan.id]);
  for (const key of ['tz', 'owner', 'invitedFriends']) assert.equal(Object.hasOwn(me.invited[0], key), false, key);
  assert.equal((await f.request(`/api/plans/${plan.id}`, { as: 'cousin' })).body.plan.invited, true);
  assert.equal((await f.request(`/api/plans/${plan.id}`, { as: 'stranger' })).body.plan.invited, false);
  assert.deepEqual((await f.request('/api/me/plans', { as: 'quiet' })).body.invited, []);
  // Not friends: the whole request is refused and the codes are named.
  res = await f.request(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'host', body: { codes: [cousin, 'ABCDEFGHJKLM'] } });
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { error: 'not_friends', codes: ['ABCDEFGHJKLM'] });
  // Only the owner may invite; others get 404, guests 401; bad bodies 400.
  assert.equal((await f.request(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'cousin', body: { codes: [cousin] } })).status, 404);
  assert.equal((await f.request(`/api/plans/${plan.id}/invite`, { method: 'POST', body: { codes: [cousin] } })).status, 401);
  for (const bad of [{}, { codes: [] }, { codes: 'X' }, { codes: [1] }, { codes: [cousin], extra: 1 }, { codes: Array.from({ length: 21 }, (_, i) => `C${i}`) }]) {
    assert.deepEqual((await f.request(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'host', body: bad })).body, { error: 'invalid_request' }, JSON.stringify(bad));
  }
  // The invitee turns messages off, or the two stop being friends: it leaves their list.
  f.befriend('host', 'cousin', { messagesOff: true });
  assert.deepEqual((await f.request('/api/me/plans', { as: 'cousin' })).body.invited, []);
  assert.deepEqual((await f.request(`/api/plans/${plan.id}`, { as: 'host' })).body.plan.invitedFriends, []);
  f.befriend('host', 'cousin');
  assert.equal((await f.request('/api/me/plans', { as: 'cousin' })).body.invited.length, 1);
  f.unfriend('host', 'cousin');
  me = (await f.request('/api/me/plans', { as: 'cousin' })).body;
  assert.deepEqual(me.invited, []);
  assert.equal((await f.request(`/api/plans/${plan.id}`, { as: 'cousin' })).body.plan.invited, false);
  // 20 invited at most (people who are no longer friends are dropped as the list changes).
  const codes = [];
  for (let i = 0; i < 20; i += 1) codes.push(f.befriend('host', `pal${String(i).padStart(2, '0')}`));
  res = await f.request(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'host', body: { codes } });
  assert.equal(res.status, 200);
  assert.equal(res.body.plan.invitedFriends.length, 20);
  assert.equal(JSON.parse(readFileSync(join(f.dir, '.plans', `${plan.id}.json`), 'utf8')).invited.includes('cousin'), false);
  const extra = f.befriend('host', 'pal20');
  res = await f.request(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'host', body: { codes: [extra] } });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, { error: 'too_many_invited' });
  // A cancelled plan takes no more invitations.
  await f.request(`/api/plans/${plan.id}`, { method: 'DELETE', as: 'host' });
  assert.deepEqual((await f.request(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'host', body: { codes: [codes[0]] } })).body, { error: 'not_editable' });
});

test('friend invites switched off: 503 invites_off, nobody is shown as invited, invitedFriends is empty', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-plans-invites-off-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.plans'), { recursive: true });
  const id = 'InvitedPlanBBBBBBBBBBB';
  writeFileSync(join(dir, '.plans', `${id}.json`), JSON.stringify({
    version: 1, id, owner: 'host', room: 'PL1', title: 'Cousins jam', theme: 'Robots', themeRef: null,
    startsAt: START + DAY, durationMin: 60, tz: 'UTC', sequence: 0, status: 'scheduled', statusReason: null,
    invited: ['cousin'], reporters: [], createdAt: START, updatedAt: START,
  }));
  const f = await fixture(t, { dataDir: dir, invitesEnabled: false });
  const cousin = f.befriend('host', 'cousin');
  const res = await f.request(`/api/plans/${id}/invite`, { method: 'POST', as: 'host', body: { codes: [cousin] } });
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, { error: 'invites_off' });
  assert.deepEqual((await f.request('/api/me/plans', { as: 'cousin' })).body.invited, []);
  assert.equal((await f.request(`/api/plans/${id}`, { as: 'cousin' })).body.plan.invited, false);
  assert.deepEqual((await f.request(`/api/plans/${id}`, { as: 'host' })).body.plan.invitedFriends, []);
});
