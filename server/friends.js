import { randomInt } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTACT_RE, CONCERN_RE } from './moderation/console.js';
import { scan } from './moderation/textFilter.js';
import { SOCIAL_PLATFORMS, normalizeHandle } from '../src/data/socialPlatforms.js';
import { isReservedBotName } from '../src/utils/botIdentity.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const FRIEND_CODE = /^[A-HJ-NP-Z2-9]{12}$/;
const MAX_CONTACTS = 64;
const MAX_PENDING = 32;
const QUIET_MS = 30 * 24 * 60 * 60_000;

// `detail` is an optional object of extra fields for the error response, for
// example which platform's handle was refused.
class FriendError extends Error {
  constructor(status, message, detail) { super(message); this.status = status; this.detail = detail; }
}

// Names that would let a person pose as staff or as a paint bot in a friend
// list or message thread. The bot half is the one shared rule the room join
// already uses for display names (src/utils/botIdentity.js), so the two can
// never disagree; the staff half is only for friend nicknames.
const STAFF_WORD = /(?<![\p{L}])(?:drawesome|moderator|mod|admin|administrator|staff|support|official|system)(?![\p{L}])/iu;
const fold = (s) => s.toLowerCase().replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/5/g, 's').replace(/7/g, 't');
export function isReservedName(name) {
  if (isReservedBotName(name)) return true;
  const text = String(name || '').normalize('NFKC');
  // A lower-to-upper case change starts a new word ("TheModerator" is "The Moderator").
  const split = text.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  return [text, split, fold(text), fold(split)].some((form) => STAFF_WORD.test(form));
}

function nickname(input) {
  const name = typeof input === 'string' ? input.normalize('NFKC').trim() : '';
  if (!name || [...name].length > 24 || !/^[\p{L}\p{N}\p{M} _'’-]+$/u.test(name)
      || !/[\p{L}\p{N}]/u.test(name) || scan(name).hit || CONTACT_RE.test(name) || CONCERN_RE.test(name)) {
    throw new FriendError(400, 'invalid_name');
  }
  if (isReservedName(name)) throw new FriendError(400, 'reserved_name');
  return name;
}

function contactCode(value) {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!FRIEND_CODE.test(code)) throw new FriendError(400, 'invalid_code');
  return code;
}

function countLinks(profile, kind) {
  return Object.values(profile.links).filter((link) => link.kind === kind).length;
}

// The social handles on a directory row as a new object, or null when it has
// none. Each one is validated again on the way out, so a name that is not a
// bare account name for its platform never leaves the directory, whatever the
// file holds.
function handlesOf(row) {
  const handles = {};
  for (const { id } of SOCIAL_PLATFORMS) {
    const value = row?.handles?.[id];
    if (typeof value === 'string' && normalizeHandle(id, value) === value) handles[id] = value;
  }
  return Object.keys(handles).length ? handles : null;
}

