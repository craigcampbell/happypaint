// Email through Resend (https://resend.com) over its REST API with fetch: no SDK, no new dependency.
// docs/specs/email.md holds the decisions; docs/EMAIL_SETUP.md is the owner's setup guide.
//
// - Off unless EMAIL_ENABLED=true AND RESEND_API_KEY is set. Off means nothing is sent, nothing about accounts
//   is recorded, the welcome hook is never installed and every sending route answers 503 email_disabled. The
//   /admin card still reads (it says why email is off and shows any counts an earlier run left).
// - Welcome email: once per account (PocketBase user id), on the account's first sign-in the server sees
//   (server/pocketbaseAuth.js hands every freshly verified record to noteAccount). Only verified addresses,
//   only accounts created after email was first switched on AND within the last 48 hours: never a backlog.
// - Limits (Resend free plan: 100 a day, 3,000 a month; EMAIL_DAILY_LIMIT / EMAIL_MONTHLY_LIMIT): admin and test
//   sends stop at 95 %, welcome emails at 98 %; the last 2 % stays free for mail this log never sees (Resend's
//   dashboard, PocketBase mail if pointed at Resend). A quota refusal from Resend also stops sending until the
//   next UTC day or month. A send that ends unclear (a timeout or a 5xx: Resend may have sent it) counts toward
//   the limits as "uncertain" until a later send under the same Idempotency-Key settles it.
// - Every logical email carries an Idempotency-Key, so a retry after a timeout cannot send it twice. An admin or
//   test request id stands for one recipient and one message: the same id with anything else is refused.
// - Data under DATA_DIR/email/ (atomic writes, mode 0600): log.json (day and month counts by kind, the last
//   90 days / 500 sends with recipient, subject, Resend id and status, welcome marks for 7 days) and
//   accounts.json (accounts seen while email is on: id, address, name, created; dropped after 180 days without
//   a sign-in). Account deletion removes the account's rows from both (scrub). The API key is never written.
import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_ORIGIN, oneLine, renderAdminEmail, renderTestEmail, renderWelcomeEmail } from './emailTemplates.js';

export const RESEND_API = 'https://api.resend.com';
// Friendly mail (the welcome email) comes from hello@; serious mail (anything sent from /admin, the test email
// and future account notices) from admin@. Both must be at drawesome.art or a domain in EMAIL_SENDER_DOMAINS.
export const DEFAULT_FROM = 'Drawesome <hello@drawesome.art>';
export const DEFAULT_FROM_ADMIN = 'Drawesome <admin@drawesome.art>';
export const SENDER_DOMAIN = 'drawesome.art';
const DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
export const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
export const KINDS = ['welcome', 'admin', 'test'];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const SEND_RETENTION_MS = 90 * DAY;
export const SEND_CAP = 500;
const DAY_KEEP = 120;
const MONTH_KEEP = 24;
export const WELCOME_WINDOW_MS = 48 * HOUR;
// Longer than the 48 h window: once a mark is pruned the account is too old to be welcomed again anyway.
const WELCOME_MARK_KEEP_MS = 7 * DAY;
const WELCOME_MAX_ATTEMPTS = 3;
const WELCOME_RETRY_AFTER_MS = 10 * 60_000;
export const ACCOUNT_CAP = 5000;
export const ACCOUNT_IDLE_MS = 180 * DAY;
const ACCOUNT_TOUCH_MS = HOUR;
const STATUS_CACHE_MS = 5 * 60_000;
const RESTRICTED_RECHECK_MS = 6 * HOUR;
export const SAFETY_PERCENT = 2;
export const ADMIN_HEADROOM_PERCENT = 5;
const SUBJECT_MAX = 150;
const BODY_MAX = 5000;
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;
// Resend's 409s about the key itself: a request under it is still running, or one with a different body was
// made. Either way Resend holds a request under that key that may send, so the refusal is never definite.
const IDEMPOTENCY_CONFLICTS = new Set(['concurrent_idempotent_requests', 'invalid_idempotent_request']);
// A fetch that failed before any connection to Resend was made (refused, no such host, no route, connect timeout):
// nothing can have been sent, so it is a definite failure and never counts toward the limits.
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
export function failedBeforeConnect(error) {
  const cause = error?.cause;
  if (!cause || typeof cause !== 'object') return false;
  const list = Array.isArray(cause.errors) && cause.errors.length ? cause.errors : [cause];
  return list.every((e) => NOT_CONNECTED.has(e?.code));
}
const PROFILE_ID = /^[A-Za-z0-9_-]{1,40}$/;
// Account ids key plain objects: never a name that reaches the prototype.
const validProfileId = (id) => typeof id === 'string' && PROFILE_ID.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id);

const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });

