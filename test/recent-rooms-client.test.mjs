// The device's recent rooms (src/utils/recentRooms.js) and the client helpers
// behind "Your rooms" (src/utils/boardsApi.js), with a Map-backed localStorage
// shim and a fake fetch (docs/specs/site.md 10.1).
//
//   node --test test/recent-rooms-client.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

const store = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  },
};

const KEY = "happypaint:recent-rooms:v1";
const { getRecentRooms, recordRecentRoom, removeRecentRoom } = await import("../src/utils/recentRooms.js");
const api = await import("../src/utils/boardsApi.js");

function reset(entries) {
  store.clear();
  if (entries) store.set(KEY, JSON.stringify(entries));
}

test("recordRecentRoom stores private, and keeps it when a later record leaves it out", () => {
  reset();
  recordRecentRoom("K7QW2M", "Castle", 100, { name: "Ana", key: "kkk" }, { private: true });
  recordRecentRoom("MAIN", null, 200, { name: "Ana", key: "mmm" }, { private: false });
  let rooms = getRecentRooms();
  assert.deepEqual(rooms.map((r) => [r.code, r.private]), [["MAIN", false], ["K7QW2M", true]]);
  // The mention-key rename path records without facts: the flag stays.
  recordRecentRoom("K7QW2M", null, 300, { name: "Bo", key: "k2" });
  rooms = getRecentRooms();
  assert.deepEqual(rooms[0], { code: "K7QW2M", title: "Castle", ts: 300, watchName: "Bo", mentionKey: "k2", private: true });
  // An unknown audience ({ private: undefined }) keeps what was there too.
  recordRecentRoom("MAIN", null, 400, undefined, { private: undefined });
  assert.equal(getRecentRooms()[0].private, false);
});

test("an older entry without the field still reads, and gains it on the next visit", () => {
  reset([{ code: "OLD123", title: "Old", ts: 5, watchName: null, mentionKey: null }]);
  const [old] = getRecentRooms();
  assert.equal(old.code, "OLD123");
  assert.equal("private" in old, false);
  recordRecentRoom("NEW456", null, 9);
  assert.equal("private" in getRecentRooms()[0], false, "no facts, no field");
  recordRecentRoom("OLD123", null, 10, undefined, { private: true });
  assert.equal(getRecentRooms()[0].private, true);
});

test("removeRecentRoom forgets one room and says whether it was there", () => {
  reset();
  recordRecentRoom("AAA111", null, 1);
  recordRecentRoom("BBB222", null, 2);
  assert.equal(removeRecentRoom("AAA111"), true);
  assert.equal(removeRecentRoom("AAA111"), false);
  assert.equal(removeRecentRoom(""), false);
  assert.deepEqual(getRecentRooms().map((r) => r.code), ["BBB222"]);
});

test("deviceCapabilities sends only code + name + key, for entries that have a key, at most 8", () => {
  const entries = [
    { code: "A1", title: "secret title", ts: 9, watchName: "Ana", mentionKey: "k1", private: true },
    { code: "B2", ts: 8, watchName: null, mentionKey: null },
    ...Array.from({ length: 10 }, (_, i) => ({ code: `C${i}`, watchName: "Ana", mentionKey: `c${i}` })),
  ];
  const caps = api.deviceCapabilities(entries);
  assert.equal(caps.length, 8);
  assert.deepEqual(caps[0], { code: "A1", name: "Ana", key: "k1" });
  assert.equal(caps.some((c) => c.code === "B2"), false);
});

test("mergeDeviceRooms shows only confirmed rooms and counts the private ones left out", () => {
  const entries = [
    { code: "PUB1", title: "Ocean", ts: 300, watchName: "Ana", mentionKey: "a" },
    { code: "PRIV1", title: "Castle", ts: 200, watchName: "Ana", mentionKey: "b", private: true },
    { code: "GONE1", title: "Gone", ts: 150, watchName: "Ana", mentionKey: "c", private: true },
    { code: "NOKEY1", ts: 100, private: false },
  ];
  const confirmed = [
    { code: "PRIV1", private: true, signin: true },
    { code: "PUB1", private: false, title: null, emoji: "🌊", users: 3, lastActivity: 50, expiresInMs: null, thumb: false },
  ];
  const cloud = api.mergeDeviceRooms(entries, confirmed, { cloud: true });
  assert.deepEqual(cloud.rooms.map((r) => r.code), ["PUB1"]);
  assert.deepEqual(cloud.rooms[0], { code: "PUB1", title: "Ocean", emoji: "🌊", private: false, role: "visited", users: 3, lastActivity: 50, lastVisit: 300, expiresInMs: null, thumb: false, device: true });
  assert.equal(cloud.hiddenPrivate, 2, "the signin answer and the unconfirmed private entry");
  const local = api.mergeDeviceRooms(entries, [{ code: "PRIV1", private: true, title: "Castle!", emoji: null, users: 0, lastActivity: 9, expiresInMs: 5000, thumb: true }], { cloud: false });
  assert.deepEqual(local.rooms.map((r) => [r.code, r.private, r.thumb, r.title]), [["PRIV1", true, true, "Castle!"]]);
  assert.equal(local.hiddenPrivate, 0);
});

