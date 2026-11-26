// Account deletion must wipe every durable browser store the client writes
// (App Review + COPPA). This test fails when a new store key appears in src/
// without being in a wipe list in src/utils/wipeLists.js, or in its
// KEPT_STORAGE_KEYS allowlist with a written reason.
//
//   node --test test/account-wipe-lists.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  LOCAL_STORAGE_KEYS, LOCAL_STORAGE_PREFIXES, IDB_KV_KEYS, IDB_KV_PREFIXES, IDB_CLEARED_STORES, KEPT_STORAGE_KEYS,
} from '../src/utils/wipeLists.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

function sourceFiles(dir = SRC, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(jsx?|mjs)$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}
const FILES = sourceFiles().map((path) => ({ rel: relative(ROOT, path), text: readFileSync(path, 'utf8') }));

// Store writes whose key is not a literal or a same-file constant. Each entry
// lists every key (or key prefix, ending in ':') the expression can take. A new
// dynamic write must be added here AND be covered by a wipe list.
const DYNAMIC_KEYS = {
  'src/utils/aiGenerations.js|key': ['happypaint:ai-generations:v1', 'happypaint:ai-moderation-actions:v1'],
  'src/utils/brushPacks.js|key': [
    'happypaint:brush-packs:v1', 'happypaint:asset-moderation-queue:v1',
    'happypaint:asset-uses:v1', 'happypaint:asset-moderation-actions:v1',
  ],
  'src/App.jsx|flag': ['drawesome:art-migrated:'],
  'src/utils/replay.js|replayKey(id)': ['replay:v2:'],
};

const isLocalCovered = (key, isPrefix) => {
  if (!isPrefix && LOCAL_STORAGE_KEYS.includes(key)) return true;
  if (LOCAL_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  return !isPrefix && typeof KEPT_STORAGE_KEYS[key] === 'string' && KEPT_STORAGE_KEYS[key].trim().length > 20;
};
const isKvCovered = (key, isPrefix) => (!isPrefix && IDB_KV_KEYS.includes(key))
  || IDB_KV_PREFIXES.some((prefix) => key.startsWith(prefix));

// First call argument text after `open` (index of the '('), up to the top-level comma.
function firstArg(text, open) {
  let depth = 0;
  let quote = null;
  for (let i = open + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if ('([{'.includes(ch)) depth += 1;
    else if (')]}'.includes(ch)) {
      if (depth === 0) return text.slice(open + 1, i).trim();
      depth -= 1;
    } else if (ch === ',' && depth === 0) return text.slice(open + 1, i).trim();
  }
  return null;
}

// Resolve a key expression to { key, prefix } using literals and constants in
// the same file; null when it cannot be resolved statically.
function resolveKey(expr, text, seen = new Set()) {
  if (seen.has(expr)) return null;
  seen.add(expr);
  let m = /^(["'])([^"'`]*)\1$/.exec(expr);
  if (m) return { key: m[2], prefix: false };
  m = /^`([^`]*)`$/.exec(expr);
  if (m) {
    let out = '';
    let rest = m[1];
    while (rest) {
      const at = rest.indexOf('${');
      if (at < 0) { out += rest; break; }
      out += rest.slice(0, at);
      const end = rest.indexOf('}', at);
      const inner = resolveKey(rest.slice(at + 2, end).trim(), text, seen);
      if (!inner || inner.prefix) return { key: out + (inner ? inner.key : ''), prefix: true };
      out += inner.key;
      rest = rest.slice(end + 1);
    }
    return { key: out, prefix: false };
  }
  m = /^([A-Za-z_$][\w$]*)$/.exec(expr);
  if (m) {
    const def = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?const\\s+${m[1]}\\s*=\\s*(["'\`][^\\n]*?["'\`]);`).exec(text);
    return def ? resolveKey(def[1], text, seen) : null;
  }
  m = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(expr);
  if (m) {
    const obj = new RegExp(`const\\s+${m[1]}\\s*=\\s*\\{([^}]*)\\}`).exec(text);
    const prop = obj && new RegExp(`\\b${m[2]}\\s*:\\s*(["'][^"']*["'])`).exec(obj[1]);
    return prop ? resolveKey(prop[1], text, seen) : null;
  }
  return null;
}

