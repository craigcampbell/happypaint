// Crawlable HTML for /news (server/newsSeo.js).   node --test test/news-seo.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderNewsLanding } from '../server/newsSeo.js';
import { NEWS_ENTRIES, COMING_NEXT } from '../src/data/news.js';

const count = (html, re) => (html.match(re) || []).length;

test('/news renders one h1, the coming-next list and an article with a time per entry', () => {
  const html = renderNewsLanding('/news');
  assert.match(html, /^<main class="route-status" data-news-landing>/);
  assert.equal(count(html, /<h1>/g), 1);
  assert.equal(count(html, /<article id="[a-z0-9-]+">/g), NEWS_ENTRIES.length);
  assert.equal(count(html, /<time datetime="\d{4}-\d{2}-\d{2}">/g), NEWS_ENTRIES.length);
  for (const e of NEWS_ENTRIES) {
    assert.ok(html.includes(`<article id="${e.id}"><time datetime="${e.date}">`), `${e.id} is rendered with its date`);
    if (e.link) assert.ok(html.includes(`<a href="${e.link.href}">`), `${e.id} links to ${e.link.href}`);
  }
  // The aside is there exactly when something is coming next (the list can be empty after a merge).
  if (COMING_NEXT.length) assert.match(html, /<h2>Coming next<\/h2>/);
  else assert.doesNotMatch(html, /Coming next/);
  for (const c of COMING_NEXT) assert.ok(html.includes(c.title.replace(/'/g, '&#39;')), `${c.id} is listed`);
  const sample = renderNewsLanding('/news', { coming: [{ id: 'sample-next', title: "Something we're building", body: 'It will do a thing.', source: 'wip/x' }] });
  assert.match(sample, /<h2>Coming next<\/h2>/);
  assert.ok(sample.includes('<h3>Something we&#39;re building</h3>'), 'a coming-next item is listed');
  assert.match(html, /<h2>November 2026<\/h2>/);
  assert.match(html, /<a href="\/">Drawesome<\/a>/);
});

test('every string is escaped and unsafe links are dropped', () => {
  const html = renderNewsLanding('/news', {
    entries: [{ id: 'x-test', date: '2026-11-20', title: '<script>alert(1)</script>', body: 'A & "B"', link: { href: 'javascript:alert(1)', label: 'bad' }, source: 'abcdef1' }],
    coming: [{ id: 'y-test', title: '<img src=x onerror=1>', body: 'ok', source: 'wip/x' }],
  });
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /A &amp; &quot;B&quot;/);
});

test('only /news renders; a trailing slash and a query still do', () => {
  assert.equal(renderNewsLanding('/about'), '');
  assert.equal(renderNewsLanding('/'), '');
  assert.equal(renderNewsLanding('/newsletter'), '');
  assert.equal(renderNewsLanding('/news/other'), '');
  assert.ok(renderNewsLanding('/news/').length > 0);
  assert.ok(renderNewsLanding('/news?x=1').length > 0);
});

test('no aside when nothing is coming next', () => {
  assert.doesNotMatch(renderNewsLanding('/news', { coming: [] }), /Coming next/);
  assert.doesNotMatch(renderNewsLanding('/news', { coming: [] }), /what we're building now/, 'the lead only promises a list that is there');
});
