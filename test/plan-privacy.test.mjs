/* eslint-env node */
// A planned event's link is its only key (spec D18, 7.2): plan pages never load Google
// Analytics, and every link INTO a plan page from a page that may have loaded it is a
// full page load (a plain <a href>), never the in-app router, whose history change the
// analytics tag would report with the id. Source checks, like room-bots-pure reads
// server.js. No server.
//   node --test test/plan-privacy.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

// Run index.html's gtag snippet in a sandbox at `pathname`; report whether gtag.js was fetched.
function runGtag(pathname, { storageThrows = false, search = '' } = {}) {
  const html = read('index.html');
  const start = html.indexOf('<script>', html.indexOf('Google tag (gtag.js)'));
  const end = html.indexOf('</script>', start);
  const code = html.slice(start + '<script>'.length, end);
  assert.ok(code.includes('G-'), 'found the gtag snippet');
  const appended = [];
  const storage = storageThrows
    ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } }
    : { data: {}, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = String(v); }, removeItem(k) { delete this.data[k]; } };
  const window = { location: { pathname, search, hash: '', hostname: 'drawesome.art' }, localStorage: storage };
  const document = {
    createElement: () => ({}),
    head: { appendChild: (el) => appended.push(el) },
  };
  vm.runInNewContext(code, { window, document, URLSearchParams, Date, decodeURIComponent });
  return { loaded: appended.some((el) => String(el.src || '').includes('googletagmanager.com')), disabled: Object.keys(window).some((k) => k.startsWith('ga-disable-') && window[k] === true) };
}

test('index.html: the analytics tag is never fetched on a /plan/ page, even when storage is blocked', () => {
  assert.deepEqual(runGtag('/plan/Qm9vQmFyQmF6UXV4eXp6eQ'), { loaded: false, disabled: true });
  assert.deepEqual(runGtag('/plan/Qm9vQmFyQmF6UXV4eXp6eQ', { storageThrows: true }), { loaded: false, disabled: true });
  assert.deepEqual(runGtag('/plan/Qm9vQmFyQmF6UXV4eXp6eQ', { search: '?ga=on' }), { loaded: false, disabled: true });
  // Nor on a page whose address carries a plan id, such as the plan page's "Sign in to save
  // it" link, encoded, unencoded or encoded twice (fix round 1, D2).
  for (const search of [
    '?mode=login&return=%2Fplan%2FQm9vQmFyQmF6UXV4eXp6eQ', '?mode=login&return=/plan/Qm9vQmFyQmF6UXV4eXp6eQ',
    '?mode=login&return=%252Fplan%252FQm9vQmFyQmF6UXV4eXp6eQ', '?return=%2Fplan%2Fx&bad=%E0%A4%A',
  ]) {
    assert.deepEqual(runGtag('/signup', { search }), { loaded: false, disabled: true }, search);
    assert.deepEqual(runGtag('/signup', { search, storageThrows: true }), { loaded: false, disabled: true }, search);
  }
  assert.equal(runGtag('/signup', { search: '?mode=login&return=%2Fevents' }).loaded, true);
  assert.equal(runGtag('/signup', { search: '?return=%2Fplanet' }).loaded, true);
  // Everywhere else it behaves as before.
  assert.equal(runGtag('/events').loaded, true);
  assert.equal(runGtag('/planet').loaded, true);
});

// Every line of a component that builds a /plan/ link: it must be a plain <a href>.
function planLinkLines(source) {
  return source.split('\n').filter((line) => /planHref\(|["'`]\/plan\//.test(line) && !/^\s*(\/\/|\*|import )/.test(line));
}

for (const file of ['src/components/EventsPage.jsx', 'src/components/PlanEventSheet.jsx']) {
  test(`${file}: plan links are plain <a href>, never the in-app router`, () => {
    const lines = planLinkLines(read(file));
    assert.ok(lines.some((line) => /<a [^>]*href=\{planHref\(/.test(line)), 'the file links to plan pages with a plain <a href>');
    for (const line of lines) {
      // A plan link is either a plain anchor or a string shown or copied as text.
      assert.ok(/<a [^>]*href=\{planHref\(/.test(line) || !/href=|<DiscoveryLink/.test(line), line.trim());
      assert.doesNotMatch(line, /onNavigate|DiscoveryLink|navigate\(|pushState|location\.(assign|href\s*=)/, line.trim());
    }
  });
}

test('the shared helper builds /plan/<id> links, and signing in returns to a plan page with a full page load', async () => {
  const { planHref } = await import('../src/utils/planApi.js');
  assert.equal(planHref('Qm9vQmFyQmF6UXV4eXp6eQ'), '/plan/Qm9vQmFyQmF6UXV4eXp6eQ');
  const signup = read('src/components/SignupPage.jsx');
  assert.match(signup, /path\.startsWith\("\/plan\/"\) \? window\.location\.assign\(path\)/);
  assert.doesNotMatch(signup, /onNavigate\(afterAuthPath/);
  assert.doesNotMatch(signup, /onNavigate\(returnPath/);
});

test('the plan page and the studio never put a plan link through the router either', () => {
  for (const file of ['src/components/PlannedEventPage.jsx', 'src/App.jsx']) {
    for (const line of planLinkLines(read(file))) {
      assert.doesNotMatch(line, /onNavigate\(|navigate\(|pushState/, `${file}: ${line.trim()}`);
    }
  }
});
