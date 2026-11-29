// My Sketchbook: the store (docs/specs/sketchbook.md 6.3, 15).
//
//   DATA_DIR/.my-sketchbooks/            0700
//     books/<ownerKey>.json              0600  one file per account that started a sketchbook
//     img/<2 chars>/<imageId>.<v>.webp   0600  three variants per page, immutable
//     quarantine.json                    0600  released handles (hashed) and when
//     secret                             0600  32 random bytes, the reporter-hash HMAC key
//
// ownerKey is the first 32 hex of sha256('msb:' + profileId), so a directory listing
// reveals no account ids. The server is one process: every check -> mutate -> write
// runs synchronously, so two racing requests can never both pass a check.
// A book file that does not parse is logged and left in place, and that account's
// routes answer 503 (never silently replaced by an empty book).
import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import {
  BOOK_ID_RE, DEFAULT_MAX_PAGES, IMAGE_ID_RE, MY_SKETCHBOOK_CONSENT_VERSION, VARIANTS,
  emptyCheck, emptyNameCheck, normalizeBook,
} from './mySketchbook.js';
import { handleShapeOk } from '../src/utils/istUrl.js';

export const QUARANTINE_MS = 90 * 86_400_000;
const LRU_MAX = 200;
const OWNER_KEY_RE = /^[a-f0-9]{32}$/;

export class StoreUnavailable extends Error {
  constructor() { super('unavailable'); this.code = 'unavailable'; }
}

export function ownerKeyFor(profileId) {
  return createHash('sha256').update(`msb:${profileId}`).digest('hex').slice(0, 32);
}
const handleHash = (handle) => createHash('sha256').update(`msb-handle:${handle}`).digest('hex');
const newId = (bytes) => randomBytes(bytes).toString('base64url');
export const newPageId = () => `pg_${newId(12)}`;
export const newImageId = () => newId(16);
const newBookId = () => `bk_${newId(12)}`;

