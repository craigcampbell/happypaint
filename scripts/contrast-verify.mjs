/* global document, getComputedStyle, NodeFilter, scrollX, scrollY, innerWidth, innerHeight, localStorage */
// Measure the WCAG 2.x contrast of every visible text on the public pages (or only in the site footer),
// at phone and desktop width, in the light and dark color schemes, and optionally the keyboard focus rings.
//
//   node scripts/contrast-verify.mjs http://127.0.0.1:<port> [--scope footer|page] [--light-only|--dark-only]
//        [--focus] [--out report.json] [--local-storage state.json] [--allow-origin http://127.0.0.1:<port>]
//        [--widths 390,1440] [route ...]
//
// Point it at a scratch server built from this checkout (npm run build, then node server.js with its own
// PORT and DATA_DIR), never at the live site.
//
// Text: foreground alpha-composited over the stack of ancestor background colors and multiplied by ancestor
// opacity; large text is 24px, or 18.66px at weight 700+ (needs 3:1, else 4.5:1). Text inside a disabled
// control is reported but not failed (the WCAG 1.4.3 exemption). Text with an ancestor background image or
// gradient is re-measured from pixels: the text is hidden, each line box is screenshotted, and the 10th
// percentile of the contrast against those pixels is used.
//
// --focus: presses Tab up to 70 times from the top of each page (and again from the footer's first link, so
// long pages still reach it) and measures each focused element's outline against the ground around it
// (WCAG 1.4.11 asks 3:1). With --scope footer only rings inside the footer can fail. Elements with no outline,
// the browser's own "auto" ring, or a ring over an image are listed as "check" (they may use a border or a
// shadow) and do not fail.
//
// --local-storage: a JSON file of { key: string value } written into localStorage before every page loads
// (a signed-in session shim, for example). --allow-origin: one more loopback origin whose requests are not
// aborted (a local mock account service); every other cross-origin request is. --widths: the viewport widths
// (default 390 and 1440; phones get 844 px of height, wider screens 900).
//
// The last lines are the totals and, as the older footer script printed, "FAILING: none" or
// "FAILING: <width> <route>, ..." (every width and route with a text or focus-ring failure).
//
// Exits 1 on any failure, 2 on bad usage.
import fs from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';

const DEFAULT_ROUTES = [
  '/', '/about', '/privacy', '/contact', '/signup', '/me', '/messages', '/friends', '/rooms', '/studios',
  '/gallery', '/events', '/events/little-joys', '/events/draw-for-rhoam', '/wall', '/sketchbook',
  '/sketchbook/abc123', '/sketchbook/invite/xyz', '/inktober', '/planet', '/play/messy-bots', '/safety',
  '/parents', '/coloring-book', '/jam-pass', '/faq', '/live/MAIN', '/news',
];
let VIEWPORTS = [['390', { width: 390, height: 844 }], ['1440', { width: 1440, height: 900 }]];
const TABS = 70;

function usage(msg) {
  if (msg) console.error(msg);
  console.error('usage: node scripts/contrast-verify.mjs http://127.0.0.1:<scratch port> [--scope footer|page] [--light-only|--dark-only] [--focus] [--out report.json] [--local-storage state.json] [--allow-origin http://127.0.0.1:<port>] [--widths 390,1440] [route ...]');
  process.exit(2);
}