function storeWrites() {
  const writes = [];
  const pattern = /(\b(?:localStorage|sessionStorage|storage\??)\.setItem|\bidbSetKV|\bidbSet)\s*\(/g;
  for (const { rel, text } of FILES) {
    for (const match of text.matchAll(pattern)) {
      const lineStart = text.lastIndexOf('\n', match.index) + 1;
      if (/^\s*export\s+function\b|^\s*function\b/.test(text.slice(lineStart, match.index + match[0].length))) continue;
      const api = match[1].includes('setItem') ? 'storage' : match[1] === 'idbSetKV' ? 'kv' : 'drafts';
      const expr = firstArg(text, match.index + match[0].length - 1);
      writes.push({ rel, api, expr, text });
    }
  }
  return writes;
}

test('every drawesome:/happypaint: key literal in src/ is wiped or allowlisted with a reason', () => {
  const missing = [];
  let count = 0;
  for (const { rel, text } of FILES) {
    for (const m of text.matchAll(/["'`]((?:drawesome|happypaint):[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*:?)/g)) {
      count += 1;
      const key = m[1];
      if (!isLocalCovered(key, key.endsWith(':'))) missing.push(`${rel}: ${key}`);
    }
  }
  assert.ok(count > 30, `expected to find the app's storage keys, found ${count}`);
  assert.deepEqual(missing, [], 'add these keys to a wipe list in src/utils/wipeLists.js (or KEPT_STORAGE_KEYS with a reason)');
});

test('every localStorage / sessionStorage / IndexedDB write in src/ lands in a wiped store', () => {
  const writes = storeWrites();
  assert.ok(writes.length >= 30, `expected the app's store writes, found ${writes.length}`);
  const problems = [];
  for (const { rel, api, expr, text } of writes) {
    if (api === 'drafts') {
      // idbSet only writes the "drafts" store, which the wipe clears whole.
      if (!IDB_CLEARED_STORES.includes('drafts')) problems.push(`${rel}: idbSet(${expr}) but drafts store is not cleared`);
      continue;
    }
    const resolved = resolveKey(expr ?? '', text);
    const candidates = resolved
      ? [resolved]
      : (DYNAMIC_KEYS[`${rel}|${expr}`] || []).map((key) => ({ key, prefix: key.endsWith(':') }));
    if (!candidates.length) {
      problems.push(`${rel}: cannot resolve the key of a ${api} write (${expr}); add it to DYNAMIC_KEYS in this test`);
      continue;
    }
    for (const { key, prefix } of candidates) {
      const covered = api === 'kv' ? isKvCovered(key, prefix) : isLocalCovered(key, prefix);
      if (!covered) problems.push(`${rel}: ${api} key ${key}${prefix ? '*' : ''} is not in a wipe list`);
    }
  }
  assert.deepEqual(problems, []);
});

test('the device key, streak, profile and per-room replay series are wiped', () => {
  for (const key of ['drawesome:userkey:v1', 'drawesome:streak:v1', 'drawesome:profile:v1']) {
    assert.ok(LOCAL_STORAGE_KEYS.includes(key), key);
  }
  assert.ok(isKvCovered('replay:v2:MAIN', false) && isKvCovered('replay:v2:index', false));
  assert.ok(isLocalCovered('drawesome:art-migrated:dk_abc', false));
  assert.ok(!('drawesome:userkey:v1' in KEPT_STORAGE_KEYS));
});

test('IndexedDB is opened in one place, and nothing else stores data in the browser', () => {
  const opens = FILES.filter(({ text }) => /indexedDB\.open\(/.test(text)).map(({ rel }) => rel);
  assert.deepEqual(opens, ['src/utils/idb.js']);
  const idb = FILES.find(({ rel }) => rel === 'src/utils/idb.js').text;
  const stores = [...idb.matchAll(/const\s+\w*STORE_NAME\s*=\s*"([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(stores, ['drafts', 'kv'], 'a new IndexedDB store needs a wipe path in accountDeletion.js');
  for (const { rel, text } of FILES) {
    assert.ok(!/document\.cookie\s*=/.test(text), `${rel} writes a cookie`);
    assert.ok(!/\bcaches\.open\(/.test(text), `${rel} opens a Cache Storage cache`);
  }
});

// Behaviour: run the real wipeLocalData() against an in-memory localStorage.
// accountDeletion.js imports ./auth (Vite env), so it runs from a scratch copy
// with a signed-out auth stub; IndexedDB is absent here (scripts cover it).
test('wipeLocalData clears listed and prefixed keys, keeps the receipt, and a fresh device key follows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wipe-lists-'));
  try {
    const utils = join(SRC, 'utils');
    writeFileSync(join(dir, 'wipeLists.js'), readFileSync(join(utils, 'wipeLists.js')));
    writeFileSync(join(dir, 'idb.js'), readFileSync(join(utils, 'idb.js')));
    writeFileSync(join(dir, 'deviceIdentity.js'), readFileSync(join(utils, 'deviceIdentity.js')));
    writeFileSync(join(dir, 'auth.js'), [
      'export const isCloudConfigured = false;',
      'export async function getSession() { return null; }',
      'export async function getPocketBase() { return null; }',
      'export async function signOut() { return { ok: true }; }',
    ].join('\n'));
    // Vite resolves extensionless imports; Node needs the .js spelled out.
    const withExt = (name) => readFileSync(join(utils, name), 'utf8').replace(/from "(\.\/[\w]+)"/g, 'from "$1.js"');
    writeFileSync(join(dir, 'accountDeletion.js'), withExt('accountDeletion.js'));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');

    const store = new Map();
    const localStorage = {
      get length() { return store.size; },
      key: (i) => [...store.keys()][i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    globalThis.window = { localStorage };
    for (const key of LOCAL_STORAGE_KEYS) store.set(key, 'x');
    store.set('happypaint:draft:v3:ROOM1', 'x');
    store.set('drawesome:art-migrated:dk_old', '1');
    store.set('happypaint:account-deletion:v1', '{"status":"requested"}');
    store.set('unrelated:other-site', 'keep');

    const { wipeLocalData } = await import(pathToFileURL(join(dir, 'accountDeletion.js')).href);
    const { getDeviceKey } = await import(pathToFileURL(join(dir, 'deviceIdentity.js')).href);
    store.set('drawesome:userkey:v1', 'dk_old');
    const cleared = await wipeLocalData();
    assert.deepEqual([...store.keys()].sort(), ['happypaint:account-deletion:v1', 'unrelated:other-site']);
    assert.ok(cleared.includes('localStorage:drawesome:userkey:v1'));
    assert.ok(cleared.includes('localStorage:drawesome:art-migrated:dk_old'));

    // The anonymous path keeps working: the next visit mints a fresh key.
    const fresh = getDeviceKey();
    assert.match(fresh, /^dk_/);
    assert.notEqual(fresh, 'dk_old');
    assert.equal(store.get('drawesome:userkey:v1'), fresh);
  } finally {
    delete globalThis.window;
    rmSync(dir, { recursive: true, force: true });
  }
});
