/* eslint-env node */
/* global document, window, navigator, location, getComputedStyle, localStorage, history, Navigator */
// UI checks for Jam Pass gifts (docs/specs/gift.md 13.4).
//
//   npm run build
//   TMPDIR=<short folder> node scripts/gift-ui-verify.mjs [--shots <dir>] [part ...]
//
// Parts (all by default): buy, thanks, card, print, unwrap, note, motion, share, me, pass, home, faq, privacy, signin, ga, account,
// contrast, off, lockout (last: it locks the browser's address out of code checks for 15 minutes).
//
// A cloud build (VITE_PB_URL = an in-process mock account service with JWT-shaped tokens) in a scratch folder,
// served by this checkout's server.js with GIFT_PASS_ENABLED=true, a seeded gift store (codes made here, only their
// hashes on disk) and a seeded Jam Pass subscription. Every Stripe setting is empty: "gifts on sale" is simulated in
// the browser by answering /api/billing/config there, and the checkout and confirm calls are answered in the
// browser too. Every request to another host is answered in the browser (Google's tag gets an empty script) or
// aborted, so nothing leaves the machine. "gifts.test" is mapped to 127.0.0.1 in Chrome so the analytics rule (which
// skips localhost) is exercised. Screenshots go to --shots (default: a folder in the OS temp folder).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';

import { createGiftStore, giftPaymentKey, giftSessionKey } from '../server/giftStore.js';
import { formatGiftCode } from '../src/data/giftPass.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALL_PARTS = ['buy', 'thanks', 'card', 'print', 'unwrap', 'note', 'motion', 'share', 'me', 'pass', 'home', 'faq', 'privacy', 'signin', 'ga', 'account', 'contrast', 'off', 'lockout'];
const args = process.argv.slice(2);
let SHOTS = null;
const chosen = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--shots') SHOTS = resolve(args[++i] || '');
  else chosen.push(args[i]);
}
const unknown = chosen.filter((p) => !ALL_PARTS.includes(p));
if (unknown.length) {
  console.error(`usage: node scripts/gift-ui-verify.mjs [--shots <dir>] [${ALL_PARTS.join('|')} ...]`);
  process.exit(2);
}
if (!existsSync(join(ROOT, 'dist/index.html'))) {
  console.error('dist/index.html is missing: run npm run build first');
  process.exit(2);
}
const PARTS = new Set(chosen.length ? chosen : ALL_PARTS);
const TMP = mkdtempSync(join(tmpdir(), 'gift-ui-'));
if (!SHOTS) SHOTS = join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (label, ok, detail = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); };
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const KEY = randomBytes(32).toString('base64');
const DAY = 86400000;
const WIDTHS = [375, 768, 1280];
const GA_FLAG = 'ga-disable-G-9TG5C3N1YP';

// ---- Mock account service ------------------------------------------------------------------------------------
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (id) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ id, type: 'auth', collectionId: '_pb_users_auth_', exp: Math.floor(Date.now() / 1000) + 7200 })}.sig`;
const idOf = (token) => { try { return JSON.parse(Buffer.from(String(token).replace(/^Bearer\s+/i, '').split('.')[1], 'base64url').toString()).id; } catch { return null; } };
const userRecord = (id) => ({ id, collectionId: '_pb_users_auth_', collectionName: 'users', name: `Tester ${id}`, email: `${id}@example.test`, verified: true });
const sessionRecord = (id) => JSON.stringify({ token: jwt(id), record: userRecord(id) });
const pocketbase = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (req.method === 'POST' && req.url.startsWith('/api/collections/users/auth-refresh')) {
    const id = idOf(req.headers.authorization);
    return id ? json(200, { token: req.headers.authorization, record: userRecord(id) }) : json(401, {});
  }
  if (req.method === 'POST' && req.url.startsWith('/api/collections/users/auth-with-password')) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let identity = '';
      try { identity = JSON.parse(body).identity || ''; } catch { /* bad body */ }
      const id = /^([a-z0-9_]{1,30})@example\.test$/.exec(identity)?.[1];
      return id ? json(200, { token: jwt(id), record: userRecord(id) }) : json(400, { message: 'Failed to authenticate.' });
    });
    return undefined;
  }
  if (req.url.startsWith('/api/collections/users/auth-methods')) return json(200, { oauth2: { providers: [] }, password: { enabled: true } });
  return json(404, {});
});
await new Promise((r) => pocketbase.listen(0, '127.0.0.1', r));
const PB = `http://127.0.0.1:${pocketbase.address().port}`;

// ---- Cloud build -------------------------------------------------------------------------------------------
async function cloudRuntime() {
  const runtime = join(TMP, 'cloud');
  const envDir = join(TMP, 'cloud-env');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), `VITE_PB_URL=${PB}\n`);
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  console.log('building the cloud runtime ...');
  await build({
    configFile: false, root: ROOT, envDir, cacheDir: join(TMP, 'vite-cache'), publicDir: join(ROOT, 'public'), logLevel: 'error',
    plugins: [react()], define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] }, build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });
  return runtime;
}
const CLOUD = await cloudRuntime();

const servers = new Set();
async function startServer(env = {}, dataDir = mkdtempSync(join(TMP, 'data-'))) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: CLOUD, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir,
      ADMIN_KEY: 'gift-ui-admin', AUTO_CLOSE: 'off', PB_URL: PB, POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', ROOM_BOTS: 'off', TRUSTED_PROXY_HOSTS: '',
      FAMILY_TERMS_VERSION: 'gift-ui-terms', GIFT_CODE_KEY: KEY, ...env },
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 300 && !up; i += 1) {
    try { up = (await fetch(`${base}/healthz`)).ok; } catch { /* starting */ }
    if (!up) await sleep(80);
  }
  if (!up) { child.kill('SIGTERM'); throw new Error(`server did not start:\n${out.slice(-2000)}`); }
  const server = {
    base, port, dataDir, out: () => out,
    stop: async () => {
      servers.delete(server);
      if (child.exitCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await Promise.race([exited, sleep(8000)]);
    },
  };
  servers.add(server);
  return server;
}