const args = process.argv.slice(2);
const BASE = (args.shift() || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(BASE)) usage();
if (/:(8787|8090|8931)\b|drawesome\.art/i.test(BASE)) usage('refusing to run against the live site or its services');
let scope = 'page';
let schemes = ['light', 'dark'];
let focus = false;
let out = null;
let storage = null;
const allowed = new Set();
const routes = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--scope') { scope = args[++i]; if (!['footer', 'page'].includes(scope)) usage('--scope is footer or page'); }
  else if (a === '--light-only') schemes = ['light'];
  else if (a === '--dark-only') schemes = ['dark'];
  else if (a === '--focus') focus = true;
  else if (a === '--out') out = args[++i];
  else if (a === '--local-storage') {
    try { storage = JSON.parse(fs.readFileSync(args[++i], 'utf8')); } catch { usage('--local-storage needs a readable JSON file'); }
    if (!storage || typeof storage !== 'object' || Array.isArray(storage)) usage('--local-storage is a JSON object of key: value');
  } else if (a === '--allow-origin') {
    let extra = null;
    try { extra = new URL(args[++i]); } catch { usage('--allow-origin needs a URL'); }
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(extra.hostname) || /^(8787|8090|8931)$/.test(extra.port)) usage('--allow-origin is a loopback scratch origin only');
    allowed.add(extra.origin);
  }
  else if (a === '--widths') {
    const widths = String(args[++i] || '').split(',').map((w) => Number(w.trim()));
    if (!widths.length || widths.some((w) => !Number.isInteger(w) || w < 240 || w > 3840)) usage('--widths is a comma list of pixel widths');
    VIEWPORTS = widths.map((w) => [String(w), { width: w, height: w < 600 ? 844 : 900 }]);
  }
  else if (a.startsWith('--')) usage(`unknown option ${a}`);
  else routes.push(a.startsWith('/') ? a : `/${a}`);
}
if (!routes.length) routes.push(...DEFAULT_ROUTES);
const ORIGIN = new URL(BASE).origin;

const lumN = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const contrast = (a, b) => { const x = lumN(a), y = lumN(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// Runs in the page. Shared color helpers are defined inside each evaluated function because
// page.evaluate serializes only the function itself.
function measureText(scopeName) {
  const parse = (c) => {
    const m = String(c).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top, under) => {
    const a = top.a + under.a * (1 - top.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    const ch = (k) => (top[k] * top.a + under[k] * under.a * (1 - top.a)) / a;
    return { r: ch('r'), g: ch('g'), b: ch('b'), a };
  };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = ({ r, g, b }) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const groundOf = (start) => {
    const stack = [];
    let image = false;
    for (let n = start; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') image = true;
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = stack.length - 1; i >= 0; i--) bg = over(stack[i], bg);
    return { bg, image };
  };
  const pathOf = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && parts.length < 4; n = n.parentElement) {
      let s = n.tagName.toLowerCase();
      if (n.classList.length) s += '.' + [...n.classList].slice(0, 2).join('.');
      parts.unshift(s);
      if (n.matches('footer, main, header, nav')) break;
    }
    return parts.join(' > ');
  };
  const footer = document.querySelector('footer.site-footer');
  const root = scopeName === 'footer' ? footer : document.body;
  if (!root) return { missing: true, items: [] };
  const items = [];
  const seen = new Set();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (!t.textContent.trim()) continue;
    const el = t.parentElement;
    if (!el || seen.has(el)) continue;
    seen.add(el);
    if (el.closest('script, style, noscript, template, [aria-hidden="true"], .sr-only, .visually-hidden')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    let op = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) op *= Number(getComputedStyle(n).opacity || 1);
    if (op === 0) continue;
    const fill = cs.webkitTextFillColor && cs.webkitTextFillColor !== cs.color ? cs.webkitTextFillColor : cs.color;
    let fg = parse(fill) || { r: 0, g: 0, b: 0, a: 1 };
    const { bg, image } = groundOf(el);
    fg = over({ ...fg, a: fg.a * op }, bg);
    const size = parseFloat(cs.fontSize);
    const weight = Number(cs.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const need = large ? 3 : 4.5;
    const r = ratio(fg, bg);
    const disabled = Boolean(el.closest('button:disabled, input:disabled, select:disabled, textarea:disabled, fieldset:disabled, [aria-disabled="true"]'));
    const sid = `cv${items.length}`;
    el.setAttribute('data-cv', sid);
    items.push({
      sid, disabled, fgRgb: fg, inFooter: Boolean(footer && footer.contains(el)),
      path: pathOf(el), text: t.textContent.trim().slice(0, 40),
      fg: hex(fg), bg: hex(bg), ratio: Math.round(r * 100) / 100, need, pass: r >= need || disabled, image,
      size, weight, box: { x: rect.x + scrollX, y: rect.y + scrollY, w: rect.width, h: rect.height },
    });
  }
  return { missing: false, footer: Boolean(footer), items };
}

function measureFocused() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  if (!el.matches(':focus-visible')) return { skip: true };
  const parse = (c) => {
    const m = String(c).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top, under) => {
    const a = top.a + under.a * (1 - top.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    const ch = (k) => (top[k] * top.a + under[k] * under.a * (1 - top.a)) / a;
    return { r: ch('r'), g: ch('g'), b: ch('b'), a };
  };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const hex = ({ r, g, b }) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const groundOf = (start) => {
    const stack = [];
    let image = false;
    for (let n = start; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') image = true;
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = stack.length - 1; i >= 0; i--) bg = over(stack[i], bg);
    return { bg, image };
  };
  const cs = getComputedStyle(el);
  const where = el.closest('footer.site-footer') ? 'footer' : el.closest('nav') ? 'nav' : 'main';
  const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 32);
  const key = `${where}|${el.tagName}|${label}|${el.className && typeof el.className === 'string' ? el.className.slice(0, 40) : ''}`;
  const width = parseFloat(cs.outlineWidth) || 0;
  if (cs.outlineStyle === 'none' || width === 0) return { key, where, label, outline: 'none', status: 'check' };
  if (cs.outlineStyle === 'auto') return { key, where, label, outline: `auto ${cs.outlineColor}`, status: 'check' };
  // A ring drawn outside the element sits on the parent's ground; one drawn inside sits on the element's.
  const inside = parseFloat(cs.outlineOffset) < 0;
  const { bg, image } = groundOf(inside ? el : el.parentElement);
  const oc = parse(cs.outlineColor) || { r: 0, g: 0, b: 0, a: 1 };
  const ring = over(oc, bg);
  const x = lum(ring), y = lum(bg);
  const r = Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100;
  return {
    key, where, label, outline: `${cs.outlineWidth} ${cs.outlineStyle} ${hex(ring)}`, ground: hex(bg), ratio: r,
    status: image ? 'check' : r >= 3 ? 'pass' : 'fail', image,
  };
}

