#!/usr/bin/env node
// Advent Calendar page generator (docs/specs/advent.md 5.6).
//
//   node scripts/advent-generate.mjs [--live] [--days 1-25|1,3,9-12] [--data-dir DIR] [--model ID]
//                                    [--budget-usd N] [--hold] [--placeholders] [--json]
//
// DRY RUN BY DEFAULT: validates the content file and prints, for each selected
// day, the exact image prompt, the reviewers and the reservation, then the
// total. A dry run replaces fetch with a function that throws before anything
// else is loaded, so it cannot make a network call.
//
// --live spends money: each selected day runs once through the same AI coloring
// pipeline as the server (prompt review, image, line-art check, two image
// reviews) with the day's art direction. A passing outline and its meta go to
// <data-dir>/advent/inbox/, which the running server imports on its next tick
// (it never writes the server's state.json). An attempt that reached the
// provider but produced no page leaves a spend record, so the server's ledger
// counts every dollar against the event's cap. It stops before an attempt that
// would pass the budget.
//
// In the container, run it AS THE node USER so the server can read the files:
//   docker compose exec -u node app node scripts/advent-generate.mjs --days 1-25
//   docker compose exec -u node app node scripts/advent-generate.mjs --days 1-25 --live
// Run --live only while the server's own generation is off (ADVENT_AI_ENABLED unset).
//
// The key comes only from OPENROUTER_API_KEY in the environment; it is never
// printed, and this script never reads .env or imports server.js.
// Imports only from server/, src/data/ and src/utils/ (the folders the runtime image has).

function parseArgs(argv) {
  const out = { live: false, days: null, dataDir: null, model: null, budgetUsd: null, hold: false, placeholders: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === '--live') out.live = true;
    else if (arg === '--hold') out.hold = true;
    else if (arg === '--placeholders') out.placeholders = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--days') out.days = value();
    else if (arg === '--data-dir') out.dataDir = value();
    else if (arg === '--model') out.model = value();
    else if (arg === '--budget-usd') out.budgetUsd = value();
    else if (arg === '--help' || arg === '-h') out.help = true;
    else throw new Error(`unknown option ${arg}`);
  }
  if (out.live && out.placeholders) throw new Error('--live and --placeholders do not go together');
  return out;
}

// '1-25', '1,3,9-12' -> sorted unique days, or throws.
function parseDays(text) {
  const days = new Set();
  for (const part of String(text).split(',')) {
    const match = /^\s*(\d{1,2})(?:\s*-\s*(\d{1,2}))?\s*$/.exec(part);
    if (!match) throw new Error(`bad --days part "${part}"`);
    const a = Number(match[1]);
    const b = match[2] === undefined ? a : Number(match[2]);
    if (a < 1 || b > 25 || a > b) throw new Error(`bad --days range "${part}"`);
    for (let d = a; d <= b; d++) days.add(d);
  }
  return [...days].sort((x, y) => x - y);
}

function budgetMicro(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const usd = Number(value);
  return Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 1_000_000) : fallback;
}

const dollars = (micro) => `$${(micro / 1_000_000).toFixed(4)}`;

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
if (args.help) {
  console.log('node scripts/advent-generate.mjs [--live] [--days 1-25] [--data-dir DIR] [--model ID] [--budget-usd N] [--hold] [--placeholders] [--json]');
  process.exit(0);
}
// No live flag: nothing may leave this machine. Done before any module is loaded.
if (!args.live) {
  globalThis.fetch = () => { throw new Error('advent-generate: a dry run makes no network request'); };
}

const { randomBytes } = await import('node:crypto');
const fs = await import('node:fs');
const { join, resolve } = await import('node:path');
const { ADVENT_DAYS, dayIso } = await import('../src/data/advent.js');
const { adventRequest, loadAdventContent } = await import('../server/adventPrompts.js');
const { DEFAULT_COLORING_MODEL, reserveMicroUsdFor, secondReviewModelFrom } = await import('../server/aiColoringModels.js');
const provider = await import('../server/aiColoringProvider.js');
const { renderPlaceholderPage } = await import('../server/adventStore.js');

