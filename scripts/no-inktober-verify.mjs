/* eslint-env node */
/* global document, window, localStorage */
// The October 2026 ink event was taken down on 2026-11-29 (docs/specs/october-event-retired.md):
// no visitor may meet its name ("Inktober", a third-party mark) anywhere. This check serves
// this checkout's dist/ from server.js with a scratch DATA_DIR that holds the kinds of data the
// event left behind (a wall post the server tagged and stamped, a studio that opted in and carries
// the tag, an untitled October sketchbook whose page room kept the old default title, an unsaved
// guest book, an old Curator copy that linked to the event page), then:
//
//   http     sitemap.xml, robots.txt, the calendar .ics feed, /api/community-events,
//            /api/curator/pages, the wall and studio APIs, and the server HTML of every page
//            below carry no "inktober" (case-insensitive)
//   moved    the old addresses answer 301 to a live page (event page, sketchbook start page,
//            the event's filters, the closed ink room), a book's own reader stays 200, and
//            /api/inktober is gone (404)
//   ws       the closed ink room refuses a join; a sketchbook page room reads "October
//            sketchbook, Day 3" and its handshake carries no event state
//   pages    at 375 and 1280 wide: home, gallery, studios, events, news, faq, about, parents,
//            safety, privacy, rooms, wall, My studio, both sketchbook readers, a page's live
//            view, advent, planet, friends, Jam Pass; with the nav sheet / dropdowns opened.
//            Visible text, the title, every meta and link tag, every link's text and address,
//            alt/aria-label/title/placeholder attributes and the nav + footer links (shown or
//            not) must not name it. My studio shows "Your October sketchbook" for the guest
//            book this device started, and the device's stored recent room for the closed
//            code never appears.
//   share    the studio's "Invite friends" sheet (no style toggle, no event wording)
//
//   npm run build
//   node scripts/no-inktober-verify.mjs [--port 9651] [--shots <dir>]
//
// Every outside service is off (no PocketBase, Stripe, OpenRouter or AI coloring); screenshots go
// to --shots (default: a new folder in the OS temp folder, never the repository). If Chrome aborts
// with "Socket path too long", run with a short TMPDIR.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import { WebSocket } from 'ws';

import { CURATOR_PAGES, getCuratorDefaults } from '../src/data/curatorContent.js';
import { SimClient } from '../test/harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let PORT = 9651;
let SHOTS = null;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--port') PORT = Number(args[++i]);
  else if (args[i] === '--shots') SHOTS = resolve(args[++i] || '');
  else { console.error('usage: node scripts/no-inktober-verify.mjs [--port 9651] [--shots <dir>]'); process.exit(2); }
}
if (!existsSync(join(ROOT, 'dist/index.html'))) {
  console.error('dist/index.html is missing: run npm run build first');
  process.exit(2);
}
const TMP = mkdtempSync(join(tmpdir(), 'no-ink-'));
if (!SHOTS) SHOTS = join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });
const BASE = `http://127.0.0.1:${PORT}`;
const WORD = /inktober/i;