function focusFooterStart() {
  const footer = document.querySelector('footer.site-footer');
  if (!footer) return false;
  const first = footer.querySelector('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])');
  if (!first) return false;
  first.focus();
  return document.activeElement === first;
}

async function pixelRemeasure(page, it) {
  const boxes = await page.evaluate((sid) => {
    const el = document.querySelector(`[data-cv="${sid}"]`);
    if (!el) return [];
    el.scrollIntoView({ block: 'center' });
    el.style.setProperty('color', 'transparent', 'important');
    el.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
    el.style.setProperty('text-shadow', 'none', 'important');
    return [...el.getClientRects()].map((r) => ({ x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(r.width, innerWidth - Math.max(0, r.x)), height: Math.min(r.height, innerHeight - Math.max(0, r.y)) }))
      .filter((b) => b.width >= 2 && b.height >= 2);
  }, it.sid);
  if (!boxes.length) return;
  await page.waitForTimeout(30);
  const pngs = [];
  for (const box of boxes) pngs.push(await page.screenshot({ clip: box }));
  await page.evaluate((sid) => {
    const el = document.querySelector(`[data-cv="${sid}"]`);
    if (el) { el.style.removeProperty('color'); el.style.removeProperty('-webkit-text-fill-color'); el.style.removeProperty('text-shadow'); }
  }, it.sid);
  const ratios = [];
  for (const png of pngs) {
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    for (let p = 0; p < data.length; p += info.channels) ratios.push(contrast(it.fgRgb, { r: data[p], g: data[p + 1], b: data[p + 2] }));
  }
  if (!ratios.length) return;
  ratios.sort((a, b) => a - b);
  const p10 = ratios[Math.floor(ratios.length * 0.1)];
  const med = ratios[Math.floor(ratios.length * 0.5)];
  it.pixel = { p10: Math.round(p10 * 100) / 100, median: Math.round(med * 100) / 100 };
  it.ratio = it.pixel.p10;
  it.pass = it.disabled || p10 >= it.need;
}

async function load(page, route) {
  try { await page.goto(BASE + route, { waitUntil: 'networkidle', timeout: 20000 }); } catch { /* measure what loaded */ }
  await page.waitForTimeout(600);
}

