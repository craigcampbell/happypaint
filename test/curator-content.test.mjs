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

test('copy that names or links to the retired October event reads as the page default; other edits stay', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createCurator } = await import('../server/curator.js');
  // The event page left the allowed links with the event (2026-11-29).
  assert.equal(validateCuratorContent('events', { ...getCuratorDefaults('events'), ctaHref: '/inktober' }).ok, false);
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-curator-'));
  try {
    const page = (content) => ({ draft: content, published: content, updatedAt: null, publishedAt: null });
    const pages = Object.fromEntries(Object.keys(CURATOR_PAGES).map((key) => [key, page(getCuratorDefaults(key))]));
    const ownHome = { ...getCuratorDefaults('home'), title: 'Our own\nhome words.' };
    const namedGallery = { ...getCuratorDefaults('gallery'), description: 'Ink drawings from Inktober and more.', palette: 'acid' };
    const linkedEvents = { ...getCuratorDefaults('events'), title: 'Ink all\nmonth.', ctaLabel: 'See the prompts', ctaHref: '/inktober', art: 'orbit' };
    writeFileSync(join(dir, '.curator.json'), JSON.stringify({ revision: 7, pages: { ...pages, home: page(ownHome), gallery: page(namedGallery), events: page(linkedEvents) } }));
    const curator = createCurator({ dataDir: dir });
    const published = curator.published();
    assert.equal(published.revision, 7, 'the store itself is still read, not replaced by defaults');
    assert.deepEqual(published.pages.home, ownHome, 'an edit that does not name the event stays');
    assert.deepEqual(published.pages.gallery, { ...getCuratorDefaults('gallery'), palette: 'acid', art: namedGallery.art });
    assert.deepEqual(published.pages.events, { ...getCuratorDefaults('events'), palette: linkedEvents.palette, art: 'orbit' });
    assert.doesNotMatch(JSON.stringify(published), /inktober/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