export function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function createMySketchbookStore({ dataDir, now = Date.now, log = console, maxPages = DEFAULT_MAX_PAGES } = {}) {
  const root = join(dataDir, '.my-sketchbooks');
  const booksDir = join(root, 'books');
  const imgDir = join(root, 'img');
  const quarantineFile = join(root, 'quarantine.json');
  const secretFile = join(root, 'secret');

  const ensureDir = (dir) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch { /* best effort */ }
  };
  ensureDir(root);
  ensureDir(booksDir);
  ensureDir(imgDir);

  const writeAtomic = (file, data) => {
    writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };

  // The reporter-hash secret, created once.
  let secret = null;
  try { secret = readFileSync(secretFile); } catch { secret = null; }
  if (!secret || secret.length < 32) {
    secret = randomBytes(32);
    writeAtomic(secretFile, secret);
  }
  const reporterHash = (scope, ip, id) => createHmac('sha256', secret).update(`${scope}:${ip}:${id}`).digest('hex').slice(0, 32);

  // ---- Indexes (ids only) and the LRU of parsed books ----
  const owners = new Map(); // ownerKey -> { profileId, bookId, handle, pages: Map(pageId -> imageId), bytes }
  const byHandle = new Map(); // handle -> ownerKey
  const byBookId = new Map(); // bookId -> ownerKey
  const byPage = new Map(); // pageId -> ownerKey
  const byImage = new Map(); // imageId -> { ownerKey, pageId }
  const unreadable = new Set(); // ownerKeys whose file failed to parse
  const lru = new Map(); // ownerKey -> book
  let totalBytes = 0;

  const bookFile = (ownerKey) => join(booksDir, `${ownerKey}.json`);
  const imageFile = (imageId, variant) => join(imgDir, imageId.slice(0, 2), `${imageId}.${variant}.webp`);

  function unindex(ownerKey) {
    const entry = owners.get(ownerKey);
    if (!entry) return;
    if (entry.handle && byHandle.get(entry.handle) === ownerKey) byHandle.delete(entry.handle);
    if (byBookId.get(entry.bookId) === ownerKey) byBookId.delete(entry.bookId);
    for (const [pageId, imageId] of entry.pages) {
      if (byPage.get(pageId) === ownerKey) byPage.delete(pageId);
      if (byImage.get(imageId)?.ownerKey === ownerKey) byImage.delete(imageId);
    }
    totalBytes -= entry.bytes;
    owners.delete(ownerKey);
  }
  function index(ownerKey, book) {
    unindex(ownerKey);
    const pages = new Map();
    let bytes = 0;
    for (const page of book.pages) {
      pages.set(page.id, page.image.id);
      byPage.set(page.id, ownerKey);
      byImage.set(page.image.id, { ownerKey, pageId: page.id });
      bytes += page.image.bytes;
    }
    if (book.handle) byHandle.set(book.handle, ownerKey);
    byBookId.set(book.bookId, ownerKey);
    owners.set(ownerKey, { profileId: book.profileId, bookId: book.bookId, handle: book.handle, pages, bytes });
    totalBytes += bytes;
  }
  function remember(ownerKey, book) {
    lru.delete(ownerKey);
    lru.set(ownerKey, book);
    while (lru.size > LRU_MAX) lru.delete(lru.keys().next().value);
  }

  function readBook(ownerKey) {
    const raw = JSON.parse(readFileSync(bookFile(ownerKey), 'utf8'));
    const book = normalizeBook(raw, { maxPages });
    if (!book || ownerKeyFor(book.profileId) !== ownerKey) throw new Error('not a book');
    return book;
  }

  // ---- Boot: build the index, sweep orphans ----
  const started = Date.now();
  let files = [];
  try { files = readdirSync(booksDir); } catch { files = []; }
  for (const name of files) {
    if (name.endsWith('.json.tmp')) { try { unlinkSync(join(booksDir, name)); } catch { /* ignore */ } continue; }
    const m = /^([a-f0-9]{32})\.json$/.exec(name);
    if (!m) continue;
    try {
      index(m[1], readBook(m[1]));
    } catch {
      unreadable.add(m[1]);
      log.warn?.(`[sketchbook] unreadable book file ${m[1]}`);
    }
  }
  function sweepOrphans() {
    // An unreadable book might own any image: never guess, keep everything until it is fixed.
    if (unreadable.size) return 0;
    let removed = 0;
    let dirs = [];
    try { dirs = readdirSync(imgDir); } catch { dirs = []; }
    for (const dir of dirs) {
      let names = [];
      try { names = readdirSync(join(imgDir, dir)); } catch { continue; }
      for (const name of names) {
        const m = /^([A-Za-z0-9_-]{22})\.(full|view|thumb)\.webp(\.tmp)?$/.exec(name);
        if (!m) continue;
        if (m[3] || !byImage.has(m[1])) {
          try { unlinkSync(join(imgDir, dir, name)); removed += 1; } catch { /* ignore */ }
        }
      }
    }
    return removed;
  }
  const orphans = sweepOrphans();
  if (orphans) log.log?.(`[sketchbook] removed ${orphans} orphan image file(s)`);
  log.log?.(`[sketchbook] index built: ${owners.size} books, ${byPage.size} pages, ${Date.now() - started} ms`);

  // ---- Quarantine ----
  let quarantine = { version: 1, entries: {} };
  try {
    const parsed = JSON.parse(readFileSync(quarantineFile, 'utf8'));
    if (parsed && typeof parsed.entries === 'object' && parsed.entries) quarantine = { version: 1, entries: parsed.entries };
  } catch { /* none yet */ }
  const persistQuarantine = () => writeAtomic(quarantineFile, JSON.stringify(quarantine));
  function sweepQuarantine() {
    let changed = false;
    for (const [hash, entry] of Object.entries(quarantine.entries)) {
      if (!entry || (!entry.banned && now() - Number(entry.at || 0) > QUARANTINE_MS)) {
        delete quarantine.entries[hash];
        changed = true;
      }
    }
    if (changed) persistQuarantine();
  }
  sweepQuarantine();
  function quarantined(handle) {
    const entry = quarantine.entries[handleHash(handle)];
    if (!entry) return false;
    if (entry.banned) return true;
    return now() - Number(entry.at || 0) <= QUARANTINE_MS;
  }
  function addQuarantine(handle, { banned = false } = {}) {
    if (!handle) return;
    const hash = handleHash(handle);
    const prior = quarantine.entries[hash];
    quarantine.entries[hash] = { at: now(), ...(banned || prior?.banned ? { banned: true } : {}) };
    persistQuarantine();
  }

  // ---- Books ----
  function get(ownerKey) {
    if (!OWNER_KEY_RE.test(ownerKey)) return null;
    if (unreadable.has(ownerKey)) throw new StoreUnavailable();
    const hit = lru.get(ownerKey);
    if (hit) { remember(ownerKey, hit); return hit; }
    if (!owners.has(ownerKey)) return null;
    let book;
    try { book = readBook(ownerKey); } catch {
      unreadable.add(ownerKey);
      log.warn?.(`[sketchbook] unreadable book file ${ownerKey}`);
      throw new StoreUnavailable();
    }
    remember(ownerKey, book);
    return book;
  }
  const forProfile = (profileId) => get(ownerKeyFor(profileId));
  const tryGet = (ownerKey) => { try { return get(ownerKey); } catch { return null; } };

  function save(book) {
    const ownerKey = ownerKeyFor(book.profileId);
    book.updatedAt = now();
    writeAtomic(bookFile(ownerKey), JSON.stringify(book));
    index(ownerKey, book);
    remember(ownerKey, book);
    return book;
  }

  function create(profileId) {
    const ownerKey = ownerKeyFor(profileId);
    if (unreadable.has(ownerKey)) throw new StoreUnavailable();
    const existing = get(ownerKey);
    if (existing) return existing;
    let bookId = newBookId();
    while (byBookId.has(bookId)) bookId = newBookId();
    const t = now();
    const book = {
      version: 1, bookId, profileId: String(profileId), handle: null, handleSetAt: null, handleChangeFree: false,
      title: '', consent: null, showInktober: false, hidden: false, nameCheck: emptyNameCheck(), blockedNames: {},
      uploads: { day: '', count: 0 }, reporters: {}, createdAt: t, updatedAt: t, blockedImages: {}, pages: [],
    };
    return save(book);
  }

  // A handle anyone may claim now (not held by another book, not quarantined).
  function handleFree(handle, exceptOwnerKey = null) {
    if (!handleShapeOk(handle)) return false;
    const holder = byHandle.get(handle);
    if (holder && holder !== exceptOwnerKey) return false;
    if (holder && holder === exceptOwnerKey) return true;
    return !quarantined(handle);
  }

  // Synchronous claim: the first of two racing claims wins. Returns the book; throws Error('taken').
  function claimHandle(book, handle) {
    const ownerKey = ownerKeyFor(book.profileId);
    if (book.handle === handle) return book;
    if (!handleFree(handle, ownerKey)) throw Object.assign(new Error('taken'), { code: 'taken' });
    const old = book.handle;
    book.handle = handle;
    book.handleSetAt = now();
    book.handleChangeFree = false;
    book.nameCheck = emptyNameCheck();
    save(book);
    if (old) addQuarantine(old);
    return book;
  }

  // A moderator's Reset name: the handle leaves the book and is banned for good.
  function resetHandle(book) {
    const old = book.handle;
    book.handle = null;
    book.handleSetAt = null;
    book.handleChangeFree = true;
    book.nameCheck = emptyNameCheck();
    save(book);
    if (old) addQuarantine(old, { banned: true });
    return old;
  }

  function lookupPage(pageId) {
    const ownerKey = byPage.get(pageId);
    if (!ownerKey) return null;
    const book = tryGet(ownerKey);
    const page = book?.pages.find((p) => p.id === pageId);
    return page ? { book, page } : null;
  }
  function lookupImage(imageId) {
    const ref = byImage.get(imageId);
    if (!ref) return null;
    const book = tryGet(ref.ownerKey);
    const page = book?.pages.find((p) => p.id === ref.pageId && p.image.id === imageId);
    return page ? { book, page } : null;
  }
  function lookupHandle(handle) {
    const ownerKey = byHandle.get(handle);
    return ownerKey ? tryGet(ownerKey) : null;
  }
  function lookupBookId(bookId) {
    if (!BOOK_ID_RE.test(bookId)) return null;
    const ownerKey = byBookId.get(bookId);
    return ownerKey ? tryGet(ownerKey) : null;
  }
  function* allBooks() {
    for (const ownerKey of [...owners.keys()]) {
      const book = tryGet(ownerKey);
      if (book) yield book;
    }
  }

  // ---- Image files ----
  // variants: { full, view, thumb }: { buffer } -> writes *.tmp then renames each.
  function writeImageFiles(imageId, variants) {
    if (!IMAGE_ID_RE.test(imageId)) throw new Error('bad image id');
    const dir = join(imgDir, imageId.slice(0, 2));
    ensureDir(dir);
    for (const v of VARIANTS) writeAtomic(imageFile(imageId, v), variants[v].buffer);
  }
  function deleteImageFiles(imageId) {
    let removed = 0;
    if (!IMAGE_ID_RE.test(imageId)) return 0;
    for (const v of VARIANTS) {
      try { unlinkSync(imageFile(imageId, v)); removed += 1; } catch { /* already gone */ }
    }
    return removed;
  }
  function readImage(imageId, variant) {
    if (!IMAGE_ID_RE.test(imageId) || !VARIANTS.includes(variant)) return null;
    try { return readFileSync(imageFile(imageId, variant)); } catch { return null; }
  }
  function imageExists(imageId) {
    return VARIANTS.every((v) => existsSync(imageFile(imageId, v)));
  }

  // ---- Erasure (15.5 steps 3 and 4) ----
  function scrub(profileId) {
    const ownerKey = ownerKeyFor(profileId);
    let pageIds = [];
    let files = 0;
    if (unreadable.has(ownerKey)) {
      // Nothing can be read out of it: remove the file, then every image no book claims.
      rmSync(bookFile(ownerKey), { force: true });
      unreadable.delete(ownerKey);
      lru.delete(ownerKey);
      files += sweepOrphans();
      return { pageIds, files, handle: null };
    }
    const book = get(ownerKey);
    if (!book) {
      // A book file that was never indexed (should not happen) still goes.
      if (existsSync(bookFile(ownerKey))) rmSync(bookFile(ownerKey), { force: true });
      return { pageIds, files, handle: null };
    }
    pageIds = book.pages.map((p) => p.id);
    for (const page of book.pages) files += deleteImageFiles(page.image.id);
    rmSync(bookFile(ownerKey), { force: true });
    if (existsSync(bookFile(ownerKey))) throw new Error('book file remains');
    const handle = book.handle;
    unindex(ownerKey);
    lru.delete(ownerKey);
    if (handle) addQuarantine(handle);
    return { pageIds, files, handle };
  }

  // The whole store's bytes (all variants), from the index.
  const storeBytes = () => totalBytes;
  const isUnreadable = (profileId) => unreadable.has(ownerKeyFor(profileId));

  // Test hook: how many image files exist on disk (all variants).
  function countImageFiles() {
    let count = 0;
    let dirs = [];
    try { dirs = readdirSync(imgDir); } catch { dirs = []; }
    for (const dir of dirs) {
      try { count += readdirSync(join(imgDir, dir)).filter((n) => n.endsWith('.webp')).length; } catch { /* ignore */ }
    }
    return count;
  }
  function fileBytes(imageId) {
    let n = 0;
    for (const v of VARIANTS) { try { n += statSync(imageFile(imageId, v)).size; } catch { /* gone */ } }
    return n;
  }

  // A daily sweep of the quarantine list.
  const timer = setInterval(sweepQuarantine, 86_400_000);
  timer.unref?.();

  return {
    root, ownerKeyFor, reporterHash,
    get, forProfile, create, save, isUnreadable,
    handleFree, claimHandle, resetHandle, quarantined, addQuarantine,
    lookupPage, lookupImage, lookupHandle, lookupBookId, allBooks,
    writeImageFiles, deleteImageFiles, readImage, imageExists, imageFile, fileBytes,
    scrub, storeBytes, countImageFiles, sweepOrphans,
    newPageId, newImageId, emptyCheck, consentVersion: MY_SKETCHBOOK_CONSENT_VERSION,
    stop: () => clearInterval(timer),
  };
}
