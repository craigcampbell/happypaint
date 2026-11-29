// The Advent Calendar's storage (docs/specs/advent.md 4.4, 4.6, 5.5). No HTTP.
//
//   DATA_DIR/advent/state.json        the only mutable index (temp + fsync + rename)
//   DATA_DIR/advent/pages/            published files, four per revision
//   DATA_DIR/advent/candidates/       outline PNGs waiting for review (or kept)
//   DATA_DIR/advent/inbox/            the CLI's drop folder (scripts/advent-generate.mjs)
//
// Directories are 0700 and files 0600, all created on first write. Every change
// is computed on a copy, written to disk, and only then becomes the state in
// memory, so a failed write never leaves memory ahead of the file.
//
// Money: one ledger for the whole event. An attempt reserves its worst case
// before it starts (persisted with the reservation), then settles what it
// really cost, or the whole reservation when nobody can say. A reservation
// still open at boot (a crash mid-attempt) is settled as spent in full.

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync,
  unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import sharp from 'sharp';

import { ADVENT_DAYS, ADVENT_YEAR } from '../src/data/advent.js';
import { reserveMicroUsdFor } from './aiColoringModels.js';

export const MAX_CANDIDATES = 8;
const HISTORY_KEEP = 200;
const INBOX_STALE_MS = 60 * 60_000;
const MAX_INBOX_PNG = 4 * 1024 * 1024;
const MAX_PIXELS = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const CANDIDATE_RE = /^c_[0-9a-f]{12}$/;
const INBOX_PAIR_RE = /^day-(0[1-9]|1\d|2[0-5])\.(c_[0-9a-f]{12})\.(png|json)$/;
const INBOX_SPEND_RE = /^spend\.(c_[0-9a-f]{12})\.json$/;
const STATUSES = ['empty', 'generating', 'review', 'published', 'failed'];
const SOURCES = ['ai', 'upload', 'placeholder'];
export const FILE_KINDS = Object.freeze(['sheet.png', 'page.png', 'view.webp', 'thumb.webp']);
const META_KEYS = ['v', 'day', 'candidate', 'createdAt', 'source', 'model', 'secondReviewModel', 'review', 'hold', 'costMicroUsd', 'costUnknown'];
const SPEND_KEYS = ['v', 'kind', 'day', 'candidate', 'createdAt', 'model', 'costMicroUsd', 'costUnknown', 'code'];

const pad2 = (day) => String(day).padStart(2, '0');
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) => plainObject(value) && Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k));
const microOk = (n) => Number.isSafeInteger(n) && n >= 0;
const modelOk = (text) => typeof text === 'string' && text.length <= 120 && /^[A-Za-z0-9._:/-]*$/.test(text);

export function newCandidateId() {
  return 'c_' + randomBytes(6).toString('hex');
}

export function emptyDay() {
  return {
    status: 'empty', hidden: false, rev: 0, source: null, published: null, title: null, idea: null,
    candidates: [], autoAttempts: 0, lastAttemptAt: null, lastError: null, updatedAt: null,
  };
}

export function emptyState(capMicroUsd) {
  const days = {};
  for (let day = 1; day <= ADVENT_DAYS; day++) days[day] = emptyDay();
  return { version: 1, year: ADVENT_YEAR, ledger: { capMicroUsd, spentMicroUsd: 0, reservation: null, history: [] }, days };
}

function mkdir700(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

// Write `data` to `file` atomically: a temp file (0600) beside it, fsync, rename.
export function writeFileAtomic(file, data) {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  let fd;
  try {
    fd = openSync(temp, 'wx', 0o600);
    writeFileSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, file);
  } finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temp); } catch { /* renamed into place, or never created */ }
  }
}

const sha16 = (buffer) => createHash('sha256').update(buffer).digest('hex').slice(0, 16);

