// The What's new data (src/data/news.js) must be honest: valid shape, newest first, plain text,
// internal links, and every entry dated by the commit or release record it cites.
//   node --test test/news-data.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { NEWS_ENTRIES, COMING_NEXT, NEWS_META } from '../src/data/news.js';
import { LEGACY_PAGE_META } from '../src/data/legacyPageMeta.js';
import { validateNews, groupByMonth, shortNewsDate, entrySources, isRealDate } from '../src/utils/newsData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TODAY = '2026-11-26';
const good = () => ({
  id: 'sample-entry', date: '2026-11-20', title: 'A sample', body: 'Plain words about a change.',
  link: { href: '/gallery', label: 'See it' }, source: 'abcdef1',
});
const goodComing = () => ({ id: 'sample-next', title: 'Something underway', body: 'It will do a thing.', source: 'wip/bugs' });
const problemsFor = (entries, coming = [goodComing()]) => validateNews(entries, coming, { today: TODAY });
const fails = (entries, coming, pattern) => {
  const problems = problemsFor(entries, coming);
  assert.ok(problems.some((p) => pattern.test(p)), `expected a problem matching ${pattern}, got ${JSON.stringify(problems)}`);
};

test('the shipped data has no problems', () => {
  assert.deepEqual(validateNews(NEWS_ENTRIES, COMING_NEXT), []);
  assert.deepEqual(problemsFor([good()]), []);
});

test('ids are unique slugs, across entries and coming-next items', () => {
  fails([{ ...good(), id: 'Bad Id' }], undefined, /id must match/);
  fails([{ ...good(), id: 'ab' }], undefined, /id must match/);
  fails([good(), { ...good(), date: '2026-11-19' }], undefined, /duplicate id/);
  fails([good()], [{ ...goodComing(), id: 'sample-entry' }], /duplicate id/);
});

test('dates are real days, not in the future, newest first', () => {
  fails([{ ...good(), date: '2026-02-30' }], undefined, /real YYYY-MM-DD/);
  fails([{ ...good(), date: '26-11-20' }], undefined, /real YYYY-MM-DD/);
  fails([{ ...good(), date: '2026-11-27' }], undefined, /after today/);
  fails([{ ...good(), id: 'older', date: '2026-11-01' }, { ...good(), id: 'newer', date: '2026-11-02' }], undefined, /newest first/);
  assert.equal(isRealDate('2028-02-29'), true);
  assert.equal(isRealDate('2027-02-29'), false);
});

test('titles and bodies are short plain text', () => {
  fails([{ ...good(), title: 'x'.repeat(71) }], undefined, /title is 71 characters/);
  fails([{ ...good(), body: 'x'.repeat(361) }], undefined, /body is 361 characters/);
  fails([{ ...good(), body: 'Has <b>markup</b>' }], undefined, /plain text/);
  fails([{ ...good(), body: 'Go to https://example.test now' }], undefined, /URL/);
  fails([{ ...good(), title: '' }], undefined, /title is missing/);
});

test('links stay internal and public', () => {
  for (const href of ['https://example.test/', '/admin', '/admin/curator', '/watch/MAIN', '/join/ABC123', '/Gallery', 'gallery']) {
    fails([{ ...good(), link: { href, label: 'Go' } }], undefined, /link\.href/);
  }
  fails([{ ...good(), link: { href: '/gallery', label: '' } }], undefined, /link\.label is missing/);
  const noLink = good();
  delete noLink.link;
  assert.deepEqual(problemsFor([noLink]), []);
});

test('every entry cites a commit, commits, or a dated release record', () => {
  const noSource = good();
  delete noSource.source;
  fails([noSource], undefined, /source must be/);
  fails([{ ...good(), source: 'abc12' }], undefined, /source must be/);
  fails([{ ...good(), source: ['abcdef1', 'not-a-sha'] }], undefined, /source must be/);
  fails([{ ...good(), source: [] }], undefined, /source must be/);
  fails([{ ...good(), source: 'notes/release.md' }], undefined, /source must be/);
  fails([{ ...good(), source: 'docs/release-2026-11-19.md' }], undefined, /does not carry the date/);
  assert.deepEqual(problemsFor([{ ...good(), source: ['abcdef1', 'ABCDEF0'.toLowerCase()] }]), []);
  assert.deepEqual(problemsFor([{ ...good(), source: 'docs/release-2026-11-20.md' }]), []);
});