// An optional account directory. Both ends of a relationship are committed by
// one rename in the single app process. GET never enrolls an account. Names and
// codes appear only on the two participants' authenticated lists.
export function createFriends(dataDir) {
  const file = join(dataDir, '.friends.json');
  let profiles;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data.version !== 1 || !Array.isArray(data.profiles)) throw new Error('Invalid friend directory');
    profiles = new Map(data.profiles);
  } catch (err) {
    if (err.code === 'ENOENT') profiles = new Map();
    else console.error('Friends directory could not be loaded');
  }
  const byCode = new Map();
  const byRoom = new Map();
  function index() {
    byCode.clear();
    byRoom.clear();
    for (const [id, profile] of profiles) {
      byCode.set(profile.code, id);
      for (const link of Object.values(profile.links)) {
        if (link.kind !== 'friend') continue;
        if (!byRoom.has(link.roomCode)) byRoom.set(link.roomCode, new Set());
        byRoom.get(link.roomCode).add(id);
      }
    }
  }
  if (profiles) {
    try { index(); } catch { profiles = null; console.error('Friends directory could not be indexed'); }
  }
  function ready() { if (!profiles) throw new Error('Friends directory unavailable'); }
  function save(next) {
    const tmp = `${file}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ version: 1, profiles: [...next] }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch (err) {
      try { unlinkSync(tmp); } catch { /* No temporary file. */ }
      throw err;
    }
    profiles = next;
    index();
  }
  // `handles: true` adds social handles to the caller's own row and to accepted
  // friends. Requests in either direction never carry them. `at: true` adds when
  // each request was sent (`at`, 0 for links older than that field) to requests
  // in both directions, for the inbox (chat spec 5.10).
  function view(id, isBlocked, { handles = false, at = false } = {}) {
    ready();
    const me = profiles.get(id);
    const state = { self: me ? { code: me.code, name: me.name } : null, incoming: [], outgoing: [], friends: [] };
    if (me) {
      const mine = handles ? handlesOf(me) : null;
      if (mine) {
        state.self.handles = mine;
        if (me.showOnStudios === true) state.self.showOnStudios = true;
      }
      if (me.messagesOff === true) state.self.messagesOff = true;
    }
    for (const [code, link] of Object.entries(me?.links || {})) {
      if (link.kind === 'quiet') continue;
      const targetId = byCode.get(code);
      const person = profiles.get(targetId);
      if (!person || isBlocked(targetId)) continue;
      const item = { code, name: person.name };
      if (link.kind === 'friend') {
        const theirs = handles ? handlesOf(person) : null;
        state.friends.push({ ...item, roomCode: link.roomCode, ...(theirs ? { handles: theirs } : {}) });
      } else state[link.kind].push(at ? { ...item, at: Number.isFinite(link.at) ? link.at : 0 } : item);
    }
    return state;
  }
  function profile(id, value) {
    ready();
    const name = nickname(value);
    const old = profiles.get(id);
    if (old?.name === name) return;
    let code = old?.code;
    if (!code) {
      do { code = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''); }
      while (byCode.has(code));
    }
    // A rename keeps everything else on the row: handles, the studio opt-in and the messages switch.
    save(new Map(profiles).set(id, { ...old, code, name, links: old?.links || {} }));
  }
  // Removing an accepted friend returns { closedRoom: <their shared room code> }
  // so the caller can close what belonged to the pair. Declining or cancelling a
  // request returns { closedRoom: null }.
  function contact(id, value, action, { mintRoom, isBlocked }) {
    ready();
    const me = profiles.get(id);
    if (!me) throw new FriendError(409, 'profile_required');
    const code = contactCode(value);
    if (code === me.code) throw new FriendError(400, 'self_request');
    const otherId = byCode.get(code);
    const other = profiles.get(otherId);
    if (action === 'remove' && (!other || !me.links[code] || me.links[code].kind === 'quiet')) return;
    if (!other || (action !== 'remove' && isBlocked(otherId))) throw new FriendError(404, 'contact_unavailable');
    const link = me.links[code];
    const mine = { ...me.links };
    const theirs = { ...other.links };
    let closedRoom = null;
    if (action === 'request') {
      if (link?.kind === 'friend' || link?.kind === 'outgoing') return;
      if (link?.kind === 'incoming') throw new FriendError(409, 'incoming_request');
      if (theirs[me.code]?.kind === 'quiet' && theirs[me.code].until > Date.now()) throw new FriendError(404, 'contact_unavailable');
      if (countLinks(me, 'outgoing') >= MAX_PENDING || countLinks(other, 'incoming') >= MAX_PENDING
          || countLinks(me, 'friend') >= MAX_CONTACTS || countLinks(other, 'friend') >= MAX_CONTACTS) throw new FriendError(429, 'contact_limit');
      const sentAt = Date.now();
      mine[code] = { kind: 'outgoing', at: sentAt };
      theirs[me.code] = { kind: 'incoming', at: sentAt };
    } else if (action === 'accept') {
      if (link?.kind === 'friend') return;
      if (link?.kind !== 'incoming') throw new FriendError(409, 'no_incoming_request');
      if (countLinks(me, 'friend') >= MAX_CONTACTS || countLinks(other, 'friend') >= MAX_CONTACTS) throw new FriendError(429, 'contact_limit');
      const accepted = { kind: 'friend', roomCode: mintRoom() };
      mine[code] = accepted;
      theirs[me.code] = accepted;
    } else {
      if (link.kind === 'friend') closedRoom = link.roomCode;
      delete mine[code];
      delete theirs[me.code];
      // Declining/removing stops new requests from that contact. Cancelling an
      // outgoing request cannot be used for repeated notifications either. The
      // recipient can still explicitly start a new invitation in reverse.
      const cancelled = link.kind === 'outgoing';
      const quiet = cancelled ? theirs : mine;
      const now = Date.now();
      for (const [key, item] of Object.entries(quiet)) if (item.kind === 'quiet' && item.until <= now) delete quiet[key];
      const retained = Object.entries(quiet).filter(([, item]) => item.kind === 'quiet');
      if (retained.length >= 256) delete quiet[retained[0][0]];
      quiet[cancelled ? me.code : code] = { kind: 'quiet', until: now + QUIET_MS };
    }
    save(new Map(profiles).set(id, { ...me, links: mine }).set(otherId, { ...other, links: theirs }));
    return action === 'remove' ? { closedRoom } : undefined;
  }
  function scrub(id) {
    ready();
    const me = profiles.get(id);
    if (!me) return;
    const next = new Map(profiles);
    next.delete(id);
    for (const [otherId, row] of next) {
      if (!Object.hasOwn(row.links, me.code)) continue;
      const links = { ...row.links };
      delete links[me.code];
      next.set(otherId, { ...row, links });
    }
    save(next);
  }
  // The complete new set of handles: a platform that is missing or empty is
  // removed. Only bare account names that pass the platform's pattern and the
  // word filter are stored, so a link can never be saved.
  function setHandles(id, body) {
    ready();
    const me = profiles.get(id);
    if (!me) throw new FriendError(409, 'profile_required');
    const given = body?.handles;
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw new FriendError(400, 'invalid_handle');
    const handles = {};
    for (const { id: platform } of SOCIAL_PLATFORMS) {
      const value = Object.hasOwn(given, platform) ? given[platform] : undefined;
      if (value === undefined || value === null || value === '') continue;
      const name = normalizeHandle(platform, value);
      if (name === null || scan(name).hit) throw new FriendError(400, 'invalid_handle', { platform });
      handles[platform] = name;
    }
    const row = { ...me };
    delete row.handles;
    delete row.showOnStudios;
    if (Object.keys(handles).length) {
      row.handles = handles;
      // Showing handles on the owner's artist studios is opt-in and needs a handle to show.
      if (body.showOnStudios === true) row.showOnStudios = true;
    }
    save(new Map(profiles).set(id, row));
  }
  function setPrefs(id, body) {
    ready();
    const me = profiles.get(id);
    if (!me) throw new FriendError(409, 'profile_required');
    if (typeof body?.messagesOff !== 'boolean') throw new FriendError(400, 'invalid_prefs');
    if ((me.messagesOff === true) === body.messagesOff) return;
    const row = { ...me };
    if (body.messagesOff) row.messagesOff = true;
    else delete row.messagesOff;
    save(new Map(profiles).set(id, row));
  }
  function profileOf(id) {
    ready();
    const me = profiles.get(id);
    return me ? { code: me.code, name: me.name, messagesOff: me.messagesOff === true } : null;
  }
  // One accepted friend of `me`, or null. Both rows must hold the same friend
  // link (acceptance writes both in one save), so a one-sided entry in a damaged
  // file never counts as a friendship. `id` in the result is the friend's
  // profile id: it is for server code only and must never be sent to a client.
  function acceptedFriend(me, code, isBlocked) {
    const link = Object.hasOwn(me.links, code) ? me.links[code] : null;
    if (link?.kind !== 'friend') return null;
    const targetId = byCode.get(code);
    const person = profiles.get(targetId);
    const back = person && Object.hasOwn(person.links, me.code) ? person.links[me.code] : null;
    if (back?.kind !== 'friend' || back.roomCode !== link.roomCode || isBlocked(targetId)) return null;
    return { id: targetId, code, name: person.name, roomCode: link.roomCode, handles: handlesOf(person), messagesOff: person.messagesOff === true };
  }
  function friendsOf(id, isBlocked) {
    ready();
    const me = profiles.get(id);
    if (!me) return [];
    return Object.keys(me.links).map((code) => acceptedFriend(me, code, isBlocked)).filter(Boolean);
  }
  function friend(id, value, isBlocked) {
    ready();
    const me = profiles.get(id);
    const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return me && FRIEND_CODE.test(code) ? acceptedFriend(me, code, isBlocked) : null;
  }
  // The two profile ids that share a friend room, or null.
  function roomPair(roomCode) {
    ready();
    const members = byRoom.get(roomCode);
    return members?.size === 2 ? [...members] : null;
  }
  function profileCount() {
    ready();
    return profiles.size;
  }
  // The handles an owner chose to show on their artist studios, or null. It runs
  // inside the room join handshake, so it never throws: an unavailable directory
  // shows no handles.
  function studioHandlesFor(id) {
    try {
      const row = profiles?.get(id);
      return row?.showOnStudios === true ? handlesOf(row) : null;
    } catch {
      return null;
    }
  }
  return { view, profile, contact, scrub, setHandles, setPrefs, profileOf, friendsOf, friend, roomPair, profileCount, studioHandlesFor,
    reserved: (code) => code.length === 8 && (!profiles || byRoom.has(code)),
    member: (code, id) => Boolean(profiles && byRoom.get(code)?.has(id)),
    memberName: (code, id) => profiles && byRoom.get(code)?.has(id) ? profiles.get(id)?.name : null,
  };
}

// `features` says which Connect parts this server runs ({ handles, messages },
// both off unless the server turned them on). `onUnfriend(roomCode)` is told
// when an accepted friendship ends, so whatever belonged to the pair can be
// closed; `onHandlesChanged(profileId)` when an account saved its handles.
// Both are optional and a failure in either never fails the request.
export function registerFriends(app, { store, configured, identity, ip, isBlocked, rateOk, mintRoom, features = {}, onUnfriend, onHandlesChanged }) {
  const handlesOn = Boolean(features.handles);
  const messagesOn = Boolean(features.messages);
  app.use('/api/friends', async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store').vary('Authorization');
    if (!configured) return res.status(503).json({ error: 'accounts_unconfigured' });
    const address = ip(req);
    if (!rateOk(`friends-ip:${address}`, 180, 60_000)) return res.status(429).json({ error: 'rate_limited' });
    const who = await identity(req);
    if (!who) return res.status(401).json({ error: 'signin_required' });
    if (isBlocked(who.profileId, address)) return res.status(403).json({ error: 'blocked' });
    if (req.method !== 'GET' && !rateOk(`friends-write:${who.profileId}`, 30, 60_000)) return res.status(429).json({ error: 'rate_limited' });
    res.locals.friendId = who.profileId;
    next();
  });
  function handle(action) {
    return (req, res) => {
      const id = res.locals.friendId;
      try {
        if (action === 'handles') {
          if (!handlesOn) return res.status(503).json({ error: 'handles_disabled' });
          store.setHandles(id, req.body);
          try { onHandlesChanged?.(id); } catch { /* Live studios pick the change up on the next join. */ }
        } else if (action === 'prefs') {
          if (!messagesOn) return res.status(503).json({ error: 'messages_disabled' });
          store.setPrefs(id, req.body);
        } else if (action === 'profile') store.profile(id, req.body?.name);
        else if (action) {
          const out = store.contact(id, req.params.code || req.body?.code, action, { mintRoom, isBlocked });
          if (out?.closedRoom) {
            try { onUnfriend?.(out.closedRoom); } catch { /* The message sweep removes what is left. */ }
          }
        }
        res.json({ ...store.view(id, isBlocked, { handles: handlesOn }), features: { handles: handlesOn, messages: messagesOn } });
      } catch (err) {
        if (err instanceof FriendError) return res.status(err.status).json({ ...err.detail, error: err.message });
        res.status(503).json({ error: 'friends_unavailable' });
      }
    };
  }
  app.get('/api/friends', handle());
  app.post('/api/friends/profile', handle('profile'));
  app.post('/api/friends/request', handle('request'));
  app.post('/api/friends/accept', handle('accept'));
  app.delete('/api/friends/contact/:code', handle('remove'));
  app.post('/api/friends/handles', handle('handles'));
  app.post('/api/friends/prefs', handle('prefs'));
}