// ---- Seed ---------------------------------------------------------------------------------------------------
const NOTE = { to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas, Maya! A whole year of painting together. Love you lots.' };
// Long notes (UX2-1): a realistic 190-character message, and 198 characters with 40-character names.
const LONG_NOTE = { to: 'Maya', from: 'Grandma Jo',
  message: 'Merry Christmas, Maya! I hope this whole year of Jam Pass brings you lots and lots of happy painting with your friends, your cousins and me. I cannot wait to see what you make. Love, Grandma' };
const LONGEST_NOTE = { to: 'Maximiliana Theodora Montgomery-Smithson', from: 'Grandma Josephine Bartholomew-Fitzgerald',
  message: 'Merry Christmas, Maya! I hope this whole year of Jam Pass brings you lots and lots of happy painting with your friends, your cousins and me. I cannot wait to see all you make. Love you lots, Grandma' };
const DATA = mkdtempSync(join(TMP, 'data-gifts-'));
const G = {};
{
  const store = createGiftStore(DATA, { codeKey: KEY });
  let n = 0;
  const mint = (name, buyer, plan, { live = true, note = null } = {}) => {
    n += 1;
    const { gift } = store.mint({ paymentKey: giftPaymentKey(`pi_ui_${n}`), sessionKey: giftSessionKey(`cs_ui_${n}`), plan, cents: plan === 'year' ? 1500 : 299, live, buyer, gate: {} });
    if (note) store.setNote(gift.id, buyer, note);
    G[name] = { id: gift.id, code: store.card(gift.id, buyer).code, paymentKey: giftPaymentKey(`pi_ui_${n}`) };
  };
  mint('card', 'grandma', 'year', { note: NOTE });
  for (const w of WIDTHS) mint(`run${w}`, 'grandma', w === 768 ? 'month' : 'year', { note: w === 375 ? { to: 'Maya', from: 'Grandma Jo', message: 'Happy holidays!' } : null });
  mint('redeemed', 'grandma', 'month', { note: { to: 'Leo', from: 'Aunt Bea', message: 'Have fun!' } });
  mint('void', 'grandma', 'year');
  mint('test', 'grandma', 'month', { live: false, note: { to: 'Sam', from: 'Dad', message: 'A test gift.' } });
  mint('saved', 'aunt', 'year', { note: { to: 'Sam', from: 'Aunt Bea', message: 'Enjoy!' } });
  mint('round', 'aunt', 'month', { note: { to: 'Kim', from: 'Pat', message: 'For you!' } });
  mint('acct', 'giver', 'month');
  mint('signin', 'aunt', 'month', { note: { to: 'Robin', from: 'Pat', message: 'Happy painting!' } });
  mint('nocode', 'grandma', 'year');
  mint('long', 'jo', 'year', { note: LONG_NOTE });
  mint('longest', 'jo', 'year', { note: LONGEST_NOTE });
  mint('longok', 'jo', 'month', { note: LONGEST_NOTE });
  store.redeem({ code: G.redeemed.code, profileId: 'cousin', coverage: { covers: false, endMs: null }, gate: {}, termsVersion: 'gift-ui-terms' });
  store.syncPayment(G.void.paymentKey, { refunded: 1500 });
  // A gift whose buyer copy was sealed under a key this server does not hold: the card cannot show it (C-CARD-17).
  const raw = JSON.parse(readFileSync(join(DATA, '.gift-pass.json'), 'utf8'));
  raw.gifts[G.nocode.id].codeBox = { ...raw.gifts[G.nocode.id].codeBox, kid: '00000000' };
  // Gift time ending in three days for "ending", running for "runner".
  const at = Date.now();
  raw.holders.ending = { runningFrom: at - 28 * DAY, runningMonths: 0, runningExtraMs: 31 * DAY, runningUntil: at + 3 * DAY, savedMonths: 0, savedMs: 0,
    savedSince: 0, allLive: true, gifts: 1, endedAt: 0, termsVersion: 'gift-ui-terms', adultConfirmedAt: at - 28 * DAY, updatedAt: at };
  writeFileSync(join(DATA, '.gift-pass.json'), JSON.stringify(raw), { mode: 0o600 });
  // A paying Jam Pass subscriber (the "saved" case) and one who will also hold gift time.
  const paidThrough = Math.floor((at + 20 * DAY) / 1000);
  const sub = (id) => ({ profileId: id, customerId: `cus_${id}`, subscriptionId: `sub_${id}`, status: 'active', priceId: 'price_test_monthly',
    quantity: 1, familyProductValid: true, currentPeriodEnd: paidThrough, paidThrough });
  writeFileSync(join(DATA, '.billing.json'), JSON.stringify({ version: 2, records: { subscriber: sub('subscriber') } }));
}

const ON_SALE = {
  configured: true, plans: { monthly: true, yearly: true }, display: { monthly: '$2.99/month', yearly: '$15/year' }, yearlySavingsPercent: 58,
  gifts: { enabled: true, redeemOnly: false, purchases: true, tax: false, plans: [
    { id: 'month', label: '1 month of Jam Pass', months: 1, display: '$2.99' },
    { id: 'year', label: '1 year of Jam Pass', months: 12, display: '$15.00' },
  ] },
};

const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP gifts.test 127.0.0.1'] });
async function open({ id, width = 375, height = 844, onSale = false, reducedMotion = 'reduce', base = null, share = null } = {}) {
  const mobile = width < 900;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, reducedMotion });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  if (id) await context.addInitScript((rec) => { localStorage.setItem('pocketbase_auth', rec); }, sessionRecord(id));
  if (share === 'stub') await context.addInitScript(() => { navigator.share = (data) => { window.__shared = data; return Promise.resolve(); }; });
  if (share === 'none') await context.addInitScript(() => { try { delete Navigator.prototype.share; } catch { /* absent */ } });
  // Record every pushState with the analytics flag as it was at that moment.
  await context.addInitScript((flag) => {
    window.__pushes = [];
    const push = history.pushState.bind(history);
    history.pushState = (state, title, url) => { window.__pushes.push({ url: String(url), flag: window[flag] === true }); return push(state, title, url); };
  }, GA_FLAG);
  const requests = [];
  await context.route((url) => !/^(127\.0\.0\.1|gifts\.test)$/.test(url.hostname), async (route) => {
    const url = route.request().url();
    requests.push(url);
    if (/googletagmanager\.com/.test(url)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '/* stub */' });
    if (/checkout\.stripe\.test/.test(url)) return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stripe test stub</title><h1>Stripe Checkout (stub)</h1>' });
    return route.abort();
  });
  if (onSale) {
    await context.route('**/api/billing/config', async (route) => {
      // route.fetch runs in Node, which does not know Chrome's gifts.test mapping.
      // A context closed mid-request disposes the response; nothing is left to answer then.
      try {
        const res = await route.fetch({ url: route.request().url().replace('//gifts.test:', '//127.0.0.1:') });
        const body = await res.json();
        await route.fulfill({ response: res, json: { ...body, ...ON_SALE } });
      } catch { /* closed */ }
    });
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => requests.push(r.url()));
  return { context, page, errors, requests, base };
}

