// Legal holds (chat spec D19, 4.7): a moderator preserves one report, outside account erasure, for as long as the
// law asks, and records the CyberTipline report number once a report was filed with NCMEC.
//
// One file per hold: DATA_DIR/.legal-holds/<reportId>.json (mode 0600, the folder 0700), written atomically. It holds
// a full copy of the report (so a later eviction, snapshot expiry or erasure of the live report changes nothing
// here), a copy of its evidence image (an evicted report deletes its evidence file) and the doodle images of its
// context lines.
//
// How long a hold lasts, by its reason:
//   cybertipline      30 days to record the CyberTipline number; once it is recorded, 365 days from then
//                     (18 U.S.C. 2258A(h)). A hold whose number was never recorded lapses after the 30 days and is
//                     flagged on the admin list until then.
//   law_enforcement   90 days, renewable (the usual length of a 2703(f) preservation request).
//   legal_claim       90 days, renewable.
// Recording a CyberTipline number on any hold keeps it at least 365 days from then.
//
// A daily sweep deletes expired holds. Account erasure never touches a hold: the erasure route only counts the holds
// that mention the account (countFor) and logs that count. Only adminGuard routes read holds.
//
// Construction does no I/O and starts no timer. Writes are synchronous (moderator actions, a handful a month); the
// sweep and the erasure count read with fs.promises.
import { createHash } from 'node:crypto';
import { promises as fsp, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;
export const LEGAL_HOLD_REASONS = Object.freeze(['cybertipline', 'law_enforcement', 'legal_claim']);
export const LEGAL_HOLD_MS = Object.freeze({
  cybertipline: 365 * DAY,
  awaitingNumber: 30 * DAY,
  law_enforcement: 90 * DAY,
  legal_claim: 90 * DAY,
});
const REPORT_ID = /^rep_[a-z0-9]{1,40}$/;
const HOLD_FILE = /^(rep_[a-z0-9]{1,40})\.json$/;
const EVIDENCE_FILE = /^rep_[a-z0-9]{1,40}\.(png|jpg)$/;
const CYBERTIPLINE_NUMBER = /^\d{1,20}$/;

export class LegalHoldError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

const clone = (value) => JSON.parse(JSON.stringify(value));

// The one-line summary the admin list shows (no report text, no names).
function summaryOf(hold, now) {
  const report = hold.report || {};
  const awaitingNumber = hold.reason === 'cybertipline' && !hold.cybertipline;
  return {
    id: hold.id,
    room: typeof report.room === 'string' ? report.room : null,
    kind: report.kind || 'room',
    reportTs: Number.isFinite(report.ts) ? report.ts : null,
    reason: hold.reason,
    heldAt: hold.heldAt,
    expiresAt: hold.expiresAt,
    cybertipline: hold.cybertipline || null,
    recordedAt: hold.recordedAt || null,
    renewedAt: hold.renewedAt || null,
    awaitingNumber,
    renewable: hold.reason !== 'cybertipline',
    expired: hold.expiresAt <= now,
    evidence: Boolean(hold.evidenceImage),
  };
}

// createLegalHolds(dataDir, { now, evidenceDir, doodleImage(id), accountKeys(profileId), authorKey(profileId), log })
//   evidenceDir   where report evidence images live (server.js EVIDENCE_DIR)
//   doodleImage   a context line's doodle image by its id, when the report did not snapshot it
//   accountKeys   the sender keys a report may carry for an account (`pb:<id>`)
//   authorKey     the hashed author key on context lines (server/chatPipeline.js chatAuthorKey)
export function createLegalHolds(dataDir, { now = Date.now, evidenceDir = null, doodleImage = null, accountKeys = (id) => [`pb:${id}`], authorKey = null, log = console } = {}) {
  const dir = join(dataDir, '.legal-holds');
  const fileOf = (id) => join(dir, `${id}.json`);

  function validId(id) {
    const value = String(id || '');
    if (!REPORT_ID.test(value)) throw new LegalHoldError(400, 'bad_id');
    return value;
  }

  function write(hold) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = fileOf(hold.id);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(hold), { mode: 0o600 });
      renameSync(tmp, file);
      chmodSync(file, 0o600);
    } catch {
      try { unlinkSync(tmp); } catch { /* no temporary file */ }
      throw new LegalHoldError(503, 'hold_write_failed');
    }
  }

  function read(id) {
    let text;
    try { text = readFileSync(fileOf(id), 'utf8'); } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw new LegalHoldError(503, 'hold_unreadable');
    }
    try {
      const hold = JSON.parse(text);
      if (hold?.v !== 1 || hold.id !== id) throw new Error('shape');
      return hold;
    } catch {
      throw new LegalHoldError(503, 'hold_unreadable');
    }
  }

  // A copy of the report's evidence image, or null (none, already dropped, or unreadable).
  function evidenceCopy(report) {
    const file = report?.evidence?.file;
    if (!evidenceDir || typeof file !== 'string' || !EVIDENCE_FILE.test(file)) return null;
    try {
      const bytes = readFileSync(join(evidenceDir, file));
      return {
        file,
        mime: file.endsWith('.png') ? 'image/png' : 'image/jpeg',
        sha256: createHash('sha256').update(bytes).digest('hex'),
        base64: bytes.toString('base64'),
      };
    } catch {
      return null;
    }
  }

  // preserve(report, reason) -> the hold's summary. 409 already_held while an earlier hold of it is in force.
  function preserve(report, reason) {
    if (!report || typeof report !== 'object') throw new LegalHoldError(404, 'no_report');
    const id = validId(report.id);
    if (!LEGAL_HOLD_REASONS.includes(reason)) throw new LegalHoldError(400, 'bad_reason');
    const t = now();
    const earlier = read(id);
    if (earlier && earlier.expiresAt > t) throw new LegalHoldError(409, 'already_held');
    const copy = clone(report);
    for (const line of Array.isArray(copy.chatContext) ? copy.chatContext : []) {
      if (line && line.doodle && !line.doodleImage && typeof doodleImage === 'function') {
        try { line.doodleImage = doodleImage(line.doodle) || null; } catch { line.doodleImage = null; }
      }
    }
    const hold = {
      v: 1,
      id,
      reason,
      heldAt: t,
      expiresAt: t + (reason === 'cybertipline' ? LEGAL_HOLD_MS.awaitingNumber : LEGAL_HOLD_MS[reason]),
      cybertipline: null,
      recordedAt: null,
      renewedAt: null,
      report: copy,
      evidenceImage: evidenceCopy(report),
    };
    write(hold);
    return summaryOf(hold, t);
  }

  // record(id, number): the CyberTipline report number (digits, up to 20). The hold then lasts 365 days from now.
  function record(id, number) {
    const key = validId(id);
    const value = typeof number === 'string' ? number.trim() : Number.isSafeInteger(number) ? String(number) : '';
    if (!CYBERTIPLINE_NUMBER.test(value)) throw new LegalHoldError(400, 'bad_number');
    const hold = read(key);
    const t = now();
    if (!hold || hold.expiresAt <= t) throw new LegalHoldError(404, 'no_hold');
    hold.cybertipline = value;
    hold.recordedAt = t;
    hold.expiresAt = Math.max(hold.expiresAt, t + LEGAL_HOLD_MS.cybertipline);
    write(hold);
    return summaryOf(hold, t);
  }

  // renew(id): another 90 days from now, for a law_enforcement or legal_claim hold.
  function renew(id) {
    const key = validId(id);
    const hold = read(key);
    const t = now();
    if (!hold || hold.expiresAt <= t) throw new LegalHoldError(404, 'no_hold');
    if (hold.reason === 'cybertipline') throw new LegalHoldError(409, 'not_renewable');
    hold.renewedAt = t;
    hold.expiresAt = Math.max(hold.expiresAt, t + LEGAL_HOLD_MS[hold.reason]);
    write(hold);
    return summaryOf(hold, t);
  }

  function ids() {
    let names;
    try { names = readdirSync(dir); } catch { return []; }
    return names.map((name) => HOLD_FILE.exec(name)?.[1]).filter(Boolean);
  }

  // Every hold's summary, newest first. An unreadable file is listed as such, never dropped silently.
  function list() {
    const t = now();
    const out = [];
    for (const id of ids()) {
      try {
        const hold = read(id);
        if (hold) out.push(summaryOf(hold, t));
      } catch {
        out.push({ id, unreadable: true });
      }
    }
    return out.sort((a, b) => (b.heldAt || 0) - (a.heldAt || 0));
  }

  // The whole hold, for the moderator who files the report (adminGuard only). The context lines' author key `k`
  // stays in the file (countFor reads it) but is never sent to a client, as /api/admin/reports strips it.
  function get(id) {
    const hold = read(validId(id));
    if (!hold) throw new LegalHoldError(404, 'no_hold');
    const report = hold.report && Array.isArray(hold.report.chatContext)
      ? { ...hold.report, chatContext: hold.report.chatContext.map((line) => { if (!line || typeof line !== 'object' || !('k' in line)) return line; const copy = { ...line }; delete copy.k; return copy; }) }
      : hold.report;
    return { ...hold, report, summary: summaryOf(hold, now()) };
  }

  const has = (id) => REPORT_ID.test(String(id || '')) && existsSync(fileOf(id));

  // Delete expired holds. An unreadable file is kept (and logged): a hold is never lost to a parsing bug.
  async function sweep() {
    let names;
    try { names = await fsp.readdir(dir); } catch { return 0; }
    const t = now();
    let removed = 0;
    for (const name of names) {
      const id = HOLD_FILE.exec(name)?.[1];
      if (!id) continue;
      try {
        const hold = JSON.parse(await fsp.readFile(fileOf(id), 'utf8'));
        if (hold?.v === 1 && Number.isFinite(hold.expiresAt) && hold.expiresAt <= t) {
          await fsp.unlink(fileOf(id));
          removed += 1;
        }
      } catch {
        log.warn?.(`[legal-holds] ${name} could not be read; it is kept`);
      }
    }
    if (removed) log.info?.(`[legal-holds] ${removed} expired hold(s) deleted`);
    return removed;
  }

  // How many holds mention an account (as the sender, a friend-message party, or the author of a context line).
  // Erasure logs this count and changes nothing.
  async function countFor(profileId) {
    if (!profileId) return 0;
    const keys = new Set(accountKeys(String(profileId)));
    const author = typeof authorKey === 'function' ? authorKey(String(profileId)) : null;
    let names;
    try { names = await fsp.readdir(dir); } catch { return 0; }
    let count = 0;
    for (const name of names) {
      if (!HOLD_FILE.test(name)) continue;
      try {
        const report = JSON.parse(await fsp.readFile(join(dir, name), 'utf8'))?.report || {};
        const parties = Array.isArray(report.dm?.parties) ? report.dm.parties : [];
        const lines = Array.isArray(report.chatContext) ? report.chatContext : [];
        if (keys.has(report.chat?.sender?.key) || parties.some((p) => keys.has(p?.key)) || (author && lines.some((l) => l?.k === author))) count += 1;
      } catch { /* an unreadable hold is not counted */ }
    }
    return count;
  }

  return { preserve, record, renew, list, get, has, sweep, countFor, dir };
}