async function focusPass(page, route, vpName) {
  const seen = new Map();
  const record = (m) => { if (m && !m.skip && !seen.has(m.key)) seen.set(m.key, m); };
  for (let i = 0; i < TABS; i++) {
    await page.keyboard.press('Tab');
    record(await page.evaluate(measureFocused));
  }
  // Long pages: start again at the footer's first link so its rings are always measured.
  if (await page.evaluate(focusFooterStart)) {
    record(await page.evaluate(measureFocused));
    for (let i = 0; i < TABS; i++) {
      await page.keyboard.press('Tab');
      const m = await page.evaluate(measureFocused);
      if (!m || m.skip || m.where !== 'footer') break;
      record(m);
    }
  }
  const rings = [...seen.values()];
  const inScope = (m) => scope === 'page' || m.where === 'footer';
  const fails = rings.filter((m) => m.status === 'fail' && inScope(m));
  const checks = rings.filter((m) => m.status === 'check' && inScope(m));
  const footerRings = rings.filter((m) => m.where === 'footer').length;
  return { route, viewport: vpName, rings, fails, checks, footerRings };
}

const browser = await chromium.launch();
const report = { base: BASE, scope, schemes, focus, text: [], focusRings: [] };
let textFails = 0;
let ringFails = 0;
const failing = new Set(); // '<width> <route>'
for (const route of routes) {
  for (const [vpName, vp] of VIEWPORTS) {
    for (const scheme of schemes) {
      const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, colorScheme: scheme, reducedMotion: 'reduce' });
      await ctx.route((url) => url.origin !== ORIGIN && !allowed.has(url.origin), (r) => r.abort());
      if (storage) await ctx.addInitScript((pairs) => { for (const [k, v] of Object.entries(pairs)) localStorage.setItem(k, String(v)); }, storage);
      const page = await ctx.newPage();
      await load(page, route);
      await page.evaluate(() => document.querySelector('footer.site-footer')?.scrollIntoView());
      await page.waitForTimeout(250);
      const res = await page.evaluate(measureText, scope);
      for (const it of res.items.filter((i) => i.image)) await pixelRemeasure(page, it);
      const bad = res.items.filter((i) => !i.pass);
      textFails += bad.length;
      if (bad.length) failing.add(`${vpName} ${route}`);
      const worst = res.items.reduce((m, i) => Math.min(m, i.ratio), Infinity);
      const exempt = res.items.filter((i) => i.disabled && i.ratio < i.need).length;
      console.log(`${route.padEnd(24)} ${vpName.padEnd(4)} ${scheme.padEnd(5)} ${res.missing ? 'NO FOOTER' : `texts ${String(res.items.length).padStart(3)} fail ${bad.length} worst ${worst === Infinity ? '-' : worst}${exempt ? ` (disabled, exempt: ${exempt})` : ''}`}`);
      for (const b of bad.slice(0, 6)) console.log(`    FAIL ${b.ratio}:1 < ${b.need} ${b.fg} on ${b.bg} "${b.text}" ${b.path}`);
      report.text.push({ route, viewport: vpName, scheme, missing: res.missing, items: res.items.map((i) => { const rest = { ...i }; delete rest.fgRgb; delete rest.sid; return rest; }) });
      if (focus && scheme === schemes[0]) {
        const f = await focusPass(page, route, vpName);
        ringFails += f.fails.length;
        if (f.fails.length) failing.add(`${vpName} ${route}`);
        console.log(`${route.padEnd(24)} ${vpName.padEnd(4)} focus rings ${f.rings.length} (footer ${f.footerRings}) fail ${f.fails.length} check ${f.checks.length}`);
        for (const b of f.fails) console.log(`    RING FAIL ${b.where} ${b.ratio}:1 ${b.outline} on ${b.ground} "${b.label}"`);
        report.focusRings.push(f);
      }
      await ctx.close();
    }
  }
}
await browser.close();
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1));
console.log(`text failures: ${textFails}${focus ? `; focus-ring failures: ${ringFails}` : ''} (${routes.length} routes x ${VIEWPORTS.length} widths x ${schemes.length} schemes, scope ${scope})`);
console.log('FAILING:', failing.size ? [...failing].join(', ') : 'none');
process.exit(textFails || ringFails ? 1 : 0);