test('coming-next items have no date, a branch or spec source, and at most six', () => {
  fails([good()], [{ ...goodComing(), date: '2026-12-01' }], /never carry a date/);
  fails([good()], [{ ...goodComing(), body: 'Ready in December.' }], /must not name a date/);
  fails([good()], [{ ...goodComing(), body: 'Arriving soon.' }], /must not name a date/);
  fails([good()], [{ ...goodComing(), source: 'main' }], /wip\/<branch>/);
  fails([good()], [{ ...goodComing(), source: 'docs/specs/Site.md' }], /wip\/<branch>/);
  assert.deepEqual(problemsFor([good()], [{ ...goodComing(), source: 'docs/specs/site.md' }]), []);
  fails([good()], Array.from({ length: 7 }, (_, i) => ({ ...goodComing(), id: `next-${i}` })), /at most 6/);
  assert.deepEqual(problemsFor([good()], []), []);
});

test('the SPA title and description match the server\'s', () => {
  assert.deepEqual(LEGACY_PAGE_META['/news'], { title: NEWS_META.title, description: NEWS_META.description });
});

test('month grouping and short dates', () => {
  const groups = groupByMonth([{ date: '2026-11-25' }, { date: '2026-11-01' }, { date: '2026-10-28' }]);
  assert.deepEqual(groups.map((g) => [g.key, g.label, g.entries.length]), [['2026-11', 'November 2026', 2], ['2026-10', 'October 2026', 1]]);
  assert.equal(shortNewsDate('2026-11-04'), 'Nov 4');
  assert.equal(groupByMonth(NEWS_ENTRIES).reduce((n, g) => n + g.entries.length, 0), NEWS_ENTRIES.length);
});

// Honest dates: only in a full git checkout (the Docker image has no .git, a shallow clone lacks old commits).
const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let gitSkip = false;
if (!existsSync(path.join(ROOT, '.git'))) gitSkip = 'no .git in this checkout';
else {
  try { if (git('rev-parse', '--is-shallow-repository') !== 'false') gitSkip = 'shallow clone'; } catch { gitSkip = 'git is not available'; }
}

test('every cited commit is on this line and its date is the entry date', { skip: gitSkip }, () => {
  for (const e of NEWS_ENTRIES) {
    const sources = entrySources(e);
    if (sources.every((s) => /^[0-9a-f]{7,40}$/.test(s))) {
      const dates = sources.map((sha) => {
        assert.doesNotThrow(() => git('cat-file', '-e', `${sha}^{commit}`), `${e.id}: ${sha} is not a commit here`);
        assert.doesNotThrow(() => git('merge-base', '--is-ancestor', sha, 'HEAD'), `${e.id}: ${sha} is not an ancestor of HEAD`);
        return git('log', '-1', '--format=%cd', '--date=short', sha);
      });
      assert.equal(dates.sort().at(-1), e.date, `${e.id}: newest cited commit landed on ${dates.at(-1)}, entry says ${e.date}`);
    } else {
      assert.ok(existsSync(path.join(ROOT, e.source)), `${e.id}: ${e.source} does not exist`);
      assert.ok(e.source.includes(e.date), `${e.id}: ${e.source} does not carry ${e.date}`);
    }
  }
});

test('coming-next work exists and has not already landed', { skip: gitSkip }, (t) => {
  for (const c of COMING_NEXT) {
    if (c.source.startsWith('docs/')) {
      assert.ok(existsSync(path.join(ROOT, c.source)), `${c.id}: ${c.source} does not exist`);
      continue;
    }
    let ref = null;
    for (const candidate of [`refs/heads/${c.source}`, `refs/remotes/origin/${c.source}`]) {
      try { git('rev-parse', '--verify', '--quiet', candidate); ref = candidate; break; } catch { /* try the next */ }
    }
    // A fresh clone may not carry the work branch; that is not a lie, so only note it.
    if (!ref) { t.diagnostic(`${c.id}: branch ${c.source} is not in this clone; not checked`); continue; }
    let merged = true;
    try { git('merge-base', '--is-ancestor', ref, 'HEAD'); } catch { merged = false; }
    assert.equal(merged, false, `${c.id}: ${c.source} is already merged here; move it to NEWS_ENTRIES with the merge commit as its source`);
  }
});