async function shot(page, name) {
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}
async function layoutOk(page, label, width) {
  const m = await page.evaluate(() => {
    const root = document.documentElement;
    const small = [...document.querySelectorAll('.gift-main button, .gift-main a.gift-primary, .gift-main a.gift-secondary, .gift-main input[type=checkbox], .studio-gift .studio-link')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => {
        const r = (el.type === 'checkbox' ? el.closest('label') : el).getBoundingClientRect();
        return { text: (el.textContent || el.type || '').trim().slice(0, 30), h: Math.round(r.height) };
      })
      .filter((b) => b.h < 44);
    return { scroll: root.scrollWidth - window.innerWidth, small };
  });
  check(`${label} ${width}: no sideways scroll`, m.scroll <= 0, `overflow ${m.scroll}px`);
  if (width === 375) check(`${label} 375: buttons are at least 44px tall`, m.small.length === 0, JSON.stringify(m.small));
}
const textOf = (page) => page.evaluate(() => document.body.innerText);
// Pages in a PDF Chrome printed: each page object is "/Type /Page" (the page tree is "/Type /Pages").
const pdfPages = (buffer) => (buffer.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/g) || []).length;
// Tab (as a keyboard user) until the checkbox has focus; then what its label shows.
async function keyboardFocusRing(page) {
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.type === 'checkbox')) break;
  }
  return page.evaluate(() => {
    const box = document.activeElement;
    if (box?.type !== 'checkbox') return { focused: false };
    const label = box.closest('label');
    const ring = (el) => { const cs = getComputedStyle(el); return cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 ? `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}` : ''; };
    return { focused: true, focusVisible: box.matches(':focus-visible'), ring: ring(box) || (label ? ring(label) : '') };
  });
}
// innerText follows text-transform (the card's kicker is upper case), so the match ignores case.
const waitText = (page, re, timeout = 15000) => page.waitForFunction((source) => new RegExp(source, 'i').test(document.body.innerText), re.source, { timeout }).then(() => true, () => false);
// The card's whole note is on screen: nothing clipped in the message, the tag or the card, and at least 7:5 when wide.
const noteOnCard = (page, scope = '.gift-main') => page.evaluate((sel) => {
  const card = document.querySelector(`${sel} .gift-card`);
  const msg = card?.querySelector('.gift-card-message');
  if (!msg) return { ok: false, why: 'no message' };
  const tag = card.querySelector('.gift-card-tag');
  const [c, t, m] = [card, tag, msg].map((el) => el.getBoundingClientRect());
  const from = card.querySelector('.gift-card-from')?.getBoundingClientRect();
  const wide = card.parentElement.getBoundingClientRect().width >= 460;
  const parts = {
    msg: [msg.scrollHeight, msg.clientHeight], tag: [tag.scrollHeight, tag.clientHeight], card: [Math.round(c.width), Math.round(c.height)],
    inTag: m.bottom <= t.bottom + 0.5 && (!from || from.bottom <= t.bottom + 0.5), inCard: t.bottom <= c.bottom + 0.5 && t.top >= c.top - 0.5,
    ratio: !wide || c.height >= (c.width * 5) / 7 - 1.5,
  };
  return { ok: msg.scrollHeight <= msg.clientHeight + 1 && tag.scrollHeight <= tag.clientHeight + 1 && parts.inTag && parts.inCard && parts.ratio,
    text: msg.innerText, ...parts };
}, scope);

const gifts = await startServer({ GIFT_PASS_ENABLED: 'true' }, DATA);
const BASE = gifts.base;
const GA_BASE = `http://gifts.test:${gifts.port}`;