test("plainDeviceRooms is the old list, with private rooms left out only when asked", () => {
  const entries = [{ code: "A", ts: 3, private: true }, { code: "B", ts: 2, private: false, title: "Bee" }, { code: "C", ts: 1 }];
  assert.deepEqual(api.plainDeviceRooms(entries).rooms.map((r) => r.code), ["A", "B", "C"]);
  const hidden = api.plainDeviceRooms(entries, { hidePrivate: true });
  assert.deepEqual(hidden.rooms.map((r) => r.code), ["B", "C"]);
  assert.equal(hidden.hiddenPrivate, 1);
  assert.deepEqual(hidden.rooms[0], { code: "B", title: "Bee", lastVisit: 2, role: "visited", local: true });
});

test("roomKind and filterRoomsByRoles sort boards from every other room", () => {
  const rooms = [
    { code: "B1", role: "owner", board: true },
    { code: "G1", role: "owner", board: false },
    { code: "C1", role: "cohost" },
    { code: "V1", role: "visited" },
    { code: "D1", device: true, role: "visited" },
  ];
  assert.deepEqual(rooms.map(api.roomKind), ["owner", "owned", "cohost", "visited", "visited"]);
  assert.deepEqual(api.filterRoomsByRoles(rooms, ["owner"]).map((r) => r.code), ["B1"]);
  assert.deepEqual(api.filterRoomsByRoles(rooms, ["owned", "cohost", "visited"]).map((r) => r.code), ["G1", "C1", "V1", "D1"]);
  assert.equal(api.filterRoomsByRoles(rooms, null).length, 5);
});

function fakeFetch(answers) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, init });
    const answer = answers(url, init);
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body,
      blob: async () => answer.blob,
    };
  };
  return { impl, calls };
}

test("confirmDeviceRooms posts the capabilities with the device key; no entries, no request", async () => {
  const { impl, calls } = fakeFetch(() => ({ status: 200, body: { rooms: [{ code: "A1", private: false }] } }));
  assert.deepEqual(await api.confirmDeviceRooms([{ code: "X", watchName: null }], { fetchImpl: impl, userKey: "dk_1" }), []);
  assert.equal(calls.length, 0);
  const rooms = await api.confirmDeviceRooms([{ code: "A1", title: "t", watchName: "Ana", mentionKey: "k" }], { fetchImpl: impl, userKey: "dk_1" });
  assert.deepEqual(rooms, [{ code: "A1", private: false }]);
  assert.equal(calls[0].url, "/api/rooms/recent");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { userKey: "dk_1", rooms: [{ code: "A1", name: "Ana", key: "k" }] });
  const failing = fakeFetch(() => ({ status: 429, body: { error: "rate_limited" } }));
  await assert.rejects(api.confirmDeviceRooms([{ code: "A1", watchName: "Ana", mentionKey: "k" }], { fetchImpl: failing.impl, userKey: "dk_1" }));
});

test("board and account-list calls send the token and read the answers", async () => {
  const { impl, calls } = fakeFetch((url, init) => {
    if (url === "/api/me/boards") return { status: 200, body: { owned: 2, limit: 10, enforced: true, full: false, plan: "free" } };
    if (url === "/api/me/boards/K7QW2M" && init.method === "DELETE") return { status: 200, body: { ok: true, owned: 1, limit: 10, enforced: true, full: false, plan: "free" } };
    if (url === "/api/me/boards/BUSY1") return { status: 409, body: { error: "in_use" } };
    if (url === "/api/me/rooms/MAIN") return { status: 200, body: { ok: true } };
    if (url === "/api/me/rooms/MINE1") return { status: 409, body: { error: "owned" } };
    return { status: 500, body: null };
  });
  assert.deepEqual(await api.fetchBoardQuota("tok", { fetchImpl: impl }), { owned: 2, limit: 10, enforced: true, full: false, plan: "free" });
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
  await assert.rejects(api.fetchBoardQuota(null, { fetchImpl: impl }));
  assert.deepEqual(await api.deleteBoard("tok", "K7QW2M", { fetchImpl: impl }), { ok: true, quota: { owned: 1, limit: 10, enforced: true, full: false, plan: "free" } });
  assert.deepEqual(await api.deleteBoard("tok", "BUSY1", { fetchImpl: impl }), { ok: false, status: 409, error: "in_use" });
  assert.deepEqual(await api.hideAccountRoom("tok", "MAIN", { fetchImpl: impl }), { ok: true });
  assert.deepEqual(await api.hideAccountRoom("tok", "MINE1", { fetchImpl: impl }), { ok: false, status: 409, error: "owned" });
  const offline = async () => { throw new Error("offline"); };
  assert.deepEqual(await api.deleteBoard("tok", "K7QW2M", { fetchImpl: offline }), { ok: false, status: 0, error: "network" });
});

test("deviceRoomThumb asks with the entry's key and gives null when there is no picture", async () => {
  const { impl, calls } = fakeFetch((url, init) => (JSON.parse(init.body).key === "good"
    ? { status: 200, blob: "BLOB" } : { status: 404, body: { error: "no_thumbnail" } }));
  assert.equal(await api.deviceRoomThumb({ code: "P1", watchName: "Ana", mentionKey: "good" }, { fetchImpl: impl }), "BLOB");
  assert.equal(await api.deviceRoomThumb({ code: "P1", watchName: "Ana", mentionKey: "bad" }, { fetchImpl: impl }), null);
  assert.equal(await api.deviceRoomThumb({ code: "P1" }, { fetchImpl: impl }), null);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "/api/rooms/recent-thumb");
});