// ---- State validation (lenient per field: a bad day entry becomes empty) ------------------
function cleanCandidate(c) {
  if (!plainObject(c) || !CANDIDATE_RE.test(c.id) || !Number.isFinite(c.createdAt)) return null;
  return {
    id: c.id,
    createdAt: c.createdAt,
    model: modelOk(c.model) ? c.model : '',
    review: c.review === 'passed' ? 'passed' : 'needs_review',
    hold: c.hold === true,
    costMicroUsd: microOk(c.costMicroUsd) ? c.costMicroUsd : 0,
    via: ['server', 'cli', 'admin'].includes(c.via) ? c.via : 'server',
    source: SOURCES.includes(c.source) ? c.source : 'ai',
  };
}

function cleanDay(d) {
  const day = emptyDay();
  if (!plainObject(d)) return day;
  day.status = STATUSES.includes(d.status) ? d.status : 'empty';
  day.hidden = d.hidden === true;
  day.rev = Number.isSafeInteger(d.rev) && d.rev >= 0 ? d.rev : 0;
  day.source = SOURCES.includes(d.source) ? d.source : null;
  const p = d.published;
  if (plainObject(p) && CANDIDATE_RE.test(p.candidate) && Number.isSafeInteger(p.width) && Number.isSafeInteger(p.height)
    && plainObject(p.etags) && FILE_KINDS.every((k) => typeof p.etags[k] === 'string')) {
    day.published = { candidate: p.candidate, width: p.width, height: p.height, at: Number(p.at) || 0, etags: { ...p.etags } };
  }
  day.title = typeof d.title === 'string' ? d.title : null;
  day.idea = typeof d.idea === 'string' ? d.idea : null;
  day.candidates = Array.isArray(d.candidates) ? d.candidates.map(cleanCandidate).filter(Boolean).slice(-MAX_CANDIDATES * 2) : [];
  day.autoAttempts = Number.isSafeInteger(d.autoAttempts) && d.autoAttempts >= 0 ? d.autoAttempts : 0;
  day.lastAttemptAt = Number.isFinite(d.lastAttemptAt) ? d.lastAttemptAt : null;
  day.lastError = plainObject(d.lastError) && typeof d.lastError.code === 'string'
    ? { code: d.lastError.code.slice(0, 40), stage: typeof d.lastError.stage === 'string' ? d.lastError.stage.slice(0, 20) : null } : null;
  day.updatedAt = Number.isFinite(d.updatedAt) ? d.updatedAt : null;
  if (day.status === 'published' && !day.published) day.status = 'empty';
  return day;
}

function cleanLedger(l, capMicroUsd) {
  const ledger = { capMicroUsd, spentMicroUsd: 0, reservation: null, history: [] };
  if (!plainObject(l)) return ledger;
  ledger.spentMicroUsd = microOk(l.spentMicroUsd) ? l.spentMicroUsd : 0;
  const r = l.reservation;
  if (plainObject(r) && microOk(r.microUsd)) ledger.reservation = { id: String(r.id || ''), day: Number(r.day) || 0, microUsd: r.microUsd, at: Number(r.at) || 0 };
  ledger.history = Array.isArray(l.history) ? l.history.filter((h) => plainObject(h) && microOk(h.microUsd)).slice(-HISTORY_KEEP) : [];
  return ledger;
}

/**
 * createAdventStore({ dataDir, now, capMicroUsd, warn })
 * Owns DATA_DIR/advent. Every method that changes something persists first and
 * throws (persistence_failed) when the disk refuses, leaving memory as it was.
 */