try {
  // ---- buy ------------------------------------------------------------------------------------------------
  if (PARTS.has('buy')) {
    for (const width of WIDTHS) {
      const { context, page, errors } = await open({ id: 'grandma', width, onSale: true });
      await page.goto(`${BASE}/gift/buy`);
      check(`buy ${width}: title and plans`, await waitText(page, /Give a Jam Pass/) && await waitText(page, /1 year of Jam Pass\s*\$15\.00/));
      await layoutOk(page, 'buy', width);
      await shot(page, `buy-${width}`);
      if (width === 375) {
        const button = page.getByRole('button', { name: 'Continue to secure checkout' });
        check('buy: the button waits for the adult box', await button.isDisabled());
        await page.getByRole('radio', { name: /1 month of Jam Pass/ }).check();
        check('buy: the preview follows the plan', await page.locator('.gift-buy-preview .gift-card-title').innerText() === '1 month of Jam Pass');
        let body = null;
        await page.route('**/api/gifts/checkout', async (route) => { body = route.request().postDataJSON(); await route.fulfill({ json: { url: 'https://checkout.stripe.test/c/pay/cs_test_ui' } }); });
        const ring = await keyboardFocusRing(page);
        check('buy: the adult box shows a focus ring from the keyboard', ring.focused && ring.focusVisible && ring.ring, JSON.stringify(ring));
        if (ring.focused) await shot(page, 'buy-375-checkbox-focused');
        check('buy: without AI coloring the lede promises no coloring pages', !/coloring pages/.test(await page.locator('.gift-lead').innerText()));
        await page.getByLabel('I am an adult and authorize this purchase.').check();
        await shot(page, 'buy-375-ready');
        await button.click();
        await page.waitForURL(/checkout\.stripe\.test/, { timeout: 10000 }).catch(() => {});
        check('buy: checkout gets the plan, the adult box and the terms version', body?.plan === 'month' && body.adultConfirmed === true && body.termsVersion === 'gift-ui-terms', JSON.stringify(body));
        check('buy: the browser goes to Stripe', /checkout\.stripe\.test/.test(page.url()));
      }
      check(`buy ${width}: no page errors`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
    const out = await open({ width: 375, onSale: true });
    await out.page.goto(`${BASE}/gift/buy?plan=month&checkout=canceled`);
    check('buy signed out: sign-in button and the canceled note', await waitText(out.page, /Create an account or sign in/) && await waitText(out.page, /Nothing was charged/));
    await shot(out.page, 'buy-375-signed-out');
    await out.page.getByRole('button', { name: 'Create an account or sign in' }).click();
    await out.page.waitForURL(/\/signup\?return=/);
    check('buy signed out: sign-in returns to the buy page with the plan', new URL(out.page.url()).searchParams.get('return') === '/gift/buy?plan=month');
    await out.context.close();
    const closed = await open({ id: 'grandma', width: 375 });
    await closed.page.goto(`${BASE}/gift/buy`);
    check('buy: not on sale, the button says so', await waitText(closed.page, /Gifts opening soon/));
    await closed.context.close();
  }

  // ---- thanks ---------------------------------------------------------------------------------------------
  if (PARTS.has('thanks')) {
    const { context, page } = await open({ id: 'grandma', width: 375 });
    await page.route('**/api/gifts/checkout/confirm', (route) => route.fulfill({ status: 409, json: { error: 'payment_pending' } }));
    await page.goto(`${BASE}/gift/thanks?session_id=cs_test_aaaaaaaaaaaaaaaa`);
    check('thanks: wrapping state', await waitText(page, /Wrapping your gift/) && await waitText(page, /Stripe is confirming your payment/));
    await sleep(500);
    await shot(page, 'thanks-375');
    await page.unroute('**/api/gifts/checkout/confirm');
    await page.route('**/api/gifts/checkout/confirm', (route) => route.fulfill({ json: { giftId: G.card.id, test: false } }));
    await page.reload();
    await page.waitForURL(new RegExp(`/gifts/${G.card.id}\\?new=1$`), { timeout: 10000 }).catch(() => {});
    check('thanks: a confirmed gift opens its card in place', await waitText(page, /Your gift is ready/));
    const back = await page.evaluate(() => history.length);
    check('thanks: the card replaced the wrapping page in history', back <= 3, `history ${back}`);
    await context.close();
  }

  // ---- card -----------------------------------------------------------------------------------------------
  if (PARTS.has('card')) {
    for (const width of WIDTHS) {
      const { context, page, errors } = await open({ id: 'grandma', width, share: 'none' });
      await page.goto(`${BASE}/gifts/${G.card.id}`);
      check(`card ${width}: code, link and note`, await waitText(page, /Waiting to be unwrapped/) && await waitText(page, /A gift for Maya/));
      const code = await page.locator('#gift-code-text').inputValue();
      check(`card ${width}: the code shown is the gift's`, code === formatGiftCode(G.card.code));
      check(`card ${width}: the address carries no code`, !page.url().includes(G.card.code) && !page.url().includes(code));
      await layoutOk(page, 'card', width);
      await shot(page, `card-${width}`);
      if (width === 375) {
        check('card: Share is hidden where the device has no share sheet', await page.getByRole('button', { name: 'Share' }).count() === 0);
        await page.getByRole('button', { name: 'Copy code' }).click();
        check('card: copy says Copied.', await waitText(page, /Copied\./));
        check('card: the clipboard holds the code', (await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))) === code);
        await page.fill('#gift-note-message', 'Call me at 555-123-4567');
        await page.getByRole('button', { name: 'Save note' }).click();
        check('card: a phone number in the note is refused', await waitText(page, /Please take out contact details/));
        await shot(page, 'card-375-note-refused');
        await page.fill('#gift-note-message', NOTE.message);
        await page.getByRole('button', { name: 'Save note' }).click();
        check('card: a kind note is saved', await waitText(page, /Note saved\./));
      }
      check(`card ${width}: no page errors`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
    for (const [name, re] of [['redeemed', /Unwrapped on/], ['void', /Canceled: refunded/], ['test', /Test gift/], ['nocode', /We can’t show this code right now/]]) {
      const { context, page } = await open({ id: 'grandma', width: 375 });
      await page.goto(`${BASE}/gifts/${G[name].id}`);
      check(`card ${name}: ${re.source}`, await waitText(page, re));
      if (name !== 'test') check(`card ${name}: no code on the page`, (await textOf(page)).includes(formatGiftCode(G[name].code)) === false);
      if (name === 'nocode') {
        // UX2-6: "contact us" and the terms' "our contact page" both open /contact.
        check('card nocode: “contact us” is a link to the contact page', await page.locator('.gift-note-line a[href="/contact"]').innerText().catch(() => '') === 'contact us');
        check('card nocode: the terms link to the contact page', await page.locator('.gift-fine a[href="/contact"]').innerText().catch(() => '') === 'our contact page');
        await page.locator('.gift-note-line a[href="/contact"]').click({ timeout: 5000 }).catch(() => {});
        await page.waitForURL(/\/contact$/, { timeout: 10000 }).catch(() => {});
        check('card nocode: the link opens /contact', new URL(page.url()).pathname === '/contact', page.url());
      }
      await shot(page, `card-375-${name}`);
      await context.close();
    }
    const stranger = await open({ id: 'stranger', width: 375 });
    await stranger.page.goto(`${BASE}/gifts/${G.card.id}`);
    check('card: another account sees “couldn’t find”', await waitText(stranger.page, /couldn’t find that gift on this account/));
    await stranger.context.close();
  }

  // ---- print ----------------------------------------------------------------------------------------------
  if (PARTS.has('print')) {
    const { context, page } = await open({ id: 'grandma', width: 1280, height: 900 });
    await page.goto(`${BASE}/gifts/${G.card.id}`);
    await waitText(page, /Waiting to be unwrapped/);
    await page.emulateMedia({ media: 'print' });
    const m = await page.evaluate(() => {
      const visible = (sel) => [...document.querySelectorAll(sel)].some((el) => getComputedStyle(el).display !== 'none' && el.getClientRects().length);
      const card = document.querySelector('.gift-print-area .gift-card');
      return {
        area: visible('.gift-print-area'), nav: visible('.site-nav, nav'), main: visible('.gift-main'), footer: visible('footer'),
        width: card ? Math.round(card.getBoundingClientRect().width) : 0, height: card ? Math.round(card.getBoundingClientRect().height) : 0,
        text: document.querySelector('.gift-print-area')?.innerText || '',
      };
    });
    check('print: only the print area shows', m.area && !m.nav && !m.main && !m.footer, JSON.stringify({ ...m, text: undefined }));
    // UX2-3: with "Background graphics" on, nothing grey prints under the card.
    const htmlGround = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    check('print: the page ground is white in print', htmlGround === 'rgb(255, 255, 255)', htmlGround);
    check('print: the card is 7 in wide and 5 in tall', Math.abs(m.width - 672) <= 2 && Math.abs(m.height - 480) <= 3, `${m.width} x ${m.height}`);
    check('print: the unwrap line, the code and the short terms', /drawesome\.art\/gift and enter this code/.test(m.text) && m.text.includes(formatGiftCode(G.card.code)) && /No cash value/.test(m.text));
    await page.screenshot({ path: join(SHOTS, 'print-preview.png'), fullPage: true });
    await page.pdf({ path: join(SHOTS, 'print-preview.pdf'), format: 'Letter', printBackground: true });
    await context.close();
    // One sheet of paper, at phone and desktop width, A4 and Letter, with and without backgrounds (UX1-PRINT-2PAGES).
    for (const width of [375, 1280]) {
      const run = await open({ id: 'grandma', width, height: width === 375 ? 667 : 800 });
      await run.page.goto(`${BASE}/gifts/${G.card.id}`);
      await waitText(run.page, /Waiting to be unwrapped/);
      const counts = [];
      for (const format of ['A4', 'Letter']) {
        for (const printBackground of [true, false]) {
          const pdf = await run.page.pdf({ format, printBackground });
          counts.push(`${format}${printBackground ? '+bg' : ''}:${pdfPages(pdf)}`);
        }
      }
      check(`print ${width}: the buyer card prints on one page`, counts.every((c) => c.endsWith(':1')), counts.join(' '));
      await run.context.close();
    }
    // The recipient's card before unwrapping, and a card with the longest note: one white sheet each.
    for (const [label, id, path, width] of [['recipient', null, `/gift#${formatGiftCode(G.card.code)}`, 375], ['longest note', 'jo', `/gifts/${G.longest.id}`, 768]]) {
      const run = await open({ id, width });
      await run.page.goto(BASE + path);
      await waitText(run.page, label === 'recipient' ? /Someone sent you a gift!/ : /Waiting to be unwrapped/);
      const counts = [];
      for (const format of ['A4', 'Letter']) counts.push(`${format}:${pdfPages(await run.page.pdf({ format, printBackground: true }))}`);
      check(`print ${label}: one page with backgrounds on`, counts.every((c) => c.endsWith(':1')), counts.join(' '));
      const pdfPath = join(SHOTS, `print-${label.replace(/\s/g, '-')}-Letter-bg.pdf`);
      await run.page.pdf({ path: pdfPath, format: 'Letter', printBackground: true });
      await run.page.emulateMedia({ media: 'print' });
      const ground = await run.page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
      check(`print ${label}: the page ground is white in print`, ground === 'rgb(255, 255, 255)', ground);
      if (label === 'longest note') {
        const fit = await noteOnCard(run.page, '.gift-print-area');
        check('print longest note: the whole note is on the printed card', fit.ok && /Love you lots, Grandma/.test(fit.text), JSON.stringify({ ...fit, text: fit.text?.slice(-40) }));
      }
      await run.context.close();
    }
  }

  // ---- unwrap ---------------------------------------------------------------------------------------------
  if (PARTS.has('unwrap')) {
    for (const width of WIDTHS) {
      const { context, page } = await open({ width });
      await page.goto(`${BASE}/gift`);
      check(`unwrap ${width}: the code box`, await waitText(page, /Unwrap a gift/) && await page.locator('#gift-code-input').count() === 1);
      const attrs = await page.locator('#gift-code-input').evaluate((el) => [el.autocomplete, el.getAttribute('autocapitalize'), el.spellcheck, el.inputMode].join(','));
      if (width === 375) check('unwrap: code box attributes', attrs === 'off,characters,false,text', attrs);
      await layoutOk(page, 'unwrap', width);
      await shot(page, `unwrap-${width}-empty`);
      await context.close();
    }
    // Signed out with a link.
    {
      const { context, page } = await open({ width: 375 });
      await page.goto(`${BASE}/gift#${formatGiftCode(G.card.code)}`);
      check('unwrap signed out: the card, the note and the grown-up line', await waitText(page, /Someone sent you a gift!/) && await waitText(page, /Merry Christmas, Maya/) && await waitText(page, /If you’re a kid, ask a grown-up/));
      check('unwrap signed out: no code on the card', (await page.locator('.gift-main .gift-card').innerText()).includes(formatGiftCode(G.card.code)) === false);
      await layoutOk(page, 'unwrap-signed-out', 375);
      await shot(page, 'unwrap-375-signed-out');
      await context.close();
    }
    // Signed in, success running (first and stacked), at each width.
    const recipients = { 375: 'maya', 768: 'maya', 1280: 'leo' };
    for (const width of WIDTHS) {
      const { context, page, errors } = await open({ id: recipients[width], width });
      await page.goto(`${BASE}/gift#${formatGiftCode(G[`run${width}`].code)}`);
      check(`unwrap ${width}: signed in, the adult box`, await waitText(page, /I am an adult, and this Jam Pass is for my account/));
      await layoutOk(page, 'unwrap-signed-in', width);
      await shot(page, `unwrap-${width}-signed-in`);
      if (width === 375) {
        const ring = await keyboardFocusRing(page);
        check('unwrap: the adult box shows a focus ring from the keyboard', ring.focused && ring.focusVisible && ring.ring, JSON.stringify(ring));
      }
      await page.getByLabel('I am an adult, and this Jam Pass is for my account.').check();
      await page.getByRole('button', { name: 'Unwrap my Jam Pass' }).click();
      const ok = await waitText(page, /Your Jam Pass is on!/);
      check(`unwrap ${width}: success`, ok);
      check(`unwrap ${width}: the code left the address bar`, await page.evaluate(() => location.hash === '' && location.pathname === '/gift'));
      check(`unwrap ${width}: focus is on the result heading`, await page.evaluate(() => document.activeElement?.id === 'gift-result-title'));
      if (width === 768) check('unwrap 768: a second gift stacks', await waitText(page, /Added to your Jam Pass\. It now lasts until/));
      else check(`unwrap ${width}: lasts until a date`, await waitText(page, /It lasts until .* nothing is charged/));
      await layoutOk(page, 'unwrap-success', width);
      await shot(page, `unwrap-${width}-success`);
      if (width === 1280) {
        // Print this card after unwrapping: a keepsake on one page, with no unwrap instructions (UX1-PRINT-AFTER-UNWRAP-COPY).
        const printed = await page.locator('.gift-print-area').evaluate((el) => el.textContent);
        check('unwrap: the keepsake print has no unwrap instructions', !/Unwraps on a grown-up/.test(printed) && /unwrapped on/i.test(printed), printed.slice(-120));
        const pages = pdfPages(await page.pdf({ format: 'Letter', printBackground: true }));
        check('unwrap: the keepsake prints on one page', pages === 1, `${pages} pages`);
      }
      check(`unwrap ${width}: no page errors`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
    // Saved behind a subscription.
    {
      const { context, page } = await open({ id: 'subscriber', width: 375 });
      await page.goto(`${BASE}/gift#${G.saved.code}`);
      await waitText(page, /I am an adult/);
      await page.getByLabel('I am an adult, and this Jam Pass is for my account.').check();
      await page.getByRole('button', { name: 'Unwrap my Jam Pass' }).click();
      check('unwrap saved: the gift waits for the subscription', await waitText(page, /Your gift is saved/) && await waitText(page, /1 year of gift time will start when your subscription ends/));
      check('unwrap saved: Manage billing is offered', await page.getByRole('button', { name: 'Manage billing' }).count() === 1);
      // UX2-5: the take-over date is what happens if renewal is turned off, not a fixed start.
      check('unwrap saved: the date is the one if renewal is turned off', await waitText(page, /If you turn off renewal in Manage billing, your gift takes over on /) && !/To start it sooner/.test(await textOf(page)));
      await shot(page, 'unwrap-375-saved');
      await context.close();
    }
    // Errors.
    for (const [name, code, re, id] of [
      ['not-found', '2345-6789-BCDF-GHJK-MNPQ', /couldn’t find a gift with that code/, null],
      ['canceled', formatGiftCode(G.void.code), /This gift was canceled/, null],
      ['already', formatGiftCode(G.redeemed.code), /already been unwrapped/, null],
      ['bad-shape', 'HELLO-WORLD', /That doesn’t look like a gift code\. Codes have 20 letters and numbers \(no vowels, and no 0, 1, L, S, Y or Z\)/, null],
      ['empty', '', /Type or paste the gift code first/, null],
    ]) {
      const { context, page } = await open({ id, width: 375 });
      await page.goto(`${BASE}/gift`);
      await page.waitForSelector('#gift-code-input');
      const before = page.url();
      await page.fill('#gift-code-input', code);
      await page.getByRole('button', { name: 'Check code' }).click();
      check(`unwrap error ${name}`, await waitText(page, re));
      check(`unwrap error ${name}: typing a code never changes the address`, page.url() === before);
      await shot(page, `unwrap-375-error-${name}`);
      await context.close();
    }
  }

  // ---- note (UX2-1): the recipient and the buyer read the whole note at every width -------------------------
  if (PARTS.has('note')) {
    for (const width of WIDTHS) {
      for (const name of ['long', 'longest']) {
        const { context, page } = await open({ width, height: width === 375 ? 844 : 900 });
        await page.goto(`${BASE}/gift#${formatGiftCode(G[name].code)}`);
        await waitText(page, /Someone sent you a gift!/);
        const fit = await noteOnCard(page);
        const ending = name === 'long' ? /what you make\. Love, Grandma/ : /all you make\. Love you lots, Grandma/;
        check(`note ${width} ${name}: the recipient sees the whole note`, fit.ok && ending.test(fit.text), JSON.stringify({ ...fit, text: fit.text?.slice(-40) }));
        if (name === 'longest') check(`note ${width} longest: both 40-character names are on the card`, /Maximiliana Theodora Montgomery-Smithson/i.test(await page.locator('.gift-main .gift-card').innerText())
          && /From Grandma Josephine Bartholomew-Fitzgerald/.test(await page.locator('.gift-main .gift-card').innerText()));
        await layoutOk(page, `note-${name}`, width);
        await page.locator('.gift-main .gift-card').screenshot({ path: join(SHOTS, `note-${width}-${name}-recipient.png`) });
        await context.close();
      }
      const buyer = await open({ id: 'jo', width });
      await buyer.page.goto(`${BASE}/gifts/${G.longest.id}`);
      await waitText(buyer.page, /Waiting to be unwrapped/);
      const fit = await noteOnCard(buyer.page);
      check(`note ${width}: the buyer's card shows the whole note`, fit.ok && /Love you lots, Grandma/.test(fit.text), JSON.stringify({ ...fit, text: fit.text?.slice(-40) }));
      await buyer.page.locator('.gift-main .gift-card').screenshot({ path: join(SHOTS, `note-${width}-longest-buyer.png`) });
      await buyer.context.close();
    }
    // After unwrapping (the note is not kept), the success view still shows all of it.
    const { context, page } = await open({ id: 'notereader', width: 1280 });
    await page.goto(`${BASE}/gift#${formatGiftCode(G.longok.code)}`);
    await waitText(page, /I am an adult/);
    await page.getByLabel('I am an adult, and this Jam Pass is for my account.').check();
    await page.getByRole('button', { name: 'Unwrap my Jam Pass' }).click();
    await waitText(page, /Your Jam Pass is on!/);
    const fit = await noteOnCard(page);
    check('note 1280: after unwrapping the whole note is on the card', fit.ok && /Love you lots, Grandma/.test(fit.text), JSON.stringify({ ...fit, text: fit.text?.slice(-40) }));
    await shot(page, 'note-1280-longest-success');
    await context.close();
  }

  // ---- motion ---------------------------------------------------------------------------------------------
  if (PARTS.has('motion')) {
    for (const [mode, gift, id] of [['no-preference', G.round, 'mover'], ['reduce', G.acct, 'still']]) {
      const { context, page } = await open({ id, width: 768, reducedMotion: mode });
      await page.goto(`${BASE}/gift#${gift.code}`);
      await waitText(page, /I am an adult/);
      await page.getByLabel('I am an adult, and this Jam Pass is for my account.').check();
      await page.getByRole('button', { name: 'Unwrap my Jam Pass' }).click();
      await waitText(page, /Your Jam Pass is on!/);
      const anims = await page.evaluate(() => document.getAnimations().filter((a) => /gift-(bow|ribbon)/.test(a.animationName || '')).length);
      check(`motion ${mode}: ${mode === 'reduce' ? 'no' : 'the'} unwrap animation`, mode === 'reduce' ? anims === 0 : anims > 0, `${anims} animations`);
      if (mode === 'no-preference') { await sleep(700); await shot(page, 'unwrap-768-after-animation'); }
      await context.close();
    }
  }

  // ---- share ----------------------------------------------------------------------------------------------
  if (PARTS.has('share')) {
    const { context, page } = await open({ id: 'grandma', width: 375, share: 'stub' });
    await page.goto(`${BASE}/gifts/${G.card.id}`);
    await waitText(page, /Waiting to be unwrapped/);
    await page.getByRole('button', { name: 'Share' }).click();
    const shared = await page.evaluate(() => window.__shared || null);
    check('share: the share sheet gets the /gift#code link', shared && shared.url === `${BASE}/gift#${formatGiftCode(G.card.code)}` && /Jam Pass/.test(shared.title), JSON.stringify(shared));
    await context.close();
  }

  // ---- me -------------------------------------------------------------------------------------------------
  if (PARTS.has('me')) {
    for (const width of WIDTHS) {
      const { context, page, requests } = await open({ id: 'grandma', width, onSale: true });
      await page.goto(`${BASE}/me`);
      check(`me ${width}: Gifts you’ve given`, await waitText(page, /Gifts you’ve given/) && await waitText(page, /Waiting to be unwrapped/) && await waitText(page, /Canceled: refunded/));
      const rows = await page.locator('.studio-gift').count();
      check(`me ${width}: one row per gift`, rows === 8, `${rows} rows`);
      check(`me ${width}: never who unwrapped it`, !(await textOf(page)).includes('cousin'));
      if (width === 375) {
        const rows = await page.locator('.studio-gift').evaluateAll((els) => els.map((el) => ({
          text: el.querySelector('.studio-gift-what')?.innerText || '', name: el.querySelector('a')?.getAttribute('aria-label') || '' })));
        const sam = rows.find((r) => /for Sam/.test(r.text));
        check('me: a row shows the buyer’s own To name', Boolean(sam) && /^Open card: 1 month of Jam Pass for Sam, bought .+\. Waiting to be unwrapped$/.test(sam.name), JSON.stringify(sam));
        check('me: each Open card link names its gift and status', rows.every((r) => /^Open card: .+ of Jam Pass.*, bought .+\. .+/.test(r.name)), JSON.stringify(rows.map((r) => r.name)));
      }
      await layoutOk(page, 'me', width);
      await page.locator('#studio-gifts-title').scrollIntoViewIfNeeded();
      await shot(page, `me-${width}-gifts`);
      if (width === 375) {
        const before = requests.length;
        await page.getByRole('link', { name: 'Open card' }).first().click();
        check('me: Open card opens the buyer card in the app', await waitText(page, /Your Jam Pass gift/));
        check('me: no homepage flash on the way to the card', !requests.slice(before).some((u) => /\/api\/daily/.test(u)));
        const pushed = await page.evaluate(() => window.__pushes);
        check('me: analytics was off before the gift page was pushed', pushed.some((p) => /\/gifts\/gft_/.test(p.url) && p.flag), JSON.stringify(pushed));
      }
      await context.close();
    }
    for (const [id, re, name] of [['maya', /Jam Pass \(gift\)[\s\S]*Jam Pass, a gift, until/, 'running'], ['ending', /Your gift Jam Pass ends on/, 'ending'], ['subscriber', /of gift Jam Pass saved/, 'saved']]) {
      const { context, page } = await open({ id, width: 375 });
      await page.goto(`${BASE}/me`);
      check(`me plan ${name}`, await waitText(page, re));
      if (name !== 'saved') check(`me plan ${name}: no Manage billing for a gift-only pass`, await page.getByRole('button', { name: 'Manage billing' }).count() === 0);
      // UX3-2: subscribing starts billing now, so the link says so.
      if (name !== 'saved') {
        check(`me plan ${name}: the link says Subscribe to Jam Pass`, await page.getByRole('link', { name: 'Subscribe to Jam Pass' }).count() === 1
          && await page.getByText('Keep Jam Pass after your gift').count() === 0);
      }
      await shot(page, `me-375-plan-${name}`);
      await context.close();
    }
  }

  // ---- pass (Jam Pass page) -------------------------------------------------------------------------------
  if (PARTS.has('pass')) {
    for (const [id, width, re, name] of [
      ['maya', 375, /Your Jam Pass is a gift/, 'running'], ['maya', 1280, /Your Jam Pass is a gift/, 'running'],
      ['ending', 375, /Your gift Jam Pass ends on/, 'ending'], ['subscriber', 375, /of gift Jam Pass saved/, 'saved'],
    ]) {
      const { context, page } = await open({ id, width, onSale: true });
      await page.goto(`${BASE}/jam-pass`);
      check(`pass ${name} ${width}: ${re.source}`, await waitText(page, re));
      check(`pass ${name} ${width}: the gift link`, await page.getByRole('link', { name: 'Give Jam Pass as a gift' }).count() === 1);
      if (name === 'ending') {
        // UX2-4: the end date and the no-charge promise once each.
        const card = await page.locator('#family-membership').innerText();
        const date = /ends on ([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(card)?.[1] || '';
        const times = (needle) => card.split(needle).length - 1;
        check(`pass ending ${width}: the end date is said once`, Boolean(date) && times(date) === 1 && times('charged') === 1, JSON.stringify({ date, dates: times(date), charged: times('charged') }));
      }
      if (name !== 'saved') {
        // UX3-2: an honest label, and what subscribing does is on the card before any click.
        const card = await page.locator('#family-membership').innerText();
        check(`pass ${name} ${width}: the card says subscribing pauses the gift, before any click`, /Subscribing now pauses your gift time/.test(card));
        check(`pass ${name} ${width}: the button says Subscribe to Jam Pass`, await page.getByRole('button', { name: 'Subscribe to Jam Pass' }).count() === 1
          && await page.getByText('Keep Jam Pass after your gift').count() === 0);
      }
      if (name === 'running' && width === 375) {
        await page.locator('#family-membership').scrollIntoViewIfNeeded();
        await shot(page, 'pass-375-running-card');
        const subscribe = page.getByRole('button', { name: 'Subscribe to Jam Pass' });
        if (await subscribe.count() === 1) await subscribe.click();
        check('pass: the buy box is headed Subscribe to Jam Pass and still explains the pause',
          await page.getByRole('heading', { name: 'Subscribe to Jam Pass' }).count() === 1 && await waitText(page, /Subscribing now pauses your gift time/));
      }
      await page.locator('#family-membership').scrollIntoViewIfNeeded();
      await shot(page, `pass-${width}-${name}`);
      await context.close();
    }
  }

  // ---- home -----------------------------------------------------------------------------------------------
  if (PARTS.has('home')) {
    for (const width of [375, 1280]) {
      const { context, page } = await open({ width, onSale: true });
      await page.goto(`${BASE}/`);
      const link = page.locator('.plan-pass').getByRole('link', { name: 'Give Jam Pass as a gift' });
      await link.waitFor({ timeout: 15000 }).catch(() => {});
      check(`home ${width}: the Jam Pass card has the gift link`, await link.count() === 1);
      const ratio = await link.evaluate((el) => {
        const rgb = (value) => value.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
        const lum = ([r, g, b]) => [r, g, b].map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        let ground = el;
        while (ground && getComputedStyle(ground).backgroundColor.replace(/\s/g, '') === 'rgba(0,0,0,0)') ground = ground.parentElement;
        const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(rgb(getComputedStyle(ground || document.body).backgroundColor))];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      check(`home ${width}: the gift link is readable on the dark card`, ratio >= 4.5, ratio.toFixed(2));
      await page.locator('.plan-pass').scrollIntoViewIfNeeded();
      await page.locator('.plan-pass').screenshot({ path: join(SHOTS, `home-${width}-plan-card.png`) });
      await context.close();
    }
    const { context, page } = await open({ width: 375 });
    await page.goto(`${BASE}/`);
    await sleep(2000);
    check('home: not on sale, no gift link', await page.getByRole('link', { name: 'Give Jam Pass as a gift' }).count() === 0);
    await context.close();
  }

  // ---- faq (UX3-1: says gifts can be bought only while they can) ----------------------------------------------
  if (PARTS.has('faq')) {
    // This server has GIFT_PASS_ENABLED=true and no Stripe settings: gifts are on but not on sale (purchases false).
    for (const [onSale, name] of [[false, 'not-on-sale'], [true, 'on-sale']]) {
      const { context, page } = await open({ width: 375, onSale });
      await page.goto(`${BASE}/faq`);
      const item = page.locator('details.faq-item', { hasText: 'Can I give Jam Pass as a gift?' });
      await item.waitFor({ timeout: 15000 }).catch(() => {});
      const shown = await item.count() === 1;
      if (shown) await item.locator('summary').click();
      const answer = shown ? (await item.locator('.faq-answer').innerText()).replace(/\s+/g, ' ').trim() : '';
      const buyLinks = shown ? await item.getByRole('link', { name: 'gift page' }).count() : 0;
      if (onSale) {
        check('faq on sale: a grown-up can buy a gift, with the gift page link', /^Yes\. A grown-up with a Drawesome account can buy/.test(answer) && buyLinks === 1, answer.slice(0, 90));
      } else {
        check('faq not on sale: never says a gift can be bought', shown && !/can buy|^Yes\./.test(answer) && buyLinks === 0, answer.slice(0, 120));
        check('faq not on sale: says gifts aren’t on sale and how to unwrap a code', /aren’t on sale right now/.test(answer) && /drawesome\.art\/gift/.test(answer), answer.slice(0, 160));
      }
      if (shown) await item.scrollIntoViewIfNeeded();
      await shot(page, `faq-375-${name}`);
      await context.close();
    }
  }

  // ---- privacy --------------------------------------------------------------------------------------------
  if (PARTS.has('privacy')) {
    const { context, page } = await open({ width: 375 });
    await page.goto(`${BASE}/privacy`);
    const shown = await waitText(page, /Jam Pass gifts, when available/);
    const text = await textOf(page);
    // The code is sent to the server to check or unwrap a gift (UX1-PRIVACY-CODE-SENT).
    check('privacy: the gifts bullet says when the code reaches the server', shown && !/never sent to our server/.test(text)
      && /sent to our server only to check or unwrap the gift/.test(text));
    await context.close();
  }

  // ---- signin round trip ----------------------------------------------------------------------------------
  if (PARTS.has('signin')) {
    const { context, page } = await open({ width: 375 });
    const code = formatGiftCode(G.signin.code);
    await page.goto(`${BASE}/gift#${code}`);
    await waitText(page, /Sign in or create an account to unwrap/);
    await page.getByRole('button', { name: 'Sign in or create an account to unwrap' }).click();
    await page.waitForURL(/\/signup\?return=%2Fgift#/, { timeout: 10000 }).catch(() => {});
    check('signin: the sign-in page keeps the code in its fragment', new URL(page.url()).hash === `#${code}`, page.url());
    // UX2-2: the page talks about the gift, and the way out goes back to it.
    check('signin: the heading and lead are about the gift', await waitText(page, /Sign in to unwrap your gift/) && await waitText(page, /straight back to your gift/)
      && !/Keep your gallery across devices/.test(await textOf(page)));
    await shot(page, 'signin-375-gift-heading');
    await page.getByRole('button', { name: 'Back to the gift →' }).click({ timeout: 5000 }).catch(() => {});
    await page.waitForURL(/\/gift#/, { timeout: 10000 }).catch(() => {});
    check('signin: “Back to the gift” returns to the gift with its code', new URL(page.url()).pathname === '/gift' && new URL(page.url()).hash === `#${code}`
      && await waitText(page, /Someone sent you a gift!/), page.url());
    if (new URL(page.url()).pathname === '/gift') {
      await page.getByRole('button', { name: 'Sign in or create an account to unwrap' }).click();
      await page.waitForURL(/\/signup\?return=%2Fgift#/, { timeout: 10000 }).catch(() => {});
    }
    await waitText(page, /Sign in to unwrap your gift/, 3000);
    await page.getByRole('button', { name: 'Already have an account? Log in' }).click();
    await page.fill('input[type=email]', 'roundtrip@example.test');
    await page.fill('input[type=password]', 'not-a-real-password');
    await page.locator('form.signup-form button[type=submit]').click();
    await page.waitForURL(/\/gift#/, { timeout: 15000 }).catch(() => {});
    check('signin: back on /gift#code', new URL(page.url()).pathname === '/gift' && new URL(page.url()).hash === `#${code}`, page.url());
    check('signin: signed in, ready to unwrap', await waitText(page, /I am an adult, and this Jam Pass is for my account/));
    await shot(page, 'signin-375-back-on-gift');
    await context.close();
    for (const width of [768, 1280]) {
      const buy = await open({ width, onSale: true });
      await buy.page.goto(`${BASE}/signup?return=${encodeURIComponent('/gift/buy?plan=year')}`);
      check(`signin buy ${width}: the heading and lead are about giving a gift`, await waitText(buy.page, /Sign in to give a Jam Pass/) && await waitText(buy.page, /bought by a grown-up on their own Drawesome account/));
      await shot(buy.page, `signin-${width}-gift-buy`);
      await buy.page.getByRole('button', { name: 'Back to the gift choices →' }).click({ timeout: 5000 }).catch(() => {});
      await buy.page.waitForURL(/\/gift\/buy/, { timeout: 10000 }).catch(() => {});
      check(`signin buy ${width}: the way out goes back to the buy page`, new URL(buy.page.url()).pathname === '/gift/buy' && new URL(buy.page.url()).searchParams.get('plan') === 'year'
        && await waitText(buy.page, /Give a Jam Pass/), buy.page.url());
      await buy.context.close();
    }
  }

  // ---- analytics ------------------------------------------------------------------------------------------
  if (PARTS.has('ga')) {
    const flagged = async (page) => page.evaluate((flag) => window[flag] === true, GA_FLAG);
    for (const path of [`/gift#${formatGiftCode(G.card.code)}`, '/gift/buy', `/gifts/${G.card.id}`, `/signup?return=%2Fgift#${formatGiftCode(G.card.code)}`]) {
      const { context, page, requests } = await open({ id: path.startsWith('/gifts') ? 'grandma' : null, width: 375 });
      await page.goto(GA_BASE + path);
      await sleep(1500);
      const tag = requests.filter((u) => /googletagmanager|google-analytics/.test(u));
      check(`ga ${path.slice(0, 30)}: no analytics request and the flag is set`, tag.length === 0 && await flagged(page), tag.join(' '));
      if (path.startsWith('/gift#')) {
        const foreign = requests.filter((u) => !u.startsWith(GA_BASE) && !/fonts\.(googleapis|gstatic)\.com/.test(u));
        check('ga: a gift link page talks to no other host', foreign.length === 0, foreign.slice(0, 5).join(' '));
      }
      await context.close();
    }
    // In the app: the homepage loads the tag; a click to the gift page turns it off before the page renders.
    const { context, page, requests } = await open({ width: 1280, onSale: true });
    await page.goto(`${GA_BASE}/`);
    await sleep(1500);
    check('ga: the homepage on a real host name loads the (stubbed) tag', requests.some((u) => /googletagmanager/.test(u)));
    check('ga: the homepage does not set the flag', !(await flagged(page)));
    const link = page.locator('.plan-pass').getByRole('link', { name: 'Give Jam Pass as a gift' });
    await link.waitFor({ timeout: 15000 });
    const before = requests.length;
    await link.click();
    await waitText(page, /Give a Jam Pass/);
    // A homepage flashed while the router waits for the config would mount again and ask for its feeds.
    check('ga: no homepage flash on the way to the gift page', !requests.slice(before).some((u) => /\/api\/daily/.test(u)));
    const pushes = await page.evaluate(() => window.__pushes);
    check('ga: the flag was set before the gift page address was pushed', pushes.some((p) => p.url === '/gift/buy' && p.flag), JSON.stringify(pushes));
    check('ga: no collect request names a gift path', !requests.some((u) => /collect/.test(u) && /gift/.test(decodeURIComponent(u))));
    await context.close();
  }

  // ---- account panel --------------------------------------------------------------------------------------
  if (PARTS.has('account')) {
    for (const [id, re, name] of [['grandma', /gifts? that haven’t been unwrapped/, 'buyer'], ['ending', /Your gift Jam Pass \(until .*\) ends when you delete your account/, 'holder']]) {
      const { context, page } = await open({ id, width: 1280, height: 900 });
      await page.goto(`${BASE}/join/GIFTUI${name === 'buyer' ? 'A' : 'B'}`);
      // The avatar menu is on the studio's top bar at desktop width.
      await page.locator('.avatar-btn').click({ timeout: 30000 });
      await page.getByRole('button', { name: /Signed in · Account/ }).click();
      await page.getByRole('button', { name: 'Delete my data' }).click();
      const ok = await waitText(page, re);
      check(`account: deletion warns the ${name}`, ok);
      await page.locator('.account-danger').scrollIntoViewIfNeeded().catch(() => {});
      await page.locator('.account-danger').screenshot({ path: join(SHOTS, `account-delete-${name}.png`) }).catch(() => {});
      await context.close();
    }
  }

  // ---- contrast -------------------------------------------------------------------------------------------
  if (PARTS.has('contrast')) {
    const runContrast = (extra) => new Promise((done) => {
      const child = spawn(process.execPath, [join(ROOT, 'scripts/contrast-verify.mjs'), BASE, '--scope', 'page', '--allow-origin', PB, ...extra],
        { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: tmpdir() } });
      let out = '';
      child.stdout.on('data', (c) => { out += c; });
      child.stderr.on('data', (c) => { out += c; });
      child.on('exit', (code) => done({ code, tail: out.trim().split('\n').slice(-3).join(' / ') }));
    });
    const anon = await runContrast(['/gift', `/gift#${formatGiftCode(G.acct.code)}`, '/gift/buy']);
    check('contrast: the gift pages signed out', anon.code === 0, anon.tail);
    const state = join(TMP, 'session.json');
    writeFileSync(state, JSON.stringify({ pocketbase_auth: sessionRecord('grandma') }));
    const signed = await runContrast(['--local-storage', state, `/gifts/${G.card.id}`, `/gifts/${G.redeemed.id}`, `/gifts/${G.void.id}`, '/me']);
    check('contrast: the buyer card and My studio signed in', signed.code === 0, signed.tail);
  }

  // ---- off ------------------------------------------------------------------------------------------------
  if (PARTS.has('off')) {
    const off = await startServer({});
    try {
      const strings = /Give Jam Pass as a gift|Gifts you’ve given|Can I give Jam Pass as a gift|Jam Pass gifts, when available|planned events and gifts|Unwrap a gift/;
      for (const [path, id] of [['/', null], ['/jam-pass', 'grandma'], ['/me', 'grandma'], ['/faq', null], ['/privacy', null]]) {
        const { context, page } = await open({ id, width: 375 });
        await page.goto(off.base + path);
        await sleep(2500);
        check(`off ${path}: no gift text`, !strings.test(await textOf(page)));
        await context.close();
      }
      const { context, page, requests } = await open({ width: 375 });
      await page.goto(`${off.base}/gift#${G.card.code}`);
      await sleep(2500);
      check('off /gift: today’s homepage', await page.locator('.artwall-home, .home-page, main').count() > 0 && !(await textOf(page)).includes('Unwrap a gift'));
      check('off /gift: the gift chunk is never fetched', !requests.some((u) => /GiftPages/.test(u)));
      await shot(page, 'off-375-gift-is-home');
      await context.close();
    } finally {
      await off.stop();
    }
  }

  // ---- lockout (last) -------------------------------------------------------------------------------------
  if (PARTS.has('lockout')) {
    const { context, page } = await open({ width: 375 });
    await page.goto(`${BASE}/gift`);
    await page.waitForSelector('#gift-code-input');
    for (let i = 0; i < 11; i += 1) {
      await page.fill('#gift-code-input', `2345-6789-BCDF-GHJK-${'MNPQ RTVW XBCD FGHJ KMNP QRTV WX23 4567 89BC DFGH JKMN'.split(' ')[i]}`);
      await page.getByRole('button', { name: 'Check code' }).click();
      await sleep(250);
    }
    check('lockout: too many tries says how long to wait', await waitText(page, /Too many tries\. Please wait \d+ minutes/));
    await shot(page, 'unwrap-375-error-too-many');
    await context.close();
  }
} finally {
  await browser.close();
  for (const server of [...servers]) await server.stop();
  await new Promise((r) => pocketbase.close(r));
  const leaked = Object.values(G).some((g) => gifts.out().includes(g.code) || gifts.out().includes(formatGiftCode(g.code)));
  check('logs: no gift code in the server output', !leaked);
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${SHOTS}`);
process.exit(failed ? 1 : 0);