function positiveInt(value, fallback) {
  const n = Number(String(value ?? '').trim());
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

// "Name <a@b.c>" or "a@b.c" -> the address, else ''. No control character anywhere (a line break would start a
// new header), and the display name holds nothing a mail header reads as structure (quotes, commas, colons,
// semicolons, @, backslashes or angle brackets), so it can never smuggle in a second address.
export function fromAddress(from) {
  const text = String(from || '').trim();
  if ([...text].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return '';
  const m = /^(?:[^<>",;:\\@]{1,80}\s)?<([^<>\s]+)>$/.exec(text);
  const address = m ? m[1] : text;
  return address.length <= 254 && EMAIL_PATTERN.test(address) ? address : '';
}

// drawesome.art plus any domains in EMAIL_SENDER_DOMAINS (comma separated, each verified in Resend).
export function senderDomains(value) {
  const extra = String(value || '').split(',').map((d) => d.trim().toLowerCase()).filter((d) => d.length <= 253 && DOMAIN.test(d));
  return [...new Set([SENDER_DOMAIN, ...extra])];
}

// A sender this server may use: a valid header whose address is at one of the allowed domains (exactly).
export function senderAllowed(from, domains = [SENDER_DOMAIN]) {
  const address = fromAddress(from);
  return Boolean(address) && domains.includes(address.slice(address.lastIndexOf('@') + 1).toLowerCase());
}

export function cleanAddress(value) {
  const address = typeof value === 'string' ? value.trim() : '';
  return address.length <= 254 && EMAIL_PATTERN.test(address) ? address : '';
}

// Where a send stops for each kind. limit 100 -> admin/test at 95, welcome at 98.
export function thresholds(limit) {
  const stop = Math.max(0, limit - Math.max(1, Math.ceil((limit * SAFETY_PERCENT) / 100)));
  const adminStop = Math.max(0, limit - Math.max(2, Math.ceil((limit * ADMIN_HEADROOM_PERCENT) / 100)));
  return { limit, stop, adminStop };
}

export function readEmailConfig(env = process.env) {
  const switchedOn = /^(1|true|yes|on)$/i.test(String(env.EMAIL_ENABLED || '').trim());
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  const from = String(env.EMAIL_FROM || '').trim() || DEFAULT_FROM;
  const fromAdmin = String(env.EMAIL_FROM_ADMIN || '').trim() || DEFAULT_FROM_ADMIN;
  const domains = senderDomains(env.EMAIL_SENDER_DOMAINS);
  const replyToRaw = String(env.EMAIL_REPLY_TO || '').trim() || String(env.CONTACT_EMAIL || '').trim();
  const replyTo = cleanAddress(replyToRaw);
  const contact = cleanAddress(String(env.CONTACT_EMAIL || ''));
  // A local mock of Resend, for tests only. Production always talks to the real API.
  const apiUrl = (env.NODE_ENV === 'test' && String(env.RESEND_API_URL || '').trim().replace(/\/+$/, '')) || RESEND_API;
  let reason = null;
  if (!switchedOn) reason = 'switched_off';
  else if (!apiKey) reason = 'missing_key';
  else if (/\s/.test(apiKey) || apiKey.length < 8) reason = 'bad_key';
  else if (!senderAllowed(from, domains)) reason = 'bad_from';
  else if (!senderAllowed(fromAdmin, domains)) reason = 'bad_from_admin';
  return {
    enabled: !reason,
    reason,
    apiKey,
    apiUrl,
    from,
    fromAdmin,
    senderDomains: domains,
    replyTo,
    replyToIgnored: Boolean(replyToRaw && !replyTo),
    testAddress: contact || replyTo,
    dailyLimit: positiveInt(env.EMAIL_DAILY_LIMIT, 100),
    monthlyLimit: positiveInt(env.EMAIL_MONTHLY_LIMIT, 3000),
  };
}

const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const monthKey = (t) => new Date(t).toISOString().slice(0, 7);
const emptyCounts = () => ({ welcome: 0, admin: 0, test: 0, failed: 0, held: 0, uncertain: 0 });
const sentOf = (c) => (c ? (c.welcome || 0) + (c.admin || 0) + (c.test || 0) : 0);
// What counts against the limits: every send Resend accepted plus every one that may have gone out.
const usedOf = (c) => sentOf(c) + (c?.uncertain || 0);

// What an admin or test request id stands for (recipient, and for a note its words), as 16 hex characters.
export function fingerprint(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

// PocketBase writes "2026-11-29 12:34:56.789Z".
export function parsePocketbaseDate(value) {
  if (typeof value !== 'string' || !value) return null;
  const at = Date.parse(value.trim().replace(' ', 'T'));
  return Number.isFinite(at) ? at : null;
}

function emptyLog() {
  return { version: 1, firstEnabledAt: null, days: {}, months: {}, sends: [], welcomed: {}, quota: { day: null, month: null }, statusAccess: 'unknown', statusCheckedAt: 0 };
}

function validCounts(c) {
  return c && typeof c === 'object' && ['welcome', 'admin', 'test', 'failed', 'uncertain'].every((k) => Number.isSafeInteger(c[k] ?? 0) && (c[k] ?? 0) >= 0);
}

function parseLog(raw) {
  const data = JSON.parse(raw);
  if (!data || data.version !== 1 || typeof data.days !== 'object' || typeof data.months !== 'object' || !Array.isArray(data.sends)
    || typeof data.welcomed !== 'object' || !Object.values(data.days).every(validCounts) || !Object.values(data.months).every(validCounts)) {
    throw new Error('invalid email log');
  }
  const log = { ...emptyLog(), ...data };
  log.quota = { day: data.quota?.day || null, month: data.quota?.month || null };
  log.sends = data.sends.filter((r) => r && typeof r.id === 'string' && KINDS.includes(r.kind) && Number.isFinite(r.at));
  return log;
}

function parseAccounts(raw) {
  const data = JSON.parse(raw);
  if (!data || data.version !== 1 || typeof data.accounts !== 'object' || !data.accounts) throw new Error('invalid email accounts');
  return data.accounts;
}

// options: dataDir, env, now, fetchImpl, log (console-like), accountsConfigured, origin,
// boardLimits() -> { free, pass } | null, signInProviders(token, profileId) -> string[] | null, and wait(ms)
// (the pause between retries; tests pass a short one).
export function createEmail({
  dataDir, env = process.env, now = Date.now, fetchImpl = (...args) => fetch(...args), log: logger = console,
  accountsConfigured = false, origin = DEFAULT_ORIGIN, boardLimits = () => null, signInProviders = async () => null,
  wait = sleep,
} = {}) {
  const cfg = readEmailConfig(env);
  const dir = join(dataDir, 'email');
  const logFile = join(dir, 'log.json');
  const accountsFile = join(dir, 'accounts.json');
  let state = null; // the parsed log, loaded on first use
  let accounts = null;
  let broken = null; // 'log' | 'accounts' when a file exists but cannot be read: sending stops
  let accountsTimer = null;
  let retryTimer = null;
  const reservations = new Set(); // sends on the wire, counted against the limits until they settle
  const inflight = new Set(); // account ids with a welcome on the wire
  const heldToday = new Set(); // `${day}|${id}`: a welcome held back by a limit, counted once a day
  const forgotten = new Set(); // deleted accounts: never recorded again by this process
  const inflightRequests = new Set(); // admin and test request ids on the wire

  function writeAtomic(file, value) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${file}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flush: true });
      renameSync(temp, file);
    } finally {
      try { unlinkSync(temp); } catch { /* the rename took it */ }
    }
  }

  function loadLog() {
    if (state) return state;
    try {
      state = parseLog(readFileSync(logFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        broken = 'log';
        logger.error?.('[email] the email log cannot be read: sending is stopped until it is fixed or removed');
        throw error;
      }
      state = emptyLog();
    }
    prune(state);
    return state;
  }

  function loadAccounts() {
    if (accounts) return accounts;
    try {
      accounts = parseAccounts(readFileSync(accountsFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        broken = broken || 'accounts';
        logger.error?.('[email] the email accounts file cannot be read');
        throw error;
      }
      accounts = {};
    }
    pruneAccounts();
    return accounts;
  }

  function prune(s) {
    const t = now();
    const days = Object.keys(s.days).sort();
    for (const key of days.slice(0, Math.max(0, days.length - DAY_KEEP))) delete s.days[key];
    const months = Object.keys(s.months).sort();
    for (const key of months.slice(0, Math.max(0, months.length - MONTH_KEEP))) delete s.months[key];
    s.sends = s.sends.filter((r) => t - r.at < SEND_RETENTION_MS).slice(0, SEND_CAP);
    for (const [id, mark] of Object.entries(s.welcomed)) {
      if (!mark || !Number.isFinite(mark.at) || t - mark.at > WELCOME_MARK_KEEP_MS) delete s.welcomed[id];
    }
  }

  function pruneAccounts() {
    const t = now();
    for (const [id, row] of Object.entries(accounts)) {
      if (!row || typeof row.email !== 'string' || !Number.isFinite(row.seenAt) || t - row.seenAt > ACCOUNT_IDLE_MS) delete accounts[id];
    }
    const ids = Object.keys(accounts);
    if (ids.length > ACCOUNT_CAP) {
      ids.sort((a, b) => accounts[a].seenAt - accounts[b].seenAt);
      for (const id of ids.slice(0, ids.length - ACCOUNT_CAP)) delete accounts[id];
    }
  }

  // Counts and sends must reach the disk; a failed write is retried, and the counts in memory still hold.
  function saveLog() {
    prune(state);
    try {
      writeAtomic(logFile, state);
      return true;
    } catch {
      logger.error?.('[email] could not write the email log; retrying in a minute');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { if (state) saveLog(); }, 60_000);
      retryTimer.unref?.();
      return false;
    }
  }

  function saveAccountsSoon() {
    if (accountsTimer) return;
    accountsTimer = setTimeout(() => {
      accountsTimer = null;
      try { pruneAccounts(); writeAtomic(accountsFile, { version: 1, accounts }); }
      catch { logger.error?.('[email] could not write the email accounts file'); }
    }, 2000);
    accountsTimer.unref?.();
  }

  // Email is switched on: remember when it first was (the welcome email never reaches older accounts).
  if (cfg.enabled) {
    try {
      loadLog();
      loadAccounts();
      if (!state.firstEnabledAt) {
        state.firstEnabledAt = now();
        saveLog();
      }
    } catch { /* broken is set; the card says so */ }
  }

  function bucket(s, day, month) {
    s.days[day] = { ...emptyCounts(), ...(s.days[day] || {}) };
    s.months[month] = { ...emptyCounts(), ...(s.months[month] || {}) };
    return [s.days[day], s.months[month]];
  }

  function usage() {
    const t = now();
    const day = dayKey(t);
    const month = monthKey(t);
    let pendingDay = 0;
    let pendingMonth = 0;
    for (const r of reservations) {
      if (r.day === day) pendingDay += 1;
      if (r.month === month) pendingMonth += 1;
    }
    const s = state || emptyLog();
    return { day, month, today: usedOf(s.days[day]) + pendingDay, thisMonth: usedOf(s.months[month]) + pendingMonth, pendingDay, pendingMonth };
  }

  // Why a send of this kind may not go now, or null.
  function blockedReason(kind) {
    if (!cfg.enabled) return cfg.reason || 'switched_off';
    if (broken) return 'log_unreadable';
    try { loadLog(); } catch { return 'log_unreadable'; }
    const u = usage();
    if (state.quota.day === u.day) return 'resend_daily_quota';
    if (state.quota.month === u.month) return 'resend_monthly_quota';
    const daily = thresholds(cfg.dailyLimit);
    const monthly = thresholds(cfg.monthlyLimit);
    const welcome = kind === 'welcome';
    if (u.today >= (welcome ? daily.stop : daily.adminStop)) return 'daily_limit';
    if (u.thisMonth >= (welcome ? monthly.stop : monthly.adminStop)) return 'monthly_limit';
    return null;
  }

  function scrubKey(text) {
    let out = oneLine(text, 200);
    if (cfg.apiKey) out = out.split(cfg.apiKey).join('[key]');
    return out.replace(/re_[A-Za-z0-9_]{6,}/g, '[key]');
  }

  // Friendly mail from EMAIL_FROM, everything else (admin, test, account notices) from EMAIL_FROM_ADMIN.
  const senderFor = (kind) => (kind === 'welcome' ? cfg.from : cfg.fromAdmin);

  // One POST /emails with up to three tries under the same Idempotency-Key. `definitive` says Resend
  // certainly did not send it (a 4xx answer other than a 409 about the key, or no connection at all), and only
  // when no earlier try of the three could have sent it; a timeout or 5xx is not.
  async function post({ to, subject, html, text, key, kind }) {
    const body = JSON.stringify({
      from: senderFor(kind), to: [to], subject, html, text,
      ...(cfg.replyTo ? { reply_to: cfg.replyTo } : {}),
      tags: [{ name: 'kind', value: kind }],
    });
    let last = { ok: false, error: 'network_error', definitive: false };
    let unclear = false; // an earlier try may have reached Resend
    const finish = (r) => ({ ...r, definitive: Boolean(r.definitive) && !unclear });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let res;
      try {
        res = await fetchImpl(`${cfg.apiUrl}/emails`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
          headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key, 'User-Agent': 'drawesome-server' },
          body,
        });
      } catch (error) {
        const notSent = failedBeforeConnect(error);
        last = { ok: false, error: notSent ? 'connect_failed' : 'network_error', definitive: notSent };
        if (!notSent) unclear = true;
        await wait(1000 * (attempt + 1));
        continue;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data && typeof data.id === 'string' && data.id) return { ok: true, id: data.id.slice(0, 80) };
      const name = typeof data?.name === 'string' ? data.name.replace(/[^a-z_]/gi, '').slice(0, 60) : '';
      const message = scrubKey(typeof data?.message === 'string' ? data.message : '');
      if (res.ok) return { ok: false, error: 'bad_response', definitive: false, message };
      if (name === 'daily_quota_exceeded' || name === 'monthly_quota_exceeded') return finish({ ok: false, error: name, definitive: true, message, quota: name });
      const retryable = res.status === 429 || res.status >= 500 || name === 'concurrent_idempotent_requests';
      last = { ok: false, error: name || `http_${res.status}`, definitive: res.status < 500 && !IDEMPOTENCY_CONFLICTS.has(name), message };
      if (!last.definitive) unclear = true;
      if (!retryable) return finish(last);
      const after = Number(res.headers.get('retry-after'));
      await wait(Number.isFinite(after) && after > 0 ? Math.min(5000, after * 1000) : 1000 * (attempt + 1));
    }
    return finish(last);
  }

  // A send that went through under a key settles the unclear tries made under the same key: Resend sent at most
  // one email for all of them, and that one is now counted as sent.
  function settleUncertain(s, key) {
    for (const r of s.sends) {
      if (r.key !== key || !r.uncertain) continue;
      r.uncertain = false;
      for (const c of [s.days[dayKey(r.at)], s.months[monthKey(r.at)]]) if (c && c.uncertain > 0) c.uncertain -= 1;
    }
  }

  // Send one logical email. Returns { ok, row, error, definitive }. Limits are checked and the slot is
  // reserved in the same synchronous step, so two sends at once cannot both take the last slot. `fp` and
  // `meta` (what an admin or test email was made from) are kept on the row so a retry sends the same email.
  async function deliver({ kind, to, subject, html, text, key, profileId = null, name = '', requestId = null, fp = null, meta = null }) {
    const blocked = blockedReason(kind);
    if (blocked) return { ok: false, error: blocked, blocked: true };
    const t = now();
    const reservation = { day: dayKey(t), month: monthKey(t) };
    reservations.add(reservation);
    let outcome;
    try {
      outcome = await post({ to, subject, html, text, key, kind });
    } finally {
      reservations.delete(reservation);
    }
    const s = loadLog();
    const [dayCounts, monthCounts] = bucket(s, reservation.day, reservation.month);
    const row = {
      id: randomUUID().replace(/-/g, '').slice(0, 20), kind, at: t, to, name: oneLine(name, 40), subject: oneLine(subject, 200),
      status: outcome.ok ? 'sent' : 'failed', resendId: outcome.ok ? outcome.id : null, profileId: profileId || null, requestId: requestId || null,
      key, ...(fp ? { fp } : {}), ...(meta ? { meta } : {}),
      ...(outcome.ok ? {} : { error: outcome.error, message: outcome.message || '', definitive: Boolean(outcome.definitive) }),
    };
    if (outcome.ok) {
      dayCounts[kind] += 1;
      monthCounts[kind] += 1;
      settleUncertain(s, key);
    } else {
      dayCounts.failed += 1;
      monthCounts.failed += 1;
      if (!outcome.definitive) {
        dayCounts.uncertain += 1;
        monthCounts.uncertain += 1;
        row.uncertain = true;
      }
      if (outcome.quota === 'daily_quota_exceeded') s.quota.day = reservation.day;
      if (outcome.quota === 'monthly_quota_exceeded') s.quota.month = reservation.month;
    }
    s.sends.unshift(row);
    saveLog();
    logger.log?.(`[email] ${kind} ${outcome.ok ? 'sent' : `failed (${outcome.error})`}`);
    return { ok: outcome.ok, row, error: outcome.ok ? null : outcome.error, definitive: outcome.definitive };
  }

  // ---- Accounts and the welcome email ----------------------------------------------------------------------

  function rememberAccount(id, { email, name, createdAt }) {
    const t = now();
    const prev = Object.hasOwn(accounts, id) ? accounts[id] : null;
    if (prev && prev.email === email && prev.name === name && t - prev.seenAt < ACCOUNT_TOUCH_MS) return;
    accounts[id] = { email, name, createdAt: createdAt || prev?.createdAt || null, firstSeenAt: prev?.firstSeenAt || t, seenAt: t };
    saveAccountsSoon();
  }

  // Called with every freshly verified PocketBase record (never on the deletion path). Never throws.
  async function noteAccount(rec, token, profile = {}) {
    try {
      if (!cfg.enabled || broken) return { skipped: 'disabled' };
      const id = validProfileId(rec?.id) ? rec.id : '';
      if (!id) return { skipped: 'no_id' };
      if (forgotten.has(id)) return { skipped: 'deleted' };
      const address = cleanAddress(rec.email);
      if (rec.verified !== true || !address) return { skipped: 'unverified' };
      loadLog();
      loadAccounts();
      const name = oneLine(profile.displayName || rec.name || rec.username || address.split('@')[0], 40);
      const createdAt = parsePocketbaseDate(rec.created);
      rememberAccount(id, { email: address, name, createdAt });
      return await maybeWelcome({ id, address, name, createdAt, token });
    } catch {
      logger.error?.('[email] welcome check failed');
      return { skipped: 'error' };
    }
  }

  async function maybeWelcome({ id, address, name, createdAt, token }) {
    const t = now();
    if (!createdAt) return { skipped: 'no_created' };
    if (!state.firstEnabledAt || createdAt < state.firstEnabledAt) return { skipped: 'before_enabled' };
    if (t - createdAt > WELCOME_WINDOW_MS) return { skipped: 'too_old' };
    const mark = Object.hasOwn(state.welcomed, id) ? state.welcomed[id] : null;
    if (mark?.status === 'sent') return { skipped: 'already' };
    if (mark && mark.attempts >= WELCOME_MAX_ATTEMPTS) return { skipped: 'gave_up' };
    if (mark && t - mark.at < WELCOME_RETRY_AFTER_MS) return { skipped: 'retry_later' };
    if (inflight.has(id)) return { skipped: 'in_flight' };
    const blocked = blockedReason('welcome');
    if (blocked) {
      const heldKey = `${dayKey(t)}|${id}`;
      if (!heldToday.has(heldKey) && (blocked === 'daily_limit' || blocked === 'monthly_limit' || blocked.startsWith('resend_'))) {
        heldToday.add(heldKey);
        if (heldToday.size > 5000) heldToday.clear();
        const [d, m] = bucket(state, dayKey(t), monthKey(t));
        d.held += 1;
        m.held += 1;
        saveLog();
      }
      return { skipped: blocked };
    }
    inflight.add(id);
    try {
      const seq = mark?.keySeq || 0;
      // A retry under the same key is built from what the first try was built from (address, name, sign-in
      // methods, board limits), so its body is the same: Resend answers 409 to a new body under an old key, and a
      // welcome it did send would then show as failed. A new key (after a definite refusal) builds afresh.
      let meta = mark?.meta && mark.meta.seq === seq && cleanAddress(mark.meta.to) ? mark.meta : null;
      if (!meta) {
        const providers = await Promise.resolve(signInProviders(token, id)).catch(() => null);
        meta = { seq, to: address, name, providers: Array.isArray(providers) ? providers.slice(0, 10).map((p) => oneLine(p, 30)) : null, boardLimits: safeBoardLimits() };
      }
      if (forgotten.has(id)) return { skipped: 'deleted' };
      const message = renderWelcomeEmail({
        name: meta.name, email: meta.to, providers: meta.providers, createdAt, accountId: id, boardLimits: meta.boardLimits, replyTo: cfg.replyTo, origin,
      });
      const result = await deliver({ kind: 'welcome', to: meta.to, ...message, key: `welcome-${id}-${seq}`, profileId: id, name: meta.name });
      if (result.blocked) return { skipped: result.error };
      if (forgotten.has(id)) {
        // Deleted while the email was on the wire: the row goes again.
        scrubRows(id, address);
        saveLog();
        return { sent: result.ok, deleted: true };
      }
      // The key moves on only after a definite refusal AND when no earlier try under it may have sent (`open`):
      // otherwise a new key could send a second welcome.
      const open = Boolean(mark?.open && mark.keySeq === seq) || (!result.ok && !result.definitive);
      const nextSeq = !result.ok && result.definitive && !open ? seq + 1 : seq;
      state.welcomed[id] = {
        status: result.ok ? 'sent' : 'failed',
        at: now(),
        attempts: (mark?.attempts || 0) + 1,
        keySeq: nextSeq,
        ...(!result.ok && nextSeq === seq ? { meta, ...(open ? { open: true } : {}) } : {}),
      };
      saveLog();
      return result.ok ? { sent: true, id: result.row.resendId } : { failed: result.error };
    } finally {
      inflight.delete(id);
    }
  }

  function safeBoardLimits() {
    try {
      const limits = boardLimits();
      return limits && Number(limits.free) > 0 ? { free: Number(limits.free), pass: Number(limits.pass) || 0 } : null;
    } catch {
      return null;
    }
  }

  // ---- Deletion -------------------------------------------------------------------------------------------

  function scrubRows(profileId, address) {
    const lower = address ? address.toLowerCase() : '';
    const before = state.sends.length;
    state.sends = state.sends.filter((r) => r.profileId !== profileId && !(lower && String(r.to || '').toLowerCase() === lower));
    delete state.welcomed[profileId];
    return before - state.sends.length;
  }

  // Remove everything that names this account: its sends, its welcome mark and its row in the known accounts.
  // Each file is cleared on its own, so a damaged log never keeps the account in the accounts file. Throws when
  // either file cannot be read or written, so the deletion answers 503 email_erasure_failed and is retried
  // (EMAIL_SETUP.md says how to fix or remove a damaged log).
  function scrub(profileId, address = '') {
    const pid = String(profileId || '');
    if (!pid) return { sends: 0, accounts: 0 };
    forgotten.add(pid);
    if (forgotten.size > 10_000) forgotten.clear();
    const lower = cleanAddress(address).toLowerCase();
    for (const key of [...heldToday]) if (key.endsWith(`|${pid}`)) heldToday.delete(key);
    let failure = null;
    let sends = 0;
    let removed = 0;
    // Written every time, not only when something changed: a retry after a failed write must reach the disk.
    try {
      loadLog();
      sends = scrubRows(pid, lower);
      writeAtomicIfPresent(logFile, state);
    } catch (error) {
      failure = error;
    }
    try {
      loadAccounts();
      for (const [id, row] of Object.entries(accounts)) {
        if (id === pid || (lower && String(row.email || '').toLowerCase() === lower)) {
          delete accounts[id];
          removed += 1;
        }
      }
      clearTimeout(accountsTimer);
      accountsTimer = null;
      writeAtomicIfPresent(accountsFile, { version: 1, accounts });
    } catch (error) {
      failure = failure || error;
    }
    if (failure) throw failure;
    return { sends, accounts: removed };
  }

  // A deployment that never switched email on has no folder: deletion must not create one.
  function writeAtomicIfPresent(file, value) {
    let exists = true;
    try { statSync(file); } catch (error) { if (error.code === 'ENOENT') exists = false; else throw error; }
    if (exists || cfg.enabled) writeAtomic(file, value);
  }

  // ---- Admin ----------------------------------------------------------------------------------------------

  function publicRow(r) {
    return {
      id: r.id, kind: r.kind, at: r.at, to: r.to, name: r.name || '', subject: r.subject, status: r.status,
      error: r.error || null, message: r.message || '', resendId: r.resendId || null, lastEvent: r.lastEvent || null, eventAt: r.eventAt || null,
      profileId: r.profileId || null, uncertain: Boolean(r.uncertain),
    };
  }

  function countsOut(c) {
    const v = { ...emptyCounts(), ...(c || {}) };
    return { sent: sentOf(v), used: usedOf(v), welcome: v.welcome, admin: v.admin, test: v.test, failed: v.failed, held: v.held, uncertain: v.uncertain };
  }

  function status() {
    let storage = 'ok';
    try { loadLog(); } catch { storage = 'unreadable'; }
    try { loadAccounts(); } catch { storage = 'unreadable'; }
    if (broken) storage = 'unreadable';
    const s = state || emptyLog();
    const u = usage();
    const t = now();
    const days = [];
    for (let i = 13; i >= 0; i -= 1) {
      const key = dayKey(t - i * DAY);
      days.push({ day: key, ...countsOut(s.days[key]) });
    }
    const months = Object.keys(s.months).sort().slice(-6).map((key) => ({ month: key, ...countsOut(s.months[key]) }));
    if (!months.find((m) => m.month === u.month)) months.push({ month: u.month, ...countsOut(null) });
    return {
      enabled: cfg.enabled && !broken,
      reason: broken ? 'log_unreadable' : cfg.reason,
      from: cfg.from,
      fromAdmin: cfg.fromAdmin,
      // Which sender each kind of email uses.
      senders: { welcome: senderFor('welcome'), admin: senderFor('admin'), test: senderFor('test') },
      replyTo: cfg.replyTo,
      replyToIgnored: cfg.replyToIgnored,
      testAddress: cfg.testAddress,
      accountsConfigured,
      welcome: { on: Boolean(cfg.enabled && !broken && accountsConfigured), since: s.firstEnabledAt || null, windowHours: WELCOME_WINDOW_MS / HOUR },
      limits: { daily: thresholds(cfg.dailyLimit), monthly: thresholds(cfg.monthlyLimit), safetyPercent: SAFETY_PERCENT, adminHeadroomPercent: ADMIN_HEADROOM_PERCENT },
      today: { day: u.day, ...countsOut(s.days[u.day]), pending: u.pendingDay },
      month: { month: u.month, ...countsOut(s.months[u.month]), pending: u.pendingMonth },
      blocked: { welcome: blockedReason('welcome'), admin: blockedReason('admin') },
      quota: { day: s.quota.day === u.day, month: s.quota.month === u.month },
      days,
      months,
      recent: s.sends.slice(0, 50).map(publicRow),
      failures: s.sends.filter((r) => r.status === 'failed').slice(0, 10).map(publicRow),
      accounts: accounts ? Object.keys(accounts).length : 0,
      statusAccess: s.statusAccess || 'unknown',
      storage,
      retention: { sendsDays: SEND_RETENTION_MS / DAY, sendsMax: SEND_CAP, accountIdleDays: ACCOUNT_IDLE_MS / DAY },
    };
  }

  function findAccounts(query) {
    try { loadAccounts(); loadLog(); } catch { return []; }
    const q = oneLine(query, 100).toLowerCase();
    return Object.entries(accounts)
      .filter(([, row]) => !q || row.email.toLowerCase().includes(q) || String(row.name || '').toLowerCase().includes(q))
      .sort((a, b) => b[1].seenAt - a[1].seenAt)
      .slice(0, 50)
      .map(([id, row]) => ({ id, email: row.email, name: row.name || '', createdAt: row.createdAt || null, seenAt: row.seenAt, welcomed: (Object.hasOwn(state.welcomed, id) && state.welcomed[id]?.status) || null }));
  }

  // Delivery status of the newest sends (GET /emails/{id} -> last_event), each cached for five minutes. A
  // sending-only key cannot read status (restricted_api_key): that is remembered and the card explains it.
  async function refreshStatuses(limit = 10) {
    if (!cfg.enabled || broken) return { error: 'email_disabled' };
    loadLog();
    const t = now();
    if (state.statusAccess === 'restricted' && t - state.statusCheckedAt < RESTRICTED_RECHECK_MS) return { restricted: true, checked: 0 };
    const rows = state.sends.filter((r) => r.resendId && (!r.eventAt || t - r.eventAt > STATUS_CACHE_MS)).slice(0, limit);
    let checked = 0;
    for (const row of rows) {
      if (checked) await wait(150); // Resend allows 10 requests a second, shared with sending
      let res;
      try {
        res = await fetchImpl(`${cfg.apiUrl}/emails/${encodeURIComponent(row.resendId)}`, {
          redirect: 'error', signal: AbortSignal.timeout(10_000),
          headers: { Authorization: `Bearer ${cfg.apiKey}`, 'User-Agent': 'drawesome-server' },
        });
      } catch { break; }
      const data = await res.json().catch(() => null);
      if (res.status === 401 || res.status === 403) {
        state.statusAccess = data?.name === 'restricted_api_key' ? 'restricted' : 'denied';
        state.statusCheckedAt = now();
        break;
      }
      if (!res.ok || !data) continue;
      row.lastEvent = typeof data.last_event === 'string' ? data.last_event.replace(/[^a-z_]/gi, '').slice(0, 30) : null;
      row.eventAt = now();
      state.statusAccess = 'ok';
      state.statusCheckedAt = row.eventAt;
      checked += 1;
    }
    saveLog();
    return { checked, restricted: state.statusAccess === 'restricted' };
  }

  function composeFor(body) {
    const subject = typeof body?.subject === 'string' ? oneLine(body.subject, 1000) : '';
    const text = typeof body?.body === 'string' ? body.body.replace(/\r\n?/g, '\n').trim() : '';
    if (!subject || subject.length > SUBJECT_MAX) return { error: 'invalid_subject' };
    if (!text || text.length > BODY_MAX) return { error: 'invalid_body' };
    let to = '';
    let profileId = null;
    let name = '';
    try { loadAccounts(); } catch { return { error: 'storage_unavailable' }; }
    if (typeof body?.profileId === 'string' && body.profileId) {
      const row = validProfileId(body.profileId) && Object.hasOwn(accounts, body.profileId) ? accounts[body.profileId] : null;
      if (!row) return { error: 'unknown_account' };
      to = row.email;
      profileId = body.profileId;
      name = row.name || '';
    } else {
      to = cleanAddress(body?.to);
      if (!to) return { error: 'invalid_to' };
      const match = Object.entries(accounts).find(([, row]) => row.email.toLowerCase() === to.toLowerCase());
      if (match) { profileId = match[0]; name = match[1].name || ''; }
    }
    return { to, profileId, name, subject, text };
  }

  // A request id seen before: refuse it for a different recipient or message (`changed`), answer with its send
  // if one went out, otherwise say which Idempotency-Key the next attempt uses and what the first attempt was
  // made from (`first`, so a retry sends the very same email: Resend answers 409 to a new body under an old
  // key). The key carries the fingerprint, so one key never stands for two emails, and changes only after
  // Resend definitely refused (it may remember a refused key); after a timeout it stays, so a send Resend did
  // make cannot happen twice. Three attempts per request id.
  function attemptFor(kind, requestId, fp) {
    const rows = state.sends.filter((r) => r.kind === kind && r.requestId === requestId);
    if (rows.some((r) => r.fp !== fp)) return { changed: true };
    const sent = rows.find((r) => r.status === 'sent');
    if (sent) return { sent };
    if (rows.length >= 3) return { exhausted: true };
    // Oldest first: each definite refusal moves the key on, unless a try under the current key may have sent.
    let refused = 0;
    let open = false;
    let first = null;
    for (const r of [...rows].reverse()) {
      if (r.definitive && !open) { refused += 1; first = null; }
      else { if (!r.definitive) open = true; first = first || r; }
    }
    return { key: `${kind}-${requestId}-${fp}${refused ? `-${refused}` : ''}`, first };
  }

  function registerRoutes(app, { adminGuard, rateOk }) {
    const json = express.json({ limit: '32kb' });
    app.use('/api/admin/email', (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      if (adminGuard(req, res)) next();
    });

    app.get('/api/admin/email', (_req, res) => res.json(status()));

    app.get('/api/admin/email/accounts', (req, res) => {
      res.json({ accounts: findAccounts(typeof req.query.q === 'string' ? req.query.q : '') });
    });

    // The branded email for the composer's preview. Works while email is off, so the look can be checked.
    app.post('/api/admin/email/preview', json, (req, res) => {
      const draft = composeFor(req.body);
      if (draft.error) return res.status(draft.error === 'storage_unavailable' ? 503 : 400).json({ error: draft.error });
      const message = renderAdminEmail({ subject: draft.subject, body: draft.text, name: draft.name, replyTo: cfg.replyTo, origin });
      return res.json({ to: draft.to, name: draft.name, profileId: draft.profileId, subject: message.subject, html: message.html, text: message.text });
    });

    app.post('/api/admin/email/send', json, async (req, res) => {
      const requestId = typeof req.body?.requestId === 'string' && REQUEST_ID.test(req.body.requestId) ? req.body.requestId : '';
      if (!requestId) return res.status(400).json({ error: 'invalid_request_id' });
      if (req.body?.confirm !== true) return res.status(400).json({ error: 'confirm_required' });
      const draft = composeFor(req.body);
      if (draft.error) return res.status(draft.error === 'storage_unavailable' ? 503 : 400).json({ error: draft.error });
      if (!cfg.enabled || broken) return res.status(503).json({ error: 'email_disabled', reason: broken ? 'log_unreadable' : cfg.reason });
      try { loadLog(); } catch { return res.status(503).json({ error: 'email_disabled', reason: 'log_unreadable' }); }
      // A double click or a retry of the same message: answer with the send already made.
      const fp = fingerprint([draft.to.toLowerCase(), draft.subject, draft.text]);
      const attempt = attemptFor('admin', requestId, fp);
      if (attempt.changed) return res.status(409).json({ error: 'request_changed' });
      if (attempt.sent) return res.json({ ok: true, duplicate: true, send: publicRow(attempt.sent) });
      if (attempt.exhausted) return res.status(429).json({ error: 'too_many_attempts' });
      if (inflightRequests.has(requestId)) return res.status(409).json({ error: 'in_progress' });
      const blocked = blockedReason('admin');
      if (blocked) return res.status(429).json({ error: 'over_limit', reason: blocked });
      if (!rateOk('email-admin-send', 20, HOUR)) return res.status(429).json({ error: 'rate_limited' });
      if (!rateOk(`email-admin-to:${draft.to.toLowerCase()}`, 3, DAY)) return res.status(429).json({ error: 'rate_limited_recipient' });
      inflightRequests.add(requestId);
      try {
        // A retry greets with the name the first attempt used, so its body is the same.
        const name = attempt.first ? attempt.first.name || '' : draft.name;
        const message = renderAdminEmail({ subject: draft.subject, body: draft.text, name, replyTo: cfg.replyTo, origin });
        const result = await deliver({ kind: 'admin', to: draft.to, ...message, key: attempt.key, profileId: draft.profileId, name, requestId, fp });
        if (result.blocked) return res.status(429).json({ error: 'over_limit', reason: result.error });
        return res.status(result.ok ? 200 : 502).json({ ok: result.ok, send: publicRow(result.row), ...(result.ok ? {} : { error: 'send_failed', reason: result.error }) });
      } finally {
        inflightRequests.delete(requestId);
      }
    });

    // "Send test email to me": to CONTACT_EMAIL (or the reply-to address) unless the admin types another.
    app.post('/api/admin/email/test', json, async (req, res) => {
      const requestId = typeof req.body?.requestId === 'string' && REQUEST_ID.test(req.body.requestId) ? req.body.requestId : '';
      if (!requestId) return res.status(400).json({ error: 'invalid_request_id' });
      const typed = typeof req.body?.to === 'string' && req.body.to.trim() ? cleanAddress(req.body.to) : null;
      if (typed === '') return res.status(400).json({ error: 'invalid_to' });
      const to = typed || cfg.testAddress;
      if (!to) return res.status(400).json({ error: 'no_test_address' });
      if (!cfg.enabled || broken) return res.status(503).json({ error: 'email_disabled', reason: broken ? 'log_unreadable' : cfg.reason });
      try { loadLog(); } catch { return res.status(503).json({ error: 'email_disabled', reason: 'log_unreadable' }); }
      const fp = fingerprint([to.toLowerCase()]);
      const attempt = attemptFor('test', requestId, fp);
      if (attempt.changed) return res.status(409).json({ error: 'request_changed' });
      if (attempt.sent) return res.json({ ok: true, duplicate: true, send: publicRow(attempt.sent) });
      if (attempt.exhausted) return res.status(429).json({ error: 'too_many_attempts' });
      if (inflightRequests.has(requestId)) return res.status(409).json({ error: 'in_progress' });
      const blocked = blockedReason('test');
      if (blocked) return res.status(429).json({ error: 'over_limit', reason: blocked });
      if (!rateOk('email-test', 5, HOUR)) return res.status(429).json({ error: 'rate_limited' });
      inflightRequests.add(requestId);
      try {
        // The sent time and usage line of the first attempt, so a retry is the very same email.
        const earlier = attempt.first?.meta;
        const u = usage();
        const meta = earlier && Number.isFinite(earlier.sentAt) && typeof earlier.usage === 'string'
          ? { sentAt: earlier.sentAt, usage: earlier.usage }
          : { sentAt: now(), usage: `${u.today} of ${cfg.dailyLimit} today, ${u.thisMonth} of ${cfg.monthlyLimit} this month` };
        const message = renderTestEmail({ from: senderFor('test'), welcomeFrom: senderFor('welcome'), replyTo: cfg.replyTo, sentAt: meta.sentAt, usage: meta.usage, origin });
        let profileId = null;
        try { loadAccounts(); profileId = Object.entries(accounts).find(([, row]) => row.email.toLowerCase() === to.toLowerCase())?.[0] || null; } catch { /* the row just has no account */ }
        const result = await deliver({ kind: 'test', to, ...message, key: attempt.key, profileId, requestId, fp, meta });
        if (result.blocked) return res.status(429).json({ error: 'over_limit', reason: result.error });
        return res.status(result.ok ? 200 : 502).json({ ok: result.ok, send: publicRow(result.row), ...(result.ok ? {} : { error: 'send_failed', reason: result.error }) });
      } finally {
        inflightRequests.delete(requestId);
      }
    });

    app.post('/api/admin/email/refresh-status', async (_req, res) => {
      if (!cfg.enabled || broken) return res.status(503).json({ error: 'email_disabled', reason: broken ? 'log_unreadable' : cfg.reason });
      if (!rateOk('email-status', 6, 60_000)) return res.status(429).json({ error: 'rate_limited' });
      const result = await refreshStatuses(10);
      return res.json({ ...result, status: status() });
    });

    app.use('/api/admin/email', (error, _req, res, next) => {
      if (res.headersSent) return next(error);
      if (error.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
      if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: 'invalid_request' });
      logger.error?.('[email] admin route failed');
      return res.status(500).json({ error: 'email_error' });
    });
  }

  return {
    enabled: cfg.enabled,
    reason: cfg.reason,
    config: () => ({ ...cfg, apiKey: cfg.apiKey ? '[set]' : '' }),
    noteAccount,
    scrub,
    status,
    findAccounts,
    refreshStatuses,
    registerRoutes,
    // Tests and the card: what a kind is blocked by right now.
    blockedReason,
    deliver,
  };
}
