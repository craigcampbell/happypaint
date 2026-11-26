import test from 'node:test';
import assert from 'node:assert/strict';
import { CURATOR_PAGES, validateCuratorContent, getCuratorDefaults } from '../src/data/curatorContent.js';

test('curator edits are bounded structured content for existing discovery routes', () => {
  assert.deepEqual(Object.keys(CURATOR_PAGES), ['home', 'gallery', 'events', 'studios']);
  const content = getCuratorDefaults('home');
  assert.equal(validateCuratorContent('home', content).ok, true);
  assert.equal(validateCuratorContent('unknown', content).ok, false);
  assert.equal(validateCuratorContent('home', {...content, title: 'x'.repeat(121)}).ok, false);
  assert.equal(validateCuratorContent('home', {...content, ctaHref: 'javascript:alert(1)'}).ok, false);
  assert.equal(validateCuratorContent('home', {...content, html: '<script>x</script>'}).ok, false);
  assert.equal(validateCuratorContent('home', {...content, palette: 'anything'}).ok, false);
});

test('the events header names the drawing days, and an unedited older events header upgrades to it', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createCurator } = await import('../server/curator.js');
  const events = getCuratorDefaults('events');
  assert.deepEqual(events, {
    kicker: 'A reason to pick up a brush', title: 'Drawing\ndays.',
    description: 'Holidays, fan weeks and Drawesome days, each with an idea to draw. Draw your own privately, or join the shared room when a day has one.',
    note: '', ctaLabel: 'Open a blank canvas', ctaHref: '/draw', palette: 'paper', art: 'ink',
  });
  assert.equal(validateCuratorContent('events', events).ok, true);
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-curator-'));
  try {
    const old = { kicker: '', title: 'Drawing\ninvitations.', description: 'Choose a community prompt. Each invitation opens its own drawing activity and explains how to share your contribution.', note: '', ctaLabel: 'Explore Inktober', ctaHref: '/inktober', palette: 'acid', art: 'orbit' };
    const edited = { ...old, title: 'Our own\nwords.' };
    const page = (content) => ({ draft: content, published: content, updatedAt: null, publishedAt: null });
    const pages = Object.fromEntries(Object.keys(CURATOR_PAGES).map((key) => [key, page(getCuratorDefaults(key))]));
    writeFileSync(join(dir, '.curator.json'), JSON.stringify({ revision: 3, pages: { ...pages, events: { ...page(old), draft: edited } } }));
    const upgraded = createCurator({ dataDir: dir }).published().pages.events;
    assert.deepEqual(upgraded, { ...events, palette: 'acid', art: 'orbit' }, 'stock words upgrade; the editor\'s palette and art stay');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