const results = [];
const check = (label, ok, detail = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hits = (text) => {
  const out = [];
  const re = /inktober/gi;
  let m;
  while ((m = re.exec(String(text))) && out.length < 3) out.push(JSON.stringify(String(text).slice(Math.max(0, m.index - 40), m.index + 48)));
  return out.join(' … ');
};

// ---- Scratch data: what the event left behind ----------------------------------------------
const DATA = join(TMP, 'data');
const now = Date.now();
const iso = new Date(now - 3600_000).toISOString();
const write = (rel, value) => { const file = join(DATA, rel); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
const OWNER = 'qa_owner_1';
const BOOK = 'sb_0123456789abcdef';
const GUEST_BOOK = 'sb_fedcba9876543210';
const GUEST_TOKEN = 'sbkc_qa-guest-token-0123456789';
const GUEST_DEVICE = 'dk_qa-guest-device-01';
const emptyGallery = { listed: false, description: '', tags: [], event: null, publishedAt: null, moderationHidden: false };

// A wall post the server tagged and stamped during the event (recent, so no retention sweep).
write('.wall/wp_qaink1.json', {
  id: 'wp_qaink1', title: 'Leaves in ink', tags: ['inktober', 'leaves'], artist: 'QA artist', createdAt: now - 60_000,
  votedBy: {}, reportedBy: {}, frameCount: 1, durationMs: 400, reports: 0, hidden: false,
  challenge: '2026-10-05', event: 'inktober-2026', eventDay: 5, eventPrompt: 'Swirl', allowRemix: false,
});
// A listed studio that opted in, tagged by its artist.
write('.rooms/QASTUDIO.json', {
  audience: 'artist_public', listed: false, title: 'Pen garden', ownerProfileId: OWNER, painters: [], history: [], opCount: 0,
  createdAt: now - 86_400_000, inktober: true,
  gallery: { listed: true, description: 'Pen drawings of plants.', tags: ['inktober', 'ink'], event: 'inktober-2026', publishedAt: iso, moderationHidden: false },
});
// An untitled, public October sketchbook; its page room kept the old default title.
write(`.sketchbooks/${BOOK}.json`, {
  id: BOOK, event: 'inktober-2026', ownerProfileId: OWNER, title: null, public: true, moderationHidden: false, guest: null,
  artists: [OWNER], pages: [{ room: 'QAPAGE03', day: 3, prompt: 'Bait', date: '2026-10-03', createdAt: iso }], invites: [], createdAt: iso,
});
write('.rooms/QAPAGE03.json', {
  audience: 'artist_public', listed: false, title: 'Inktober sketchbook, Day 3', ownerProfileId: OWNER, painters: [], history: [], opCount: 0,
  createdAt: now - 86_400_000, inktober: true, gallery: emptyGallery,
  sketchbook: { book: BOOK, day: 3, prompt: 'Bait', date: '2026-10-03' },
});
// An unsaved book this browser started (its record goes into the page's localStorage below).
write(`.sketchbooks/${GUEST_BOOK}.json`, {
  id: GUEST_BOOK, event: 'inktober-2026', ownerProfileId: null, title: null, public: true, moderationHidden: false,
  guest: { device: GUEST_DEVICE, claimHash: createHash('sha256').update(GUEST_TOKEN).digest('hex'), createdAt: new Date(now - 60_000).toISOString() },
  artists: [], pages: [{ room: 'QAGUEST7', day: 7, prompt: 'Vessel', date: '2026-10-07', createdAt: iso }], invites: [], createdAt: new Date(now - 60_000).toISOString(),
});
write('.rooms/QAGUEST7.json', {
  audience: 'kid_safe', listed: false, title: 'Inktober sketchbook, Day 7', ownerProfileId: null, painters: [], history: [], opCount: 0,
  createdAt: now - 60_000, inktober: true, gallery: emptyGallery,
  sketchbook: { book: GUEST_BOOK, day: 7, prompt: 'Vessel', date: '2026-10-07' },
});
// The Curator store with the old events copy that linked to the event page.
{
  const page = (content) => ({ draft: content, published: content, updatedAt: null, publishedAt: null });
  const pages = Object.fromEntries(Object.keys(CURATOR_PAGES).map((key) => [key, page(getCuratorDefaults(key))]));
  pages.events = page({ kicker: 'October', title: 'Ink all\nmonth.', description: 'Draw the Inktober prompt of the day.', note: '', ctaLabel: 'Explore Inktober', ctaHref: '/inktober', palette: 'acid', art: 'ink' });
  write('.curator.json', { revision: 4, pages });
}

// ---- Server ---------------------------------------------------------------------------------
const env = {
  ...process.env, PORT: String(PORT), DATA_DIR: DATA, NODE_ENV: 'production',
  PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '', STRIPE_SECRET_KEY: '', STRIPE_CHECKOUT_ENABLED: '',
  CHAT_CHECK_OPENROUTER_API_KEY: '', CHAT_CHECK_ENABLED: '', AI_BUDDY_ENABLED: '', EMAIL_ENABLED: '', GIFT_PASS_ENABLED: '',
};
const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
let browser = null;
const finish = async (code) => {
  try { await browser?.close(); } catch { /* closing */ }
  server.kill('SIGTERM');
  process.exit(code);
};
process.on('unhandledRejection', async (error) => { console.error(error); console.error(serverLog.slice(-2000)); await finish(1); });

for (let i = 0; i < 100; i += 1) {
  try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* booting */ }
  await sleep(150);
  if (i === 99) { console.error('server did not start'); console.error(serverLog.slice(-2000)); await finish(1); }
}

// ---- HTTP -----------------------------------------------------------------------------------
const text = async (path) => { const res = await fetch(`${BASE}${path}`, { redirect: 'manual' }); return { status: res.status, body: await res.text(), headers: res.headers }; };
for (const path of ['/sitemap.xml', '/robots.txt', '/api/calendar/feed.ics', '/api/community-events', '/api/curator/pages', '/api/wall?sort=new&limit=40', '/api/rooms/gallery?limit=40']) {
  const res = await text(path);
  check(`http ${path}: answers and never names the event`, res.status === 200 && !WORD.test(res.body), res.status !== 200 ? `status ${res.status}` : hits(res.body));
}
{
  const wall = JSON.parse((await text('/api/wall?sort=new&limit=40')).body);
  const post = wall.posts.find((p) => p.id === 'wp_qaink1');
  check('http: the stamped wall post is still on the wall, with its other tag', !!post && post.tags.join() === 'leaves', JSON.stringify(post?.tags));
  check('http: searching or filtering the wall by the retired tag finds nothing', JSON.parse((await text('/api/wall?tag=inktober')).body).total === 0
    && JSON.parse((await text('/api/wall?q=inktober')).body).total === 0);
  const studios = JSON.parse((await text('/api/rooms/gallery?limit=40')).body);
  const studio = studios.rooms.find((r) => r.code === 'QASTUDIO');
  check('http: the opted-in studio still lists, with no event and only its other tag', !!studio && studio.event === null && studio.tags.join() === 'ink', JSON.stringify(studio));
}

// Old addresses move for good; a book's own pages stay.
const MOVES = [
  ['/inktober', '/gallery'], ['/inktober/', '/gallery'], ['/Inktober', '/gallery'], ['/inktober/day/3', '/gallery'],
  ['/sketchbook', '/me'], ['/sketchbook/', '/me'],
  ['/draw?event=inktober-2026&prompt=Swirl', '/draw'], ['/gallery?event=inktober-2026', '/gallery'],
  ['/studios?event=inktober-2026', '/studios'], ['/wall?event=inktober-2026', '/wall'],
  ['/events/inktober-2026', '/events'], ['/events/inktober', '/events'],
  ['/join/INKTOBER', '/rooms'], ['/join/inktober', '/rooms'], ['/join/INKTOBER?color=1', '/rooms'], ['/live/INKTOBER', '/rooms'],
];
for (const [from, to] of MOVES) {
  const res = await fetch(`${BASE}${from}`, { redirect: 'manual' });
  const location = res.headers.get('location') || '';
  check(`moved ${from} → 301 ${to}`, res.status === 301 && new URL(location, BASE).pathname === to && !new URL(location, BASE).search, `${res.status} ${location}`);
}
for (const path of [`/sketchbook/${BOOK}`, `/sketchbook/${GUEST_BOOK}`, '/sketchbook/invite/sbk_abcdefghijklmnop', '/join/MAIN', '/live/MAIN', '/draw', '/gallery']) {
  const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
  check(`stays ${path} → 200`, res.status === 200, String(res.status));
}
check('gone /api/inktober → 404', (await fetch(`${BASE}/api/inktober`)).status === 404);
for (const [path, body] of [['/api/sketchbooks', {}], ['/api/sketchbooks/guest', { device: 'dk_new-device-0001' }], [`/api/sketchbooks/${BOOK}/pages`, { day: 4 }]]) {
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  check(`closed POST ${path} → 410 (no new October books or pages)`, res.status === 410, String(res.status));
}
{
  const book = await fetch(`${BASE}/api/sketchbooks/${BOOK}`).then((r) => r.json());
  check('http: the October book still reads, with its page', book.book?.pages?.length === 1 && book.book.pages[0].room === 'QAPAGE03');
}

// ---- WebSocket ------------------------------------------------------------------------------
{
  const outcome = await new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?room=INKTOBER`);
    const seen = [];
    ws.on('open', () => { try { ws.send(JSON.stringify({ type: 'auth', token: null })); } catch { /* closing */ } });
    ws.on('message', (raw) => { try { seen.push(JSON.parse(String(raw))); } catch { /* binary */ } });
    ws.on('close', (code) => done({ code, seen }));
    ws.on('error', () => {});
    setTimeout(() => { ws.terminate(); done({ code: 0, seen }); }, 5000);
  });
  check('ws: the closed ink room refuses a join (room_blocked, closed)', outcome.code === 1008 && outcome.seen.some((m) => m.type === 'room_blocked' && m.reason === 'room_closed')
    && !outcome.seen.some((m) => m.type === 'connected'), JSON.stringify(outcome));
  const viewer = new SimClient(`ws://127.0.0.1:${PORT}`, { room: 'QAPAGE03', name: 'viewer' });
  const hello = await viewer.connect({ timeoutMs: 6000 });
  check('ws: a sketchbook page reads "October sketchbook, Day 3" and carries no event state', hello.roomTitle === 'October sketchbook, Day 3'
    && !Object.hasOwn(hello, 'event') && !WORD.test(JSON.stringify(hello)), `${hello.roomTitle} ${hits(JSON.stringify(hello))}`);
  viewer.ws.close();
}

// ---- Pages ----------------------------------------------------------------------------------
const PAGES = ['/', '/gallery', '/studios', '/events', '/news', '/faq', '/about', '/parents', '/safety', '/privacy', '/rooms', '/wall',
  '/me', `/sketchbook/${BOOK}`, `/sketchbook/${GUEST_BOOK}`, '/live/QAPAGE03', '/advent', '/planet', '/friends', '/jam-pass'];
for (const path of PAGES) {
  const res = await text(path);
  check(`html ${path}: the server's page (head and landing text) never names the event`, res.status === 200 && !WORD.test(res.body), hits(res.body));
}

// Everything a visitor can see or a crawler reads off the rendered page.
const pageScan = () => {
  const parts = [document.title, document.body.innerText];
  for (const el of document.querySelectorAll('meta[content]')) parts.push(el.getAttribute('content'));
  for (const el of document.querySelectorAll('link[href]')) parts.push(el.getAttribute('href'));
  for (const el of document.querySelectorAll('a')) parts.push(el.getAttribute('href') || '', el.textContent || '');
  for (const attr of ['alt', 'aria-label', 'title', 'placeholder', 'value']) {
    for (const el of document.querySelectorAll(`[${attr}]`)) parts.push(el.getAttribute(attr));
  }
  for (const el of document.querySelectorAll('.site-nav a, .sn-menu a, footer a, .site-footer a')) parts.push(el.textContent || '', el.getAttribute('href') || '');
  return parts.join('\n');
};

browser = await chromium.launch();
for (const [width, height] of [[375, 812], [1280, 900]]) {
  const context = await browser.newContext({ viewport: { width, height } });
  // This device started the unsaved book, and its recent rooms still hold the closed ink room.
  await context.addInitScript(({ record, recent }) => {
    try {
      if (!localStorage.getItem('qa:seeded')) {
        localStorage.setItem('drawesome:guestbook:v1', JSON.stringify(record));
        localStorage.setItem('happypaint:recent-rooms:v1', JSON.stringify(recent));
        localStorage.setItem('qa:seeded', '1');
      }
    } catch { /* storage blocked */ }
  }, { record: { bookId: GUEST_BOOK, token: GUEST_TOKEN }, recent: [{ code: 'INKTOBER', title: 'Ink & Pencil', ts: now - 5000 }] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  for (const path of PAGES) {
    await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' }).catch(() => page.goto(`${BASE}${path}`));
    await sleep(700);
    let scan = await page.evaluate(pageScan);
    if (width < 1000 && await page.locator('.site-nav-toggle').count()) {
      await page.locator('.site-nav-toggle').first().click().catch(() => {});
      await sleep(250);
      scan += `\n${await page.evaluate(pageScan)}`;
      await page.keyboard.press('Escape').catch(() => {});
    } else if (await page.locator('[data-group="explore"] .sn-group-btn').count()) {
      for (const group of ['explore', 'parents']) {
        await page.locator(`[data-group="${group}"] .sn-group-btn`).first().click().catch(() => {});
        await sleep(150);
        scan += `\n${await page.evaluate(pageScan)}`;
      }
      await page.keyboard.press('Escape').catch(() => {});
    }
    check(`page ${width} ${path}: nothing on it names the event`, !WORD.test(scan), hits(scan));
    if (path === '/' || path === '/gallery' || path === '/me' || path.startsWith('/sketchbook/')) {
      await page.screenshot({ path: join(SHOTS, `${width}-${path === '/' ? 'home' : path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}.png`), fullPage: true });
    }
    if (path === '/me') {
      const card = page.locator('.studio-october');
      const shown = await card.count() > 0 && await card.isVisible();
      const href = shown ? await card.locator('a.studio-button').getAttribute('href') : '';
      const words = shown ? await card.innerText() : '';
      check(`page ${width} /me: "Your October sketchbook" leads this device to the book it started`, shown && href === `/sketchbook/${GUEST_BOOK}` && /your october sketchbook/i.test(words) && /1 page from October 2026/.test(words), words.replace(/\s+/g, ' '));
    }
    if (path === `/sketchbook/${BOOK}`) {
      const title = await page.locator('#skb-book-title').innerText().catch(() => '');
      check(`page ${width} reader: an untitled book is "October sketchbook" and keeps its Day 3 page`, title === 'October sketchbook' && /Day 3/.test(scan) && /Bait/.test(scan), title);
    }
    if (path === '/') {
      check(`page ${width} home: the closed room stored on this device is not offered`, !(await page.locator('a[href="/join/INKTOBER"]').count()));
    }
  }
  // The moved addresses, as a browser follows them.
  for (const [from, to] of [['/inktober', '/gallery'], ['/sketchbook', '/me'], ['/join/INKTOBER', '/rooms']]) {
    await page.goto(`${BASE}${from}`, { waitUntil: 'domcontentloaded' });
    await sleep(400);
    check(`page ${width} ${from} lands on ${to}`, new URL(page.url()).pathname === to, page.url());
  }
  // In-app hops from a page opened before the change (no server round trip).
  for (const [from, to] of [['/inktober', '/gallery'], ['/sketchbook', '/me'], ['/join/INKTOBER', '/rooms']]) {
    await page.goto(`${BASE}/about`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((p) => { window.history.pushState({}, '', p); window.dispatchEvent(new window.PopStateEvent('popstate')); }, from);
    await page.waitForURL((u) => u.pathname === to, { timeout: 8000 }).catch(() => {});
    check(`page ${width} in-app ${from} moves to ${to}`, new URL(page.url()).pathname === to, page.url());
  }
  // The studio's Invite friends sheet.
  await page.goto(`${BASE}/join/MAIN`, { waitUntil: 'domcontentloaded' });
  await page.locator('.overlay-canvas').waitFor({ timeout: 20000 });
  await sleep(1200);
  const opener = page.locator('.fab-invite:visible, .mp-invite:visible, button[title="Share a link to this room"]:visible').first();
  if (await opener.count()) {
    await opener.click();
    await page.locator('.share-invite-sheet').waitFor({ timeout: 8000 });
    await sleep(600);
    const sheet = await page.evaluate(() => {
      const el = document.querySelector('.share-invite-sheet');
      const attrs = [...el.querySelectorAll('*')].flatMap((n) => ['aria-label', 'title', 'alt', 'href', 'data-card-theme'].map((a) => n.getAttribute(a) || ''));
      return { text: el.innerText, attrs: attrs.join(' '), toggle: !!el.querySelector('.share-card-theme') };
    });
    check(`share ${width}: the Invite friends sheet has no style toggle and never names the event`, !sheet.toggle && !WORD.test(sheet.text) && !WORD.test(sheet.attrs), hits(sheet.text + sheet.attrs));
    await page.screenshot({ path: join(SHOTS, `${width}-share-sheet.png`) });
  } else {
    check(`share ${width}: the Invite friends button is there`, false, 'no invite button found');
  }
  check(`pages ${width}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${SHOTS}`);
await finish(failed ? 1 : 0);