export function createAdventStore({ dataDir, now = Date.now, capMicroUsd, warn = (m) => console.warn(m) }) {
  const root = join(dataDir, 'advent');
  const file = join(root, 'state.json');
  const pagesDir = join(root, 'pages');
  const candidatesDir = join(root, 'candidates');
  const inboxDir = join(root, 'inbox');
  let state = emptyState(capMicroUsd);

  // ---- Load + boot recovery ---------------------------------------------------------------
  let bootChanged = false;
  if (existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8'));
      if (!plainObject(stored) || stored.version !== 1) throw new Error('shape');
      const loaded = emptyState(capMicroUsd);
      loaded.ledger = cleanLedger(stored.ledger, capMicroUsd);
      if (plainObject(stored.days)) for (let day = 1; day <= ADVENT_DAYS; day++) loaded.days[day] = cleanDay(stored.days[day]);
      state = loaded;
    } catch {
      // Never overwrite a file we could not read; keep it aside. Money fails closed: the
      // budget counts as spent until the owner looks (the published pages are gone from
      // the index, so released days show "coming soon").
      try { renameSync(file, `${file}.unreadable-${now()}`); } catch { /* left in place */ }
      console.error('[advent] state.json was unreadable; it was kept aside and the budget is treated as spent');
      state = emptyState(capMicroUsd);
      state.ledger.spentMicroUsd = capMicroUsd;
      bootChanged = true;
    }
    const leftover = state.ledger.reservation;
    if (leftover) {
      state.ledger.spentMicroUsd += leftover.microUsd; // conservative: an interrupted attempt may have spent it all
      state.ledger.history.push({ at: now(), day: leftover.day, microUsd: leftover.microUsd, unknown: true, via: 'server', candidate: null });
      state.ledger.history = state.ledger.history.slice(-HISTORY_KEEP);
      state.ledger.reservation = null;
      bootChanged = true;
    }
    for (let day = 1; day <= ADVENT_DAYS; day++) {
      const d = state.days[day];
      if (d.status === 'generating') {
        d.status = d.published ? 'published' : 'failed';
        d.lastError = { code: 'interrupted', stage: null };
        bootChanged = true;
      }
    }
  }

  function persist(next) {
    mkdir700(root);
    writeFileAtomic(file, JSON.stringify(next));
  }

  // Run `change` on a copy of the state; persist; then adopt it. Returns change's result.
  function commit(change) {
    const next = structuredClone(state);
    const result = change(next);
    try {
      persist(next);
    } catch {
      throw Object.assign(new Error('persistence_failed'), { code: 'persistence_failed' });
    }
    state = next;
    return result;
  }

  if (bootChanged) {
    try { commit(() => {}); } catch { console.error('[advent] could not save the recovered state'); }
  }

  // ---- Reads ------------------------------------------------------------------------------
  const get = () => state;
  const day = (n) => state.days[n];
  const pagePath = (n, rev, kind) => join(pagesDir, `day-${pad2(n)}.r${rev}.${kind}`);
  const candidatePath = (n, id) => join(candidatesDir, `day-${pad2(n)}.${id}.png`);
  const publishedFile = (n, kind) => {
    const d = state.days[n];
    return d?.published && FILE_KINDS.includes(kind) ? pagePath(n, d.rev, kind) : null;
  };
  const knownCandidate = (id) => Object.values(state.days).some((d) => d.candidates.some((c) => c.id === id))
    || state.ledger.history.some((h) => h.candidate === id);
  const waiting = (d) => d.candidates.filter((c) => c.id !== d.published?.candidate);
  const reservedMicroUsd = () => state.ledger.reservation?.microUsd || 0;
  const remainingMicroUsd = () => Math.max(0, state.ledger.capMicroUsd - state.ledger.spentMicroUsd - reservedMicroUsd());
  const canReserve = (microUsd) => microUsd <= remainingMicroUsd();

  // ---- Ledger -----------------------------------------------------------------------------
  function reserve(n, microUsd) {
    if (!canReserve(microUsd)) throw Object.assign(new Error('budget_exhausted'), { code: 'budget_exhausted' });
    const id = randomBytes(6).toString('hex');
    commit((s) => {
      s.ledger.reservation = { id, day: n, microUsd, at: now() };
      const d = s.days[n];
      d.status = 'generating';
      d.lastAttemptAt = now();
      d.updatedAt = now();
    });
    return id;
  }

  function settleInto(s, { day: n, microUsd, unknown, via, candidate }) {
    s.ledger.spentMicroUsd += microUsd;
    s.ledger.history.push({ at: now(), day: n, microUsd, unknown, via, candidate: candidate || null });
    s.ledger.history = s.ledger.history.slice(-HISTORY_KEEP);
  }

  // ---- Candidates -------------------------------------------------------------------------
  // Adds a candidate to the copy `s`, pruning the oldest unpublished ones past the cap.
  // Returns the files to delete after the commit.
  function addCandidateInto(s, n, record) {
    const d = s.days[n];
    d.candidates.push(record);
    const doomed = [];
    while (d.candidates.length > MAX_CANDIDATES) {
      const index = d.candidates.findIndex((c) => c.id !== d.published?.candidate && c.id !== record.id);
      if (index < 0) break;
      doomed.push(candidatePath(n, d.candidates[index].id));
      d.candidates.splice(index, 1);
    }
    d.updatedAt = now();
    return doomed;
  }

  const removeFiles = (paths) => {
    for (const path of paths) {
      try { unlinkSync(path); } catch { /* already gone */ }
    }
  };

  // A server attempt finished: save its outline (a PNG buffer) as a candidate and
  // settle the reservation, in one commit. Returns the candidate record.
  function finishAttempt(n, { png, model, review, costMicroUsd, unknownMicroUsd, via = 'server', source = 'ai', error = null }) {
    const reservation = state.ledger.reservation;
    let record = null;
    let path = null;
    if (png) {
      record = { id: newCandidateId(), createdAt: now(), model, review, hold: false, costMicroUsd, via, source };
      path = candidatePath(n, record.id);
      mkdir700(candidatesDir);
      writeFileAtomic(path, png);
    }
    try {
      const doomed = commit((s) => {
        const d = s.days[n];
        let files = [];
        if (record) files = addCandidateInto(s, n, record);
        d.lastError = error;
        d.status = d.published ? 'published' : record ? 'review' : 'failed';
        d.updatedAt = now();
        if (reservation) {
          settleInto(s, { day: n, microUsd: unknownMicroUsd ?? costMicroUsd, unknown: unknownMicroUsd != null, via, candidate: record?.id || null });
          s.ledger.reservation = null;
        }
        return files;
      });
      removeFiles(doomed);
    } catch (e) {
      if (path) removeFiles([path]);
      throw e;
    }
    return record;
  }

  // An admin upload or a placeholder: a candidate with no spend.
  function addCandidate(n, png, { model = '', review = 'passed', via = 'admin', source = 'upload', hold = false } = {}) {
    const record = { id: newCandidateId(), createdAt: now(), model, review, hold, costMicroUsd: 0, via, source };
    const path = candidatePath(n, record.id);
    mkdir700(candidatesDir);
    writeFileAtomic(path, png);
    try {
      removeFiles(commit((s) => addCandidateInto(s, n, record)));
    } catch (e) {
      removeFiles([path]);
      throw e;
    }
    return record;
  }

  function deleteCandidate(n, id) {
    const d = state.days[n];
    if (!d.candidates.some((c) => c.id === id)) throw Object.assign(new Error('no_candidate'), { code: 'no_candidate' });
    if (d.published?.candidate === id) throw Object.assign(new Error('published'), { code: 'published' });
    commit((s) => {
      const sd = s.days[n];
      sd.candidates = sd.candidates.filter((c) => c.id !== id);
      if (!sd.published) sd.status = waiting(sd).length ? 'review' : sd.lastError ? 'failed' : 'empty';
      sd.updatedAt = now();
    });
    removeFiles([candidatePath(n, id)]);
  }

  function readCandidate(n, id) {
    if (!CANDIDATE_RE.test(id) || !state.days[n]?.candidates.some((c) => c.id === id)) return null;
    try { return readFileSync(candidatePath(n, id)); } catch { return null; }
  }

  // ---- Publish / hide / words --------------------------------------------------------------
  // Writes the four files of the next revision, commits, then deletes the previous ones.
  async function publish(n, id, { title, idea } = {}) {
    const d = state.days[n];
    const record = d.candidates.find((c) => c.id === id);
    if (!record) throw Object.assign(new Error('no_candidate'), { code: 'no_candidate' });
    const png = readFileSync(candidatePath(n, id));
    const meta = await sharp(png, { limitInputPixels: MAX_PIXELS }).metadata();
    const flat = () => sharp(png, { limitInputPixels: MAX_PIXELS }).flatten({ background: '#ffffff' });
    const files = {
      'sheet.png': png,
      'page.png': await flat().png({ compressionLevel: 9, palette: true }).toBuffer(),
      'view.webp': await flat().resize({ width: 960, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer(),
      'thumb.webp': await flat().resize({ width: 480, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer(),
    };
    // Another publish may have finished while sharp was busy: number from the state now.
    const previousRev = state.days[n].rev;
    const hadPage = !!state.days[n].published;
    const rev = previousRev + 1;
    mkdir700(pagesDir);
    const written = [];
    try {
      for (const kind of FILE_KINDS) {
        const path = pagePath(n, rev, kind);
        writeFileAtomic(path, files[kind]);
        written.push(path);
      }
      commit((s) => {
        const sd = s.days[n];
        sd.rev = rev;
        sd.status = 'published';
        sd.source = record.source;
        sd.published = {
          candidate: id, width: meta.width, height: meta.height, at: now(),
          etags: Object.fromEntries(FILE_KINDS.map((kind) => [kind, sha16(files[kind])])),
        };
        if (title !== undefined) sd.title = title;
        if (idea !== undefined) sd.idea = idea;
        sd.lastError = null;
        sd.updatedAt = now();
      });
    } catch (e) {
      removeFiles(written);
      throw e;
    }
    if (hadPage) removeFiles(FILE_KINDS.map((kind) => pagePath(n, previousRev, kind)));
    return state.days[n];
  }

  function setHidden(n, hidden) {
    if (state.days[n].hidden === hidden) return;
    commit((s) => { s.days[n].hidden = hidden; s.days[n].updatedAt = now(); });
  }

  function patchDay(n, patch) {
    commit((s) => { Object.assign(s.days[n], patch, { updatedAt: now() }); });
  }

  function patchDays(patches) {
    if (!patches.length) return;
    commit((s) => { for (const [n, patch] of patches) Object.assign(s.days[n], patch, { updatedAt: now() }); });
  }

  // ---- Inbox import (D9, 4.6) -------------------------------------------------------------
  function validMeta(meta, n, id) {
    if (!exactKeys(meta, META_KEYS) || meta.v !== 1 || meta.day !== n || meta.candidate !== id) return false;
    if (!Number.isFinite(meta.createdAt) || !['ai', 'placeholder'].includes(meta.source)) return false;
    if (!modelOk(meta.model) || !modelOk(meta.secondReviewModel)) return false;
    if (!['passed', 'needs_review'].includes(meta.review) || typeof meta.hold !== 'boolean') return false;
    return microOk(meta.costMicroUsd) && typeof meta.costUnknown === 'boolean';
  }

  function validSpend(meta, id) {
    if (!exactKeys(meta, SPEND_KEYS) || meta.v !== 1 || meta.kind !== 'spend' || meta.candidate !== id) return false;
    if (!Number.isInteger(meta.day) || meta.day < 1 || meta.day > ADVENT_DAYS || !Number.isFinite(meta.createdAt)) return false;
    return modelOk(meta.model) && microOk(meta.costMicroUsd) && typeof meta.costUnknown === 'boolean'
      && typeof meta.code === 'string' && /^[a-z_]{1,40}$/.test(meta.code);
  }

  const regularFile = (path) => {
    try {
      const stat = lstatSync(path);
      return stat.isFile() ? stat : null;
    } catch {
      return null;
    }
  };

  async function validPng(path) {
    const stat = regularFile(path);
    if (!stat || stat.size > MAX_INBOX_PNG || stat.size < PNG_SIGNATURE.length) return null;
    const bytes = readFileSync(path);
    if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
    try {
      const meta = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata();
      if (meta.format !== 'png' || !meta.hasAlpha || Math.max(meta.width, meta.height) > 1536) return null;
      await sharp(bytes, { limitInputPixels: MAX_PIXELS }).raw().toBuffer(); // decodes all the way
      return bytes;
    } catch {
      return null;
    }
  }

  // File times are wall-clock times, so staleness uses the real clock (never the
  // test clock, which may be set days ahead of the files it is looking at).
  function dropIfStale(paths, newestMs) {
    if (Date.now() - newestMs < INBOX_STALE_MS) return false;
    for (const path of paths) {
      try {
        const stat = lstatSync(path);
        if (stat.isDirectory()) rmSync(path, { recursive: true, force: true });
        else unlinkSync(path);
      } catch { /* gone */ }
    }
    warn('[advent] dropped an invalid inbox file');
    return true;
  }

  let importing = null;
  // Imports every valid pair and spend record. Returns the days that gained a
  // candidate (the caller runs the publish rule for them). One run at a time.
  function importInbox({ placeholders = false } = {}) {
    if (!importing) importing = runImport(placeholders).finally(() => { importing = null; });
    return importing;
  }

  async function runImport(placeholders) {
    const gained = [];
    let names;
    try {
      names = readdirSync(inboxDir);
    } catch {
      return gained; // no inbox yet
    }
    const groups = new Map(); // candidate id -> { day, png, json }
    const spends = [];
    const strays = [];
    for (const name of names) {
      const pair = INBOX_PAIR_RE.exec(name);
      const spend = INBOX_SPEND_RE.exec(name);
      if (pair) {
        const g = groups.get(pair[2]) || { days: new Set(), png: null, json: null };
        g.days.add(Number(pair[1]));
        g[pair[3]] = join(inboxDir, name);
        groups.set(pair[2], g);
      } else if (spend) {
        spends.push({ id: spend[1], path: join(inboxDir, name) });
      } else {
        strays.push(join(inboxDir, name));
      }
    }
    const mtime = (path) => {
      try { return lstatSync(path).mtimeMs; } catch { return Date.now(); }
    };
    // Temp files the CLI is still writing, symlinks, folders and stray names: dropped after an hour.
    for (const path of strays) dropIfStale([path], mtime(path));

    for (const { id, path } of spends) {
      if (knownCandidate(id)) { removeFiles([path]); continue; }
      let meta = null;
      try { meta = regularFile(path) ? JSON.parse(readFileSync(path, 'utf8')) : null; } catch { meta = null; }
      if (!validSpend(meta, id)) { dropIfStale([path], mtime(path)); continue; }
      try {
        commit((s) => settleInto(s, {
          day: meta.day, microUsd: meta.costUnknown ? reserveMicroUsdFor(meta.model) : meta.costMicroUsd,
          unknown: meta.costUnknown, via: 'cli', candidate: id,
        }));
      } catch {
        continue; // the disk said no: try again next time
      }
      removeFiles([path]);
    }

    for (const [id, g] of groups) {
      const paths = [g.png, g.json].filter(Boolean);
      const newest = Math.max(...paths.map(mtime));
      if (knownCandidate(id)) { removeFiles(paths); continue; } // a crash between persist and delete
      if (g.days.size !== 1) { dropIfStale(paths, newest); continue; }
      const n = [...g.days][0];
      // A crash between the rename and the persist leaves the PNG in candidates/.
      const pngPath = g.png || (regularFile(candidatePath(n, id)) ? candidatePath(n, id) : null);
      if (!g.json || !pngPath) { dropIfStale(paths, newest); continue; }
      let meta = null;
      try { meta = regularFile(g.json) ? JSON.parse(readFileSync(g.json, 'utf8')) : null; } catch { meta = null; }
      if (!validMeta(meta, n, id) || (meta.source === 'placeholder' && !placeholders)) { dropIfStale(paths, newest); continue; }
      const bytes = await validPng(pngPath);
      if (!bytes) { dropIfStale([...paths, ...(pngPath === g.png ? [] : [pngPath])], newest); continue; }
      if (knownCandidate(id)) { removeFiles(paths); continue; } // imported meanwhile
      // D5 holds for CLI pages too: "passed" needs a second reviewer that really ran.
      const review = meta.review === 'passed' && meta.secondReviewModel !== '' && meta.source === 'ai' ? 'passed' : 'needs_review';
      const record = {
        id, createdAt: meta.createdAt, model: meta.model, review, hold: meta.hold,
        costMicroUsd: meta.costUnknown ? reserveMicroUsdFor(meta.model) : meta.costMicroUsd, via: 'cli', source: meta.source,
      };
      const target = candidatePath(n, id);
      try {
        mkdir700(candidatesDir);
        if (pngPath !== target) renameSync(pngPath, target);
        const doomed = commit((s) => {
          const files = addCandidateInto(s, n, record);
          const d = s.days[n];
          if (!d.published && d.status !== 'generating') d.status = 'review';
          settleInto(s, { day: n, microUsd: record.costMicroUsd, unknown: meta.costUnknown, via: 'cli', candidate: id });
          return files;
        });
        removeFiles(doomed);
      } catch {
        continue; // next run finds the PNG in candidates/ and the JSON still in the inbox
      }
      removeFiles([g.json]);
      gained.push({ day: n, candidate: record });
    }
    return gained;
  }

  return {
    root, inboxDir, get, day, waiting, publishedFile, candidatePath, readCandidate, knownCandidate,
    reservedMicroUsd, remainingMicroUsd, canReserve, reserve, finishAttempt, addCandidate, deleteCandidate,
    publish, setHidden, patchDay, patchDays, importInbox,
  };
}

// ---- Placeholder pages (tests and staging only, ADVENT_PLACEHOLDERS=on) --------------------
// A 1536 x 1024 outline: a wrapped canvas on an easel with a bow, "Day N" and
// "Placeholder page" (text may render without glyphs where there are no fonts;
// the outline alone is enough). Returned flattened on white, ready for the
// outline encoding.
export async function renderPlaceholderPage(day) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1536" height="1024" viewBox="0 0 1536 1024">
  <rect width="1536" height="1024" fill="#fff"/>
  <g fill="none" stroke="#000" stroke-width="10" stroke-linecap="round" stroke-linejoin="round">
    <path d="M560 980 L768 120 L976 980"/><path d="M768 120 L768 990"/>
    <rect x="468" y="260" width="600" height="400" rx="12"/>
    <path d="M768 260 V660 M468 460 H1068"/>
    <path d="M768 260 C700 170 610 200 650 250 C680 290 740 270 768 260 Z"/>
    <path d="M768 260 C836 170 926 200 886 250 C856 290 796 270 768 260 Z"/>
    <path d="M440 690 H1096"/>
    <circle cx="300" cy="200" r="60"/><circle cx="1240" cy="240" r="44"/><circle cx="1180" cy="820" r="70"/><circle cx="330" cy="800" r="52"/>
  </g>
  <text x="768" y="880" font-family="sans-serif" font-size="72" font-weight="700" text-anchor="middle" fill="none" stroke="#000" stroke-width="3">Day ${Number(day)}</text>
  <text x="768" y="950" font-family="sans-serif" font-size="40" text-anchor="middle" fill="#000">Placeholder page</text>
</svg>`;
  return sharp(Buffer.from(svg)).flatten({ background: '#ffffff' }).png().toBuffer();
}
