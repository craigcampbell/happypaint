/* eslint-env node */
// Planned events in a real server.js (spec 10.2, second file). Every server runs on an
// OS-assigned port with a scratch data folder and no paid services
// (test/harness/botsServer.mjs); accounts come from the mock account service
// (test/harness/mockPocketbase.mjs, "tok_<id>" tokens); "now" for the calendar and the
// plans is read from EVENTS_CLOCK_FILE in the data folder.
//   node --test test/planned-events.integration.mjs
//
// Items (the spec's numbering): 1 to 16; 17 and 18 come from the fix rounds. Item 8 (friend invites) also sets
// FRIEND_MESSAGES_ENABLED=true. Item 11's spectator half cannot run: a private room cannot
// be watched (the spectator handshake refuses every audience but public and studio rooms).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, scratchDataDir, adminFetch, joinRoom, sleep } from './harness/botsServer.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';
import { parseIcs } from './harness/icsReader.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const AT = '2027-02-01T12:00:00Z';
const NOW = Date.parse(AT);

async function planServer(t, { at = AT, env = {}, dataDir: given = null, accounts = true, cleanup = true } = {}) {
  const pb = accounts ? await startMockPocketbase() : null;
  if (pb) t.after(() => pb.close());
  const dataDir = given || scratchDataDir();
  const clockFile = join(dataDir, 'events-clock.txt');
  writeFileSync(clockFile, at);
  const server = await startServer({
    EVENTS_CLOCK_FILE: clockFile,
    EVENT_PLANNING_ENABLED: 'true',
    ...(pb ? { PB_URL: pb.url } : {}),
    ...env,
  }, { dataDir });
  const clients = [];
  t.after(async () => {
    for (const c of clients) c.close();
    await server.stop({ keep: !cleanup });
  });
  // `ip` is sent as cf-connecting-ip, which the server believes from a loopback peer.
  const api = async (path, { method = 'GET', as = null, body, ip = null } = {}) => {
    const headers = {};
    if (as) headers.authorization = `Bearer tok_${as}`;
    if (ip) headers['cf-connecting-ip'] = ip;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${server.base}${path}`, { method, headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() };
  };
  const enter = (code, as = null, opts = {}) => joinRoom(server, clients, code, { token: as ? `tok_${as}` : null, name: as || 'guest', ...opts });
  const setClock = (iso) => writeFileSync(clockFile, typeof iso === 'number' ? new Date(iso).toISOString() : iso);
  const draft = (room, extra = {}) => ({
    room, title: 'Dragon drawing party', theme: 'Dragons who bake cookies', startsAt: NOW + 2 * DAY, durationMin: 60, tz: 'America/Los_Angeles', ...extra,
  });
  const plan = (room, as = 'host', extra = {}) => api('/api/plans', { method: 'POST', as, body: draft(room, extra) });
  return { ...server, clients, api, enter, setClock, draft, plan, clockFile, pb };
}

// A private room the account owns: its first signed-in visitor claims it.
async function ownRoom(s, code, as = 'host') {
  const client = await s.enter(code, as);
  assert.equal(client.connected.isOwner, true, `${as} owns ${code}`);
  return client;
}

function planFile(dataDir, id) {
  return join(dataDir, '.plans', `${id}.json`);
}

test('1. a host plans for their private room; others are refused; the room list holds only rooms they host', async (t) => {
  const s = await planServer(t);
  await ownRoom(s, 'PL1');
  const made = await s.plan('PL1');
  assert.equal(made.status, 201);
  assert.match(made.body.plan.id, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(made.headers.get('cache-control'), 'private, no-store');
  assert.equal(existsSync(planFile(s.dataDir, made.body.plan.id)), true);
  // Someone else's private room answers like a code that does not exist (fix round 1, D1).
  assert.deepEqual((await s.plan('PL1', 'other')).body, { error: 'bad_room' });
  assert.equal((await s.plan('PL1', 'other')).status, 400);
  assert.deepEqual((await s.plan('ZZ9QX7', 'other')).body, { error: 'bad_room' });
  assert.equal((await s.api('/api/plans', { method: 'POST', body: s.draft('PL1') })).status, 401);
  const pub = await s.api('/api/rooms', { method: 'POST', as: 'host', body: { audience: 'kid_safe', title: 'Open doodles' } });
  assert.equal(pub.status, 200);
  await s.enter('MAIN', 'host');
  const rooms = await s.api('/api/plans/rooms', { as: 'host' });
  assert.equal(rooms.status, 200);
  assert.deepEqual(rooms.body.rooms.map((r) => [r.code, r.kind]), [['PL1', 'private']]);
  assert.equal((await s.api('/api/plans/rooms')).status, 401);
});

test('2. an artist studio can be planned for; a public room, MAIN and a flag room cannot', async (t) => {
  const s = await planServer(t);
  const studio = await s.api('/api/rooms', { method: 'POST', as: 'host', body: { audience: 'artist_public', title: 'Class studio' } });
  assert.equal(studio.status, 200);
  const made = await s.plan(studio.body.code);
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.plan.room, { code: studio.body.code, title: 'Class studio', kind: 'studio' });
  const pub = await s.api('/api/rooms', { method: 'POST', as: 'host', body: { audience: 'kid_safe', title: 'Open doodles' } });
  for (const room of [pub.body.code, 'MAIN', 'FLAGUS', 'EVENTS', 'NOSUCHROOM']) {
    const res = await s.plan(room);
    assert.equal(res.status, 400, room);
    assert.deepEqual(res.body, { error: 'bad_room' }, room);
  }
});

test('3. times, lengths and time zones outside the rules are refused', async (t) => {
  const s = await planServer(t);
  await ownRoom(s, 'PL1');
  assert.deepEqual((await s.plan('PL1', 'host', { startsAt: NOW + 4 * MIN })).body, { error: 'bad_time' });
  assert.deepEqual((await s.plan('PL1', 'host', { startsAt: NOW + 91 * DAY })).body, { error: 'bad_time' });
  assert.deepEqual((await s.plan('PL1', 'host', { durationMin: 50 })).body, { error: 'bad_duration' });
  assert.deepEqual((await s.plan('PL1', 'host', { tz: 'Mars/Base' })).body, { error: 'bad_tz' });
  assert.equal((await s.plan('PL1', 'host', { startsAt: NOW + 90 * DAY, durationMin: 240, tz: 'Pacific/Chatham' })).status, 201);
});

test('4. text: refused titles answer 422 with the field; a lure is refused; a severe word files an automatic report', async (t) => {
  const s = await planServer(t);
  await ownRoom(s, 'PL1');
  let res = await s.plan('PL1', 'host', { title: 'add me on snap after' });
  assert.equal(res.status, 422);
  assert.equal(res.body.error, 'text_refused');
  assert.equal(res.body.field, 'title');
  res = await s.plan('PL1', 'host', { title: 'win 1000 robux party' });
  assert.deepEqual(res.body, { error: 'text_refused', field: 'title', reason: 'lure' });
  res = await s.plan('PL1', 'host', { theme: 'kids only, parents not allowed' });
  assert.deepEqual(res.body, { error: 'text_refused', field: 'theme', reason: 'lure' });
  res = await s.plan('PL1', 'host', { title: 'porn jam' });
  assert.deepEqual(res.body, { error: 'text_refused', field: 'title', reason: 'language' });
  const reports = (await (await adminFetch(s, '/api/admin/reports')).json()).reports;
  const auto = reports.filter((r) => r.room === '@PLANS' && r.source === 'auto');
  assert.equal(auto.length, 1);
  assert.deepEqual(auto[0].chatContext, []);
});

test('5. the public view carries no owner and no time zone; the host sees theirs', async (t) => {
  const s = await planServer(t);
  await ownRoom(s, 'PL1');
  const { id } = (await s.plan('PL1')).body.plan;
  const guest = await s.api(`/api/plans/${id}`);
  assert.equal(guest.status, 200);
  assert.equal(guest.headers.get('vary'), 'Authorization');
  assert.equal(guest.body.plan.mine, false);
  assert.equal(Object.hasOwn(guest.body.plan, 'tz'), false);
  assert.equal(Object.hasOwn(guest.body.plan, 'owner'), false);
  assert.equal(JSON.stringify(guest.body).includes('host'), false);
  assert.equal(JSON.stringify(guest.body).includes('Los_Angeles'), false);
  assert.deepEqual(guest.body.plan.room, { code: 'PL1', title: null, kind: 'private' });
  const owner = await s.api(`/api/plans/${id}`, { as: 'host' });
  assert.equal(owner.body.plan.mine, true);
  assert.equal(owner.body.plan.tz, 'America/Los_Angeles');
  assert.equal((await s.api('/api/plans/not-a-plan')).status, 404);
  assert.equal((await s.api(`/api/plans/${'Q'.repeat(22)}`)).status, 404);
});

test('6. event.ics: UTC times and SEQUENCE:0; SEQUENCE:1 after a change; STATUS:CANCELLED after cancelling', async (t) => {
  const s = await planServer(t);
  await ownRoom(s, 'PL1');
  const plan = (await s.plan('PL1')).body.plan;
  let res = await s.api(`/api/plans/${plan.id}/event.ics`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="drawesome-event.ics"');
  let ics = parseIcs(res.body);
  assert.equal(ics.events[0].DTSTART, new Date(plan.startsAt).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''));
  assert.equal(ics.events[0].SEQUENCE, '0');
  assert.equal(res.body.includes('PL1'), false, 'no room code in the file');
  res = await s.api(`/api/plans/${plan.id}`, { method: 'PATCH', as: 'host', body: { title: 'Dragon party' } });
  assert.equal(res.body.plan.sequence, 1);
  ics = parseIcs((await s.api(`/api/plans/${plan.id}/event.ics`)).body);
  assert.equal(ics.events[0].SEQUENCE, '1');
  assert.equal(ics.events[0].SUMMARY, 'Dragon party');
  res = await s.api(`/api/plans/${plan.id}`, { method: 'DELETE', as: 'host' });
  assert.equal(res.body.plan.status, 'cancelled');
  ics = parseIcs((await s.api(`/api/plans/${plan.id}/event.ics`)).body);
  assert.equal(ics.events[0].STATUS, 'CANCELLED');
});

test('7. save and unsave as a third account; it shows under saved; the 51st save is refused', async (t) => {
  const dataDir = scratchDataDir();
  // Fifty plans from an earlier run, already in this account's saved list.
  mkdirSync(join(dataDir, '.plans', 'saved'), { recursive: true });
  const seeded = [];
  for (let i = 0; i < 51; i += 1) {
    const id = `SeededPlan${String(i).padStart(12, '0')}`;
    seeded.push(id);
    writeFileSync(planFile(dataDir, id), JSON.stringify({
      version: 1, id, owner: 'someone', room: 'SEEDROOM', title: `Seeded ${i}`, theme: 'Robots', themeRef: null,
      startsAt: NOW + DAY + i * HOUR, durationMin: 60, tz: 'UTC', sequence: 0, status: 'scheduled', statusReason: null,
      invited: [], reporters: [], createdAt: NOW, updatedAt: NOW,
    }));
  }
  const s = await planServer(t, { dataDir });
  await ownRoom(s, 'PL1');
  const { id } = (await s.plan('PL1')).body.plan;
  assert.deepEqual((await s.api(`/api/plans/${id}/save`, { method: 'PUT', as: 'cousin' })).body, { saved: true });
  let me = (await s.api('/api/me/plans', { as: 'cousin' })).body;
  assert.deepEqual(me.saved.map((p) => p.id), [id]);
  assert.equal((await s.api(`/api/plans/${id}`, { as: 'cousin' })).body.plan.saved, true);
  assert.deepEqual((await s.api(`/api/plans/${id}/save`, { method: 'DELETE', as: 'cousin' })).body, { saved: false });
  me = (await s.api('/api/me/plans', { as: 'cousin' })).body;
  assert.deepEqual(me.saved, []);
  assert.deepEqual((await s.api('/api/me/plans', { as: 'host' })).body.created.map((p) => p.id), [id]);
  writeFileSync(join(dataDir, '.plans', 'saved', 'cousin.json'), JSON.stringify({ version: 1, ids: seeded.slice(0, 50) }));
  const res = await s.api(`/api/plans/${seeded[50]}/save`, { method: 'PUT', as: 'cousin' });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, { error: 'too_many_saved' });
});

test('8. friend invites: accepted friends only; gone when messages go off or the friendship ends; dormant without friend messages', async (t) => {
  const dataDir = scratchDataDir();
  // This first server leaves the data folder for the restart below; the second removes it.
  const s = await planServer(t, { dataDir, env: { FRIEND_MESSAGES_ENABLED: 'true' }, cleanup: false });
  await ownRoom(s, 'PL1');
  const plan = (await s.plan('PL1')).body.plan;
  const profile = async (as, name) => (await s.api('/api/friends/profile', { method: 'POST', as, body: { name } })).body.self;
  const befriend = async (from, to) => {
    assert.equal((await s.api('/api/friends/request', { method: 'POST', as: from.as, body: { code: to.code } })).status, 200);
    const accepted = await s.api('/api/friends/accept', { method: 'POST', as: to.as, body: { code: from.code } });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.features.messages, true);
  };
  const host = { as: 'host', ...(await profile('host', 'Hosty')) };
  const friend = { as: 'friend', ...(await profile('friend', 'Frida')) };
  const pal = { as: 'pal', ...(await profile('pal', 'Pally')) };
  const stranger = { as: 'stranger', ...(await profile('stranger', 'Stan')) };
  await befriend(host, friend);
  await befriend(pal, host);
  const invite = (codes) => s.api(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'host', body: { codes } });
  const invitedTo = async (as) => (await s.api('/api/me/plans', { as })).body.invited.map((p) => p.id);

  let res = await invite([friend.code, pal.code]);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.skipped, []);
  assert.deepEqual(res.body.plan.invitedFriends.map((f) => f.name).sort(), ['Frida', 'Pally']);
  const me = (await s.api('/api/me/plans', { as: 'friend' })).body;
  assert.deepEqual(me.invited.map((p) => p.id), [plan.id]);
  assert.equal(me.invited[0].invited, true);
  for (const key of ['tz', 'owner', 'invitedFriends']) assert.equal(Object.hasOwn(me.invited[0], key), false, key);
  assert.equal(JSON.stringify(me).includes('Los_Angeles'), false);
  assert.deepEqual(await invitedTo('stranger'), []);

  // A code that is not an accepted friend: refused, and named.
  res = await invite([stranger.code]);
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { error: 'not_friends', codes: [stranger.code] });

  // The friend turns messages off: gone from their list, and a new invite skips them.
  assert.equal((await s.api('/api/friends/prefs', { method: 'POST', as: 'friend', body: { messagesOff: true } })).status, 200);
  assert.deepEqual(await invitedTo('friend'), []);
  res = await invite([friend.code]);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.skipped, [friend.code]);
  assert.deepEqual(res.body.plan.invitedFriends.map((f) => f.name), ['Pally']);
  await s.api('/api/friends/prefs', { method: 'POST', as: 'friend', body: { messagesOff: false } });
  assert.deepEqual(await invitedTo('friend'), [plan.id]);

  // Unfriending: gone.
  assert.equal((await s.api(`/api/friends/contact/${host.code}`, { method: 'DELETE', as: 'friend' })).status, 200);
  assert.deepEqual(await invitedTo('friend'), []);
  assert.equal((await s.api(`/api/plans/${plan.id}`, { as: 'friend' })).body.plan.invited, false);
  assert.deepEqual(await invitedTo('pal'), [plan.id]);

  // Restarted without FRIEND_MESSAGES_ENABLED: the route is off and nobody is shown as invited.
  await s.stop({ keep: true });
  const s2 = await planServer(t, { dataDir });
  res = await s2.api(`/api/plans/${plan.id}/invite`, { method: 'POST', as: 'host', body: { codes: [pal.code] } });
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, { error: 'invites_off' });
  assert.deepEqual((await s2.api('/api/me/plans', { as: 'pal' })).body.invited, []);
  assert.equal((await s2.api(`/api/plans/${plan.id}`, { as: 'pal' })).body.plan.invited, false);
  assert.deepEqual((await s2.api(`/api/plans/${plan.id}`, { as: 'host' })).body.plan.invitedFriends, []);
});

test('9. reports: one leaves it; the owner never counts; a second reporter holds it; @PLANS reports carry no room chat', async (t) => {
  const s = await planServer(t);
  const host = await ownRoom(s, 'PL1');
  host.sendChat('a private line in the host room');
  await sleep(150);
  const { id } = (await s.plan('PL1')).body.plan;
  await s.api(`/api/plans/${id}/report`, { method: 'POST', ip: '192.0.2.201', body: { reason: 'looks wrong' } });
  assert.equal((await s.api(`/api/plans/${id}`)).body.plan.status, 'scheduled');
  await s.api(`/api/plans/${id}/report`, { method: 'POST', as: 'host', body: {} });
  assert.equal((await s.api(`/api/plans/${id}`)).body.plan.status, 'scheduled');
  // The same person again, signed in from the same address, counts once (fix round 1, D6).
  await s.api(`/api/plans/${id}/report`, { method: 'POST', as: 'rep1', ip: '192.0.2.201', body: {} });
  assert.equal((await s.api(`/api/plans/${id}`)).body.plan.status, 'scheduled');
  await s.api(`/api/plans/${id}/report`, { method: 'POST', as: 'cousin', ip: '198.51.100.7', body: { reason: 'rude' } });
  const held = (await s.api(`/api/plans/${id}`)).body.plan;
  assert.equal(held.status, 'held');
  assert.equal(held.title, null);
  assert.equal(held.theme, null);
  assert.equal(held.room, null);
  const reports = (await (await adminFetch(s, '/api/admin/reports')).json()).reports.filter((r) => r.room === '@PLANS');
  assert.equal(reports.length, 2);
  for (const report of reports) {
    assert.deepEqual(report.chatContext, []);
    assert.match(report.reason, new RegExp(`^\\[plan:${id} room:PL1\\]`));
    assert.equal(JSON.stringify(report).includes('a private line'), false);
  }
  const listed = (await (await adminFetch(s, '/api/admin/plans?filter=reported')).json()).plans;
  assert.equal(listed[0].id, id);
  assert.equal(listed[0].reports, 2);
  let res = await (await adminFetch(s, `/api/admin/plans/${id}/restore`, { method: 'POST' })).json();
  assert.equal(res.plan.status, 'scheduled');
  assert.equal((await s.api(`/api/plans/${id}`)).body.plan.title, 'Dragon drawing party');
  res = await (await adminFetch(s, `/api/admin/plans/${id}/remove`, { method: 'POST' })).json();
  assert.equal(res.plan.status, 'removed');
  assert.equal((await s.api(`/api/plans/${id}`)).status, 404);
  assert.equal((await s.api(`/api/admin/plans`)).status, 401);
});

test('10. the handshake says canPlan for the host only, and never in a public room; role_changed follows promote/demote', async (t) => {
  const s = await planServer(t);
  const host = await ownRoom(s, 'PL1');
  assert.equal(host.connected.canPlan, true);
  const member = await s.enter('PL1', 'cousin');
  assert.equal(member.connected.canPlan, false);
  // Promote and demote in the same session: role_changed carries canPlan (fix round 2, D17).
  host.send({ type: 'promote', targetId: member.connected.userId });
  const promoted = await member.waitFor((m) => m.type === 'role_changed' && m.isHost === true, { timeoutMs: 3000, label: 'role_changed after promote' });
  assert.equal(promoted.canPlan, true);
  host.send({ type: 'demote', targetId: member.connected.userId });
  const demoted = await member.waitFor((m) => m.type === 'role_changed' && m.isHost === false, { timeoutMs: 3000, label: 'role_changed after demote' });
  assert.equal(demoted.canPlan, false);
  assert.equal((await s.plan('PL1', 'cousin')).body.error, 'bad_room');
  const main = await s.enter('MAIN', 'host');
  assert.equal(main.connected.canPlan, false);
  const guest = await s.enter('MAIN');
  assert.equal(guest.connected.canPlan, false);
});

test('11. the live theme: in the private room from 30 minutes before, gone after; never in a studio; a demoted co-host\'s plan ends', async (t) => {
  const s = await planServer(t, { env: { EVENTS_TICK_MS: '200' } });
  const host = await ownRoom(s, 'PL1');
  const before = host.connected.prompt;
  const plan = (await s.plan('PL1')).body.plan;
  const studio = (await s.api('/api/rooms', { method: 'POST', as: 'host', body: { audience: 'artist_public', title: 'Class studio' } })).body.code;
  assert.equal((await s.plan(studio)).status, 201);
  host.close();

  s.setClock(plan.startsAt - 10 * MIN);
  const member = await s.enter('PL1', 'host');
  assert.equal(member.connected.prompt, '🎉 Dragon drawing party: Dragons who bake cookies');
  const inStudio = await s.enter(studio, 'host');
  assert.equal(inStudio.connected.prompt === null || !String(inStudio.connected.prompt).includes('Dragon drawing party'), true);
  // The plan's words never reach anyone watching the studio either.
  const watcher = await s.enter(studio, null, { spectate: true });
  await sleep(300);
  assert.equal(JSON.stringify(watcher.messages).includes('Dragon drawing party'), false);

  s.setClock(plan.endsAt + MIN);
  const pushed = await member.waitFor((m) => m.type === 'seasonal_prompt', { timeoutMs: 5000, label: 'the prompt after the plan' });
  assert.equal(pushed.prompt, before);
  assert.equal(pushed.calendarEvent, null);

  // A co-host plans, then is demoted: the plan is cancelled and its words never show.
  s.setClock(AT);
  const cohost = await s.enter('PL1', 'cohost');
  member.send({ type: 'promote', targetId: cohost.connected.userId });
  await cohost.waitFor((m) => m.type === 'role_changed' || m.type === 'roleChanged' || (m.type === 'userList'), { timeoutMs: 3000 }).catch(() => null);
  await sleep(200);
  const byCohost = await s.plan('PL1', 'cohost', { startsAt: NOW + 3 * DAY, title: 'Robot races', theme: 'Robots on bikes' });
  assert.equal(byCohost.status, 201);
  member.send({ type: 'demote', targetId: cohost.connected.userId });
  await sleep(300);
  const read = (await s.api(`/api/plans/${byCohost.body.plan.id}`)).body.plan;
  assert.equal(read.status, 'cancelled');
  assert.equal(read.statusReason, 'host_left');
  s.setClock(byCohost.body.plan.startsAt);
  const later = await s.enter('PL1', 'host');
  assert.equal(String(later.connected.prompt || '').includes('Robot races'), false);
});

test('12. a room with an upcoming plan outlives the idle sweep until the plan ends + 24 h', async (t) => {
  const s = await planServer(t, {
    env: {
      AUTO_CLOSE: 'on', AUTO_CLOSE_SWEEP_MS: '150', AUTO_CLOSE_OWNED_BASE_MS: '300', AUTO_CLOSE_OWNED_MAX_MS: '300', AUTO_CLOSE_MAX_MS: '300',
      AUTO_CLOSE_BASE_MS: '300', AUTO_CLOSE_PER_OP_MS: '0', AUTO_CLOSE_PER_USER_SEC_MS: '0',
    },
  });
  const a = await ownRoom(s, 'PL1');
  const b = await ownRoom(s, 'PL3');
  const plan = (await s.plan('PL1')).body.plan;
  const roomFile = (code) => join(s.dataDir, '.rooms', `${code}.json`);
  // Room saves are debounced (2.5 s): wait until both rooms are on disk.
  for (let i = 0; i < 60 && !(existsSync(roomFile('PL1')) && existsSync(roomFile('PL3'))); i += 1) await sleep(100);
  assert.equal(existsSync(roomFile('PL3')), true, 'PL3 was saved');
  a.close();
  b.close();
  await sleep(1500);
  assert.equal(existsSync(roomFile('PL3')), false, 'the room without a plan was closed');
  assert.equal(existsSync(roomFile('PL1')), true, 'the room with a plan was kept');
  assert.equal((await s.api(`/api/plans/${plan.id}`)).body.plan.status, 'scheduled');
  s.setClock(plan.endsAt + DAY - MIN);
  await sleep(600);
  assert.equal(existsSync(roomFile('PL1')), true, 'still held on the day after');
  s.setClock(plan.endsAt + DAY + MIN);
  await sleep(1000);
  assert.equal(existsSync(roomFile('PL1')), false, 'closed once the plan ended + 24 h');
});

test('13. deleting the room (admin) cancels its plans with room_closed', async (t) => {
  const s = await planServer(t);
  const host = await ownRoom(s, 'PL1');
  const { id } = (await s.plan('PL1')).body.plan;
  host.close();
  const res = await adminFetch(s, '/api/admin/rooms/PL1/delete', { method: 'POST' });
  assert.equal(res.status, 200);
  const plan = (await s.api(`/api/plans/${id}`)).body.plan;
  assert.equal(plan.status, 'cancelled');
  assert.equal(plan.statusReason, 'room_closed');
});

test('14. account erasure: the planner\'s plans and saved list go, the report is redacted, and the account leaves other plans', async (t) => {
  const dataDir = scratchDataDir();
  mkdirSync(join(dataDir, '.plans'), { recursive: true });
  const invitedId = 'InvitedPlanAAAAAAAAAAA';
  writeFileSync(planFile(dataDir, invitedId), JSON.stringify({
    version: 1, id: invitedId, owner: 'someone', room: 'SEEDROOM', title: 'Cousins jam', theme: 'Robots', themeRef: null,
    startsAt: NOW + DAY, durationMin: 60, tz: 'UTC', sequence: 0, status: 'scheduled', statusReason: null,
    invited: ['friend', 'other'], reporters: [], createdAt: NOW, updatedAt: NOW,
  }));
  const s = await planServer(t, { dataDir });
  await ownRoom(s, 'PL1');
  await ownRoom(s, 'PL9', 'cousin');
  const mine = (await s.plan('PL1')).body.plan;
  const theirs = (await s.plan('PL9', 'cousin', { title: 'Robot races' })).body.plan;
  await s.api(`/api/plans/${mine.id}/save`, { method: 'PUT', as: 'cousin' });
  await s.api(`/api/plans/${theirs.id}/save`, { method: 'PUT', as: 'host' });
  await s.api(`/api/plans/${mine.id}/report`, { method: 'POST', as: 'cousin', body: { reason: 'checking' } });
  await s.api(`/api/plans/${theirs.id}/report`, { method: 'POST', as: 'host', body: { reason: 'checking' } });
  assert.equal(JSON.parse(readFileSync(planFile(dataDir, theirs.id), 'utf8')).reporters.length, 1);

  const scrub = await s.api('/api/account/scrub-chat', { method: 'POST', as: 'host', body: {} });
  assert.equal(scrub.status, 200);
  assert.equal(existsSync(planFile(dataDir, mine.id)), false);
  assert.equal(existsSync(join(dataDir, '.plans', 'saved', 'host.json')), false);
  assert.equal((await s.api(`/api/plans/${mine.id}`)).status, 404);
  assert.deepEqual((await s.api('/api/me/plans', { as: 'cousin' })).body.saved, []);
  assert.deepEqual(JSON.parse(readFileSync(planFile(dataDir, theirs.id), 'utf8')).reporters, []);
  const reports = (await (await adminFetch(s, '/api/admin/reports')).json()).reports.filter((r) => r.room === '@PLANS');
  const aboutMine = reports.find((r) => r.reason.startsWith(`[plan:${mine.id}`));
  assert.equal(aboutMine.reason, `[plan:${mine.id} room:PL1] [deleted]`);
  assert.ok(reports.some((r) => r.reason.includes('Robot races')), 'reports about other plans stay');
  assert.equal(JSON.stringify(reports).includes('Dragon drawing party'), false);
  const stored = JSON.parse(readFileSync(join(dataDir, '.reports.json'), 'utf8'));
  assert.equal(JSON.stringify(stored).includes('Dragon drawing party'), false);

  assert.equal((await s.api('/api/account/scrub-chat', { method: 'POST', as: 'friend', body: {} })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(planFile(dataDir, invitedId), 'utf8')).invited, ['other']);
});

for (const value of [null, 'on', '1', 'yes', 'false']) {
  test(`15. EVENT_PLANNING_ENABLED=${value === null ? '(unset)' : value}: every plan route is off, the calendar says so, canPlan is false`, async (t) => {
    const s = await planServer(t, { env: { EVENT_PLANNING_ENABLED: value === null ? '' : value } });
    const host = await ownRoom(s, 'PL1');
    assert.equal(host.connected.canPlan, false);
    assert.equal((await s.api('/api/calendar')).body.planning, false);
    const id = 'A'.repeat(22);
    for (const [path, method] of [['/api/plans', 'POST'], [`/api/plans/${id}`, 'GET'], [`/api/plans/${id}`, 'PATCH'], [`/api/plans/${id}`, 'DELETE'],
      [`/api/plans/${id}/event.ics`, 'GET'], [`/api/plans/${id}/save`, 'PUT'], [`/api/plans/${id}/save`, 'DELETE'], [`/api/plans/${id}/report`, 'POST'],
      ['/api/plans/rooms', 'GET'], ['/api/me/plans', 'GET']]) {
      const res = await s.api(path, { method, as: 'host', body: ['POST', 'PATCH', 'PUT'].includes(method) ? s.draft('PL1') : undefined });
      assert.equal(res.status, 503, `${method} ${path}`);
      assert.deepEqual(res.body, { error: 'planning_disabled' }, `${method} ${path}`);
    }
  });
}

test('16. caps: the 11th upcoming plan is refused, and so is a plan past the file cap', async (t) => {
  const s = await planServer(t, { env: { PLANS_MAX_FILES: '12' } });
  await ownRoom(s, 'PL1');
  await ownRoom(s, 'PL2', 'cousin');
  for (let i = 0; i < 10; i += 1) assert.equal((await s.plan('PL1', 'host', { startsAt: NOW + (i + 1) * HOUR })).status, 201, `plan ${i + 1}`);
  const eleventh = await s.plan('PL1');
  assert.equal(eleventh.status, 409);
  assert.deepEqual(eleventh.body, { error: 'too_many_plans' });
  assert.equal((await s.plan('PL2', 'cousin')).status, 201);
  assert.equal((await s.plan('PL2', 'cousin', { startsAt: NOW + 3 * DAY })).status, 201);
  const full = await s.plan('PL2', 'cousin', { startsAt: NOW + 4 * DAY });
  assert.equal(full.status, 503);
  assert.deepEqual(full.body, { error: 'planning_full' });
  // Cancelled plans do not count toward the cap (fix round 1, D4).
  const host = (await s.api('/api/me/plans', { as: 'host' })).body.created;
  assert.equal((await s.api(`/api/plans/${host[0].id}`, { method: 'DELETE', as: 'host' })).status, 200);
  assert.equal((await s.plan('PL2', 'cousin', { startsAt: NOW + 4 * DAY })).status, 201);
});

test('17. plan creation cannot be used to test room codes: one answer for every miss, and the join-miss budget', async (t) => {
  const s = await planServer(t, { env: { JOIN_MISS_PER_MIN: '6' } });
  const victim = await s.api('/api/rooms', { method: 'POST', as: 'victim', body: { audience: 'friends' } });
  assert.equal(victim.status, 200);
  const answers = [];
  for (const room of [victim.body.code, 'QQ7XK2', victim.body.code, 'ZP4MWD', 'MAIN', 'HJ2K9P']) {
    const res = await s.plan(room, 'attacker');
    answers.push(`${res.status} ${JSON.stringify(res.body)}`);
  }
  assert.deepEqual([...new Set(answers)], ['400 {"error":"bad_room"}']);
  assert.deepEqual((await s.plan(victim.body.code, 'attacker')).body, { error: 'slow_down' });
  // A second account behind the same address shares the budget; another address does not.
  assert.equal((await s.plan(victim.body.code, 'attacker2')).status, 429);
  assert.equal((await s.api('/api/plans', { method: 'POST', as: 'attacker3', ip: '203.0.113.5', body: s.draft('QQ7XK2') })).status, 400);
});

test('18. a report waiting on the account check never undoes a Remove, an edit or another report (fix round 2, D16)', async (t) => {
  const s = await planServer(t);
  const host = await ownRoom(s, 'PL1');
  void host;
  const read = async (id) => (await (await adminFetch(s, '/api/admin/plans?filter=reported')).json()).plans.find((p) => p.id === id);
  // Every report below names a new account, so its token is not in the server's cache
  // and the identity check really waits on the (slowed) account service.

  // A moderator removes the plan while the report waits.
  const one = (await s.plan('PL1', 'host', { title: 'Race one' })).body.plan;
  s.pb.setLatency(500);
  const pending = s.api(`/api/plans/${one.id}/report`, { method: 'POST', as: 'racer1', ip: '192.0.2.31', body: {} });
  await sleep(120);
  const removed = await (await adminFetch(s, `/api/admin/plans/${one.id}/remove`, { method: 'POST' })).json();
  assert.equal(removed.plan.status, 'removed');
  await pending;
  assert.equal((await s.api(`/api/plans/${one.id}`)).status, 404);
  assert.equal((await read(one.id)).status, 'removed');

  // The owner renames the plan while the report waits.
  s.pb.setLatency(0);
  const two = (await s.plan('PL1', 'host', { title: 'Race two' })).body.plan;
  s.pb.setLatency(500);
  const pending2 = s.api(`/api/plans/${two.id}/report`, { method: 'POST', as: 'racer2', ip: '192.0.2.32', body: {} });
  await sleep(120);
  s.pb.setLatency(0);
  const edit = await s.api(`/api/plans/${two.id}`, { method: 'PATCH', as: 'host', body: { title: 'Race two renamed' } });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.plan.sequence, 1);
  await pending2;
  const after = (await s.api(`/api/plans/${two.id}`)).body.plan;
  assert.equal(after.title, 'Race two renamed');
  assert.equal(after.sequence, 1);
  assert.equal((await read(two.id)).reports, 1);

  // Two people report at the same moment: both count, and the plan is held.
  const three = (await s.plan('PL1', 'host', { title: 'Race three' })).body.plan;
  s.pb.setLatency(300);
  await Promise.all([
    s.api(`/api/plans/${three.id}/report`, { method: 'POST', as: 'racer3', ip: '192.0.2.33', body: {} }),
    s.api(`/api/plans/${three.id}/report`, { method: 'POST', as: 'racer4', ip: '192.0.2.34', body: {} }),
  ]);
  s.pb.setLatency(0);
  assert.equal((await s.api(`/api/plans/${three.id}`)).body.plan.status, 'held');
  assert.equal((await read(three.id)).reports, 2);
});