const dataDir = resolve(args.dataDir || process.env.DATA_DIR || '.data');
const root = join(dataDir, 'advent');
const inbox = join(root, 'inbox');
const model = (args.model || process.env.ADVENT_MODEL || process.env.AI_COLORING_MODEL || DEFAULT_COLORING_MODEL).trim();
const secondReviewModel = secondReviewModelFrom(process.env.AI_COLORING_SECOND_REVIEW_MODEL);
const perAttempt = reserveMicroUsdFor(model);
const cap = budgetMicro(process.env.ADVENT_BUDGET_USD, 15_000_000);

const content = loadAdventContent();
if (!content.ok) {
  console.error(`advent-generate: the content file is invalid (${content.error})`);
  process.exit(1);
}

// The server's state, read only: published days and the money already spent.
let state = null;
try {
  state = JSON.parse(fs.readFileSync(join(root, 'state.json'), 'utf8'));
} catch {
  state = null;
}
const spent = Number.isSafeInteger(state?.ledger?.spentMicroUsd) ? state.ledger.spentMicroUsd : 0;
const reserved = Number.isSafeInteger(state?.ledger?.reservation?.microUsd) ? state.ledger.reservation.microUsd : 0;
// Money an earlier CLI run spent that the server has not imported yet (still in the inbox).
let pending = 0;
try {
  for (const name of fs.readdirSync(inbox)) {
    if (!/^(?:day-\d{2}\.c_[0-9a-f]{12}|spend\.c_[0-9a-f]{12})\.json$/.test(name)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(join(inbox, name), 'utf8'));
      pending += meta?.costUnknown === true ? reserveMicroUsdFor(String(meta.model || '')) : (Number.isSafeInteger(meta?.costMicroUsd) ? meta.costMicroUsd : 0);
    } catch { /* unreadable: the server drops it */ }
  }
} catch { /* no inbox yet */ }
const ledgerLeft = Math.max(0, cap - spent - reserved - pending);
const runLimit = args.budgetUsd === null ? ledgerLeft : Math.min(ledgerLeft, budgetMicro(args.budgetUsd, 0));
const published = (day) => Boolean(state?.days?.[day]?.published);