// The admin routes. `findReport(id)` returns the live report or null. Registered after the global JSON parser.
export function registerLegalHolds(app, { holds, adminGuard, findReport, log = console }) {
  const fail = (res, err) => {
    if (err instanceof LegalHoldError) return res.status(err.status).json({ error: err.code });
    log.error?.('[legal-holds] request failed', err?.message || err);
    return res.status(503).json({ error: 'legal_holds_unavailable' });
  };
  const guard = (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    return adminGuard(req, res);
  };
  app.post('/api/admin/reports/:id/preserve', (req, res) => {
    if (!guard(req, res)) return undefined;
    try {
      const id = String(req.params.id || '');
      if (!REPORT_ID.test(id)) throw new LegalHoldError(400, 'bad_id');
      const report = findReport(id);
      if (!report) throw new LegalHoldError(404, 'no_report');
      const hold = holds.preserve(report, req.body?.reason);
      log.info?.(`[legal-holds] report ${id} preserved (${hold.reason})`);
      return res.status(201).json({ ok: true, hold });
    } catch (err) { return fail(res, err); }
  });
  app.get('/api/admin/legal-holds', (req, res) => {
    if (!guard(req, res)) return undefined;
    try { return res.json({ holds: holds.list() }); } catch (err) { return fail(res, err); }
  });
  app.get('/api/admin/legal-holds/:id', (req, res) => {
    if (!guard(req, res)) return undefined;
    try { return res.json({ hold: holds.get(req.params.id) }); } catch (err) { return fail(res, err); }
  });
  app.patch('/api/admin/legal-holds/:id', (req, res) => {
    if (!guard(req, res)) return undefined;
    try {
      const body = req.body || {};
      if (body.cybertipline !== undefined) return res.json({ ok: true, hold: holds.record(req.params.id, body.cybertipline) });
      if (body.renew === true) return res.json({ ok: true, hold: holds.renew(req.params.id) });
      throw new LegalHoldError(400, 'bad_request');
    } catch (err) { return fail(res, err); }
  });
}
