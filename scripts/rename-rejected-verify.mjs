/* eslint-env node */
/* global document, localStorage */
// A refused rename in a real browser (spec bugfix step 2). The server answers
// {type:'rename_rejected', reason, name}; the studio must say why in a toast,
// put the old name back on the badge, and stop saving the refused name.
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/claude-1000/bugs-tmp node scripts/rename-rejected-verify.mjs
//
// Builds the anonymous studio into a scratch folder under the OS temp folder
// (an empty env file: no account service, no paid APIs), starts server.js on an
// OS-assigned port with a scratch DATA_DIR and every account/paid setting empty,
// and drives Google Chrome. Nothing is written into the repository.
// Keep TMPDIR short: Chrome aborts with "Socket path too long" under a long one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TMP = mkdtempSync(join(tmpdir(), 'rename-rej-'));

const results = [];
function check(label, ok, detail = '') {
  results.push({ label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
async function until(test, label, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(80);
  }
}
function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

async function buildRuntime() {
  const runtime = join(TMP, 'rt');
  mkdirSync(runtime, { recursive: true });
  const envDir = join(TMP, 'env');
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), '');
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  await build({
    configFile: false, root: ROOT, envDir, cacheDir: join(TMP, 'vite-cache'), publicDir: join(ROOT, 'public'),
    logLevel: 'error', plugins: [react()],
    define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] },
    build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });
  return runtime;
}

async function startServer(runtime) {
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: runtime,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port),
      DATA_DIR: dataDir, AUTO_CLOSE: 'off',
      PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', AI_BUDDY_ENABLED: '',
    },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  await until(async () => {
    if (child.exitCode !== null) throw new Error(`server exited:\n${output.slice(-2000)}`);
    try { return (await fetch(`${base}/healthz`)).ok; } catch { return false; }
  }, 'the server to start', 30_000);
  return {
    base,
    async stop() {
      if (child.exitCode === null && !child.signalCode) {
        const gone = once(child, 'exit');
        child.kill('SIGTERM');
        await Promise.race([gone, sleep(10_000)]);
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      }
    },
  };
}

const badge = (page) => page.locator('.avatar-btn .avatar-name').innerText().catch(() => '');
const toastText = (page) => page.locator('.save-toast').innerText().catch(() => '');
const storedProfile = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('drawesome:profile:v1') || 'null'));

async function openStudio(context, base, code) {
  const page = await context.newPage();
  await page.goto(`${base}/join/${code}`);
  await until(async () => {
    const name = await badge(page);
    return name && name !== 'You' && name !== '?';
  }, 'the studio to join', 30_000);
  return page;
}
async function rename(page, name) {
  if (!(await page.locator('.avatar-menu').isVisible().catch(() => false))) await page.locator('.avatar-btn').click();
  const input = page.locator('.avatar-menu input[type="text"]');
  await input.fill(name);
  await input.press('Enter');
}

let server;
let browser;
try {
  const runtime = await buildRuntime();
  server = await startServer(runtime);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const desktop = { viewport: { width: 1280, height: 800 } };
  const seen = () => { localStorage.setItem('happypaint:welcomed:v1', '1'); };
  const code = `RN${Date.now().toString(36).slice(-5)}`.toUpperCase();

  // 1. An accepted rename, then a refused one: the badge and the saved profile keep the accepted name.
  const ctxA = await browser.newContext(desktop);
  await ctxA.addInitScript(seen);
  const a = await openStudio(ctxA, server.base, code);
  await rename(a, 'Sunny Fox');
  await until(async () => (await badge(a)) === 'Sunny Fox', 'the accepted name');
  check('accepted rename shows on the badge and is saved', (await storedProfile(a))?.name === 'Sunny Fox');
  await rename(a, 'teacher');
  const toast1 = await until(async () => { const t = await toastText(a); return t.includes('Name not changed') && t; }, 'the refusal toast');
  check('refusal toast says why', /grown-up/.test(toast1), toast1);
  check('refusal toast names the kept name', toast1.includes('Sunny Fox'), toast1);
  await sleep(300);
  check('badge keeps the old name', (await badge(a)) === 'Sunny Fox', await badge(a));
  check('saved profile keeps the old name', (await storedProfile(a))?.name === 'Sunny Fox', JSON.stringify(await storedProfile(a)));
  await a.locator('.avatar-btn').click();
  check('the name field shows the old name again', (await a.locator('.avatar-menu input[type="text"]').inputValue()) === 'Sunny Fox');
  await a.locator('.avatar-btn').click();

  // 2. A reload re-applies the saved (accepted) name without a refusal.
  await a.reload();
  await until(async () => (await badge(a)) === 'Sunny Fox', 'the saved name after reload', 30_000);
  await sleep(1500);
  check('no refusal toast after reload', !(await toastText(a)).includes('Name not changed'));

  // 3. A duplicate name in the same room.
  const ctxB = await browser.newContext(desktop);
  await ctxB.addInitScript(seen);
  const b = await openStudio(ctxB, server.base, code);
  const bOld = await badge(b);
  await rename(b, 'sunny fox');
  const toast2 = await until(async () => { const t = await toastText(b); return t.includes('Name not changed') && t; }, 'the duplicate toast');
  check('duplicate name is refused with its reason', /already uses that name/.test(toast2), toast2);
  check('duplicate: badge back to the old name', (await badge(b)) === bOld, `${await badge(b)} vs ${bOld}`);
  check('duplicate: no profile was saved (none before)', (await storedProfile(b)) === null, JSON.stringify(await storedProfile(b)));

  // 4. Phone width: the toast fits on screen.
  const ctxP = await browser.newContext({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
  await ctxP.addInitScript(seen);
  const p = await ctxP.newPage();
  await p.goto(`${server.base}/join/${code}`);
  await until(() => p.evaluate(() => !!document.querySelector('.mobile-profile input')), 'the phone studio', 30_000);
  await sleep(1500);
  // The phone way in: the quickbar's Tools button opens the sheet; "You" is in it.
  await p.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).click();
  await sleep(800);
  await p.locator('.mobile-profile input[type="text"]').scrollIntoViewIfNeeded();
  const phoneInput = p.locator('.mobile-profile input[type="text"]');
  const usable = await phoneInput.isVisible().catch(() => false);
  if (usable) {
    await phoneInput.fill('police');
    await p.locator('.mobile-profile .primary-action').click();
    const toast3 = await until(async () => { const t = await toastText(p); return t.includes('Name not changed') && t; }, 'the phone toast');
    const box = await p.locator('.save-toast').boundingBox();
    check('phone: toast shown and inside 375 px', box && box.x >= 0 && box.x + box.width <= 375, `${toast3} @ ${JSON.stringify(box)}`);
    check('phone: name field reset to the kept name', (await phoneInput.inputValue()) !== 'police', await phoneInput.inputValue());
  } else {
    check('phone: profile section reachable (open the tools sheet first)', false, 'input not visible');
  }
} catch (error) {
  check('script ran to the end', false, error?.stack || String(error));
} finally {
  await browser?.close().catch(() => {});
  await server?.stop().catch(() => {});
  rmSync(TMP, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