let days;
try {
  days = args.days ? parseDays(args.days) : Array.from({ length: ADVENT_DAYS }, (_, i) => i + 1).filter((d) => !published(d));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

function writeAtomic(path, data) {
  const temp = join(inbox, `.tmp-${randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, path);
}
const pad2 = (d) => String(d).padStart(2, '0');
const newId = () => 'c_' + randomBytes(6).toString('hex');

function dropCandidate(day, id, png, meta) {
  fs.mkdirSync(inbox, { recursive: true, mode: 0o700 });
  const base = join(inbox, `day-${pad2(day)}.${id}`);
  writeAtomic(`${base}.png`, png); // the PNG first: the server waits for its JSON
  writeAtomic(`${base}.json`, JSON.stringify({ v: 1, day, candidate: id, createdAt: Date.now(), ...meta }));
}

function dropSpend(day, costMicroUsd, costUnknown, code) {
  fs.mkdirSync(inbox, { recursive: true, mode: 0o700 });
  const id = newId();
  writeAtomic(join(inbox, `spend.${id}.json`), JSON.stringify({ v: 1, kind: 'spend', day, candidate: id, createdAt: Date.now(), model, costMicroUsd, costUnknown, code }));
}

const summary = { mode: args.live ? 'live' : args.placeholders ? 'placeholders' : 'dry-run', model, secondReviewModel, perAttemptMicroUsd: perAttempt, budgetLeftMicroUsd: runLimit, days: [] };
const say = (line) => { if (!args.json) console.log(line); };

if (!args.live && !args.placeholders) {
  // ---- Dry run ----
  for (const day of days) {
    const entry = content.days[day - 1];
    const { input, artDirection, reviewNote } = adventRequest(day, content);
    const prompt = provider.buildImagePrompt({ prompt: input.prompt, detail: input.detail }, artDirection);
    summary.days.push({ day, date: dayIso(day), style: entry.style, title: entry.title, prompt, reviewNote, reservationMicroUsd: perAttempt, published: published(day) });
    say(`day ${day} (${dayIso(day)}) ${entry.style}: ${entry.title}${published(day) ? ' [already published]' : ''}`);
    say(`  prompt: ${prompt}`);
    say(`  reviews: prompt + image by the shared reviewer, second image review: ${secondReviewModel || 'off (pages will wait for Approve)'}`);
    say(`  reviewer note (appended to the rules of every review of this page): ${reviewNote}`);
    say(`  reservation: ${dollars(perAttempt)}`);
  }
  const total = perAttempt * days.length;
  summary.totalReservationMicroUsd = total;
  say(`${days.length} day(s), model ${model}: at most ${dollars(total)} reserved; budget left ${dollars(runLimit)} of ${dollars(cap)}.`);
  say('Dry run: nothing was sent. Add --live to generate.');
  if (args.json) console.log(JSON.stringify(summary));
  process.exit(0);
}

if (args.placeholders) {
  // ---- Placeholders (staging/tests: the server imports them only with ADVENT_PLACEHOLDERS=on) ----
  for (const day of days) {
    const url = await provider.outlineDataUrl(await renderPlaceholderPage(day));
    const id = newId();
    dropCandidate(day, id, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'), {
      source: 'placeholder', model: '', secondReviewModel: '', review: 'needs_review', hold: args.hold, costMicroUsd: 0, costUnknown: false,
    });
    summary.days.push({ day, ok: true, candidate: id });
    say(`day ${day} placeholder ${id}`);
  }
  if (args.json) console.log(JSON.stringify(summary));
  process.exit(0);
}

// ---- Live ----
const apiKey = process.env.OPENROUTER_API_KEY?.trim();
if (!apiKey) {
  console.error('Set OPENROUTER_API_KEY');
  process.exit(1);
}
let runSpent = 0;
let failures = 0;
for (const day of days) {
  if (runSpent + perAttempt > runLimit) {
    say(`day ${day} skipped: the budget left (${dollars(runLimit - runSpent)}) cannot cover one attempt (${dollars(perAttempt)})`);
    summary.days.push({ day, ok: false, code: 'budget_exhausted' });
    failures++;
    continue;
  }
  const { input, artDirection, reviewNote } = adventRequest(day, content);
  let cost = 0;
  let unknown = false;
  let calls = 0;
  try {
    const outline = await provider.generateColoringPage(input, {
      apiKey, model, secondReviewModel, lineArtCheck: true, artDirection, reviewNote,
      onUsage: (micro) => { calls++; if (micro === null) unknown = true; else cost += micro; },
    });
    const id = newId();
    const charged = unknown ? perAttempt : cost;
    dropCandidate(day, id, Buffer.from(outline.slice(outline.indexOf(',') + 1), 'base64'), {
      source: 'ai', model, secondReviewModel, review: secondReviewModel ? 'passed' : 'needs_review', hold: args.hold,
      costMicroUsd: unknown ? 0 : cost, costUnknown: unknown,
    });
    runSpent += charged;
    summary.days.push({ day, ok: true, candidate: id, costMicroUsd: charged, costUnknown: unknown });
    say(`day ${day} ok ${id} ${dollars(charged)}${unknown ? ' (cost unknown: counted in full)' : ''}`);
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'provider_unavailable';
    failures++;
    if (calls > 0) {
      const charged = unknown ? perAttempt : cost;
      dropSpend(day, unknown ? 0 : cost, unknown, /^[a-z_]{1,40}$/.test(code) ? code : 'provider_unavailable');
      runSpent += charged;
    }
    summary.days.push({ day, ok: false, code });
    say(`day ${day} refused ${code}`);
  }
}
summary.runSpentMicroUsd = runSpent;
say(`spent about ${dollars(runSpent)} this run.`);
if (args.json) console.log(JSON.stringify(summary));
process.exit(failures ? 2 : 0);
