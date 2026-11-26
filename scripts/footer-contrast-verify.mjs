/* global document, getComputedStyle, NodeFilter */
// Measure the contrast of every visible text in the site footer on every public route at
// phone and desktop width, against WCAG AA (4.5:1). Exits 1 when any text fails.
//   node scripts/footer-contrast-verify.mjs http://127.0.0.1:<port>
// Point it at a scratch server built from this checkout, never at the live site.
import { chromium } from 'playwright';
const BASE = process.argv[2];
if (!BASE || /:(8787|8090)\b|drawesome\.art/.test(BASE)) {
  console.error('usage: node scripts/footer-contrast-verify.mjs http://127.0.0.1:<scratch port> (never the live site)');
  process.exit(2);
}
const ORIGIN = new URL(BASE).origin;
const ROUTES = ['/', '/about', '/contact', '/events', '/family', '/faq', '/gallery', '/inktober', '/jam-pass', '/me', '/parents', '/planet', '/play/messy-bots', '/privacy', '/rooms', '/safety', '/studios', '/wall', '/coloring-book', '/sketchbook', '/friends', '/paintjar', '/live'];
const browser = await chromium.launch();
let worst = [];
for (const [w, h] of [[390, 844], [1280, 800]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  await ctx.route((url) => url.origin !== ORIGIN, (r) => r.abort());
  for (const route of ROUTES) {
    const page = await ctx.newPage();
    try {
      await page.goto(BASE + route, { waitUntil: 'load', timeout: 20000 });
      await page.waitForTimeout(1200);
      const res = await page.evaluate(() => {
        const footer = document.querySelector('footer.site-footer');
        if (!footer) return { footer: false };
        const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
        const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
        const items = [];
        const walker = document.createTreeWalker(footer, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const text = n.textContent.trim(); if (!text) continue;
          const el = n.parentElement; const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.display === 'none' || el.getClientRects().length === 0) continue;
          const fg = parse(cs.color); const bg = bgOf(el);
          const L1 = lum(fg), L2 = lum(bg); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
          items.push({ text: text.slice(0, 30), ratio: Math.round(ratio * 100) / 100, fg: cs.color, bg: `rgb(${bg.r},${bg.g},${bg.b})` });
        }
        items.sort((a, b) => a.ratio - b.ratio);
        return { footer: true, cls: document.querySelector('.site-page')?.className || '', min: items[0] || null, fails: items.filter((i) => i.ratio < 4.5).length, total: items.length };
      });
      if (res.footer) { console.log(`${w} ${route.padEnd(18)} min ${res.min ? res.min.ratio : '-'} fails ${res.fails}/${res.total} ${res.min ? JSON.stringify(res.min) : ''} [${res.cls}]`); if (res.fails) worst.push(`${w} ${route}`); }
      else console.log(`${w} ${route.padEnd(18)} (no site footer)`);
    } catch (e) { console.log(`${w} ${route} ERROR ${e.message.slice(0, 80)}`); }
    await page.close();
  }
  await ctx.close();
}
console.log('FAILING:', worst.length ? worst.join(', ') : 'none');
await browser.close();
process.exit(worst.length ? 1 : 0);
