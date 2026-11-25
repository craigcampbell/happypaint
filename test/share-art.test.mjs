import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Importing must not touch window, document or navigator (none exist in Node).
const mod = await import('../src/utils/shareArt.js');
const {
  SHARE_BAND, bandHeight, shareCaption, xPostIntent, shareFileName,
  canShareFile, prefersShareSheet, shareFile, copyText,
} = mod;

test('the module imports in Node and exports the whole share util', () => {
  for (const name of ['bandHeight', 'shareCaption', 'xPostIntent', 'shareFileName', 'renderShareImage',
    'canShareFile', 'prefersShareSheet', 'shareFile', 'downloadBlob', 'copyText']) {
    assert.equal(typeof mod[name], 'function', name);
  }
  assert.deepEqual(SHARE_BAND, { ratio: 0.045, min: 44, max: 96, paper: '#fffdf4', ink: '#181916', text: 'drawesome.art' });
});

test('shareCaption names the title or says Drawn on Drawesome', () => {
  assert.equal(shareCaption({ title: 'Sunny Cat' }), '“Sunny Cat”, drawn on Drawesome');
  assert.equal(shareCaption({ title: '  Two   words ' }), '“Two words”, drawn on Drawesome');
  assert.equal(shareCaption({ title: '' }), 'Drawn on Drawesome');
  assert.equal(shareCaption({ title: '   ' }), 'Drawn on Drawesome');
  assert.equal(shareCaption({}), 'Drawn on Drawesome');
  assert.equal(shareCaption(), 'Drawn on Drawesome');
  assert.equal(shareCaption({ title: 42 }), 'Drawn on Drawesome');
});

test('xPostIntent builds the X composer URL, with url only when given', () => {
  assert.equal(xPostIntent({ text: 'Drawn on Drawesome' }), 'https://x.com/intent/post?text=Drawn%20on%20Drawesome');
  assert.equal(xPostIntent({ text: 'hi', url: '' }), 'https://x.com/intent/post?text=hi');
  assert.equal(
    xPostIntent({ text: 'Drawn on Drawesome', url: 'https://drawesome.art/wall/wp_abc' }),
    'https://x.com/intent/post?text=Drawn%20on%20Drawesome&url=https%3A%2F%2Fdrawesome.art%2Fwall%2Fwp_abc',
  );
  // Quotes, ampersand, hash and emoji are encoded and survive a round trip.
  const text = '“Cats & Dogs” #1 🎨, drawn on Drawesome';
  const url = 'https://drawesome.art/wall/wp_a?x=1&y=2#top';
  const built = xPostIntent({ text, url });
  assert.ok(built.startsWith('https://x.com/intent/post?text='));
  assert.ok(!built.slice('https://x.com/intent/post?'.length).includes('#'), 'no raw # (it would end the query)');
  assert.ok(built.includes('%26') && built.includes('%23') && built.includes('%E2%80%9C') && built.includes('%F0%9F%8E%A8'));
  const parsed = new URL(built);
  assert.equal(parsed.origin, 'https://x.com');
  assert.equal(parsed.pathname, '/intent/post');
  assert.deepEqual([...parsed.searchParams.keys()], ['text', 'url']);
  assert.equal(parsed.searchParams.get('text'), text);
  assert.equal(parsed.searchParams.get('url'), url);
  assert.equal(xPostIntent(), 'https://x.com/intent/post?text=');
});

test('shareFileName stamps the calendar day and picks the extension by mime', () => {
  const day = new Date(2026, 10, 23, 15, 4, 5); // local time, 23 Nov 2026
  assert.equal(shareFileName('drawesome-art', 'image/png', day), 'drawesome-art-20261123.png');
  assert.equal(shareFileName('drawesome-art', 'image/jpeg', day), 'drawesome-art-20261123.jpg');
  assert.equal(shareFileName('drawesome-art', 'image/webp', day), 'drawesome-art-20261123.png');
  assert.equal(shareFileName('drawesome-art', undefined, new Date(2027, 0, 5)), 'drawesome-art-20270105.png');
  assert.equal(shareFileName('', 'image/png', day), 'drawesome-art-20261123.png');
  assert.equal(shareFileName('My Art/../x', 'image/png', day), 'my-art-x-20261123.png');
  assert.match(shareFileName(), /^drawesome-art-\d{8}\.png$/);
});

test('bandHeight is 4.5 % of the width, clamped to 44..96', () => {
  assert.equal(bandHeight(1600), 72);
  assert.equal(bandHeight(1152), 52);
  assert.equal(bandHeight(384), 44);
  assert.equal(bandHeight(0), 44);
  assert.equal(bandHeight(977), 44);
  assert.equal(bandHeight(2133), 96);
  assert.equal(bandHeight(4000), 96);
  assert.equal(bandHeight(undefined), 44);
});

test('browser-only helpers fail soft where there is no browser', async () => {
  assert.equal(canShareFile({}), false);
  assert.equal(prefersShareSheet({}), false);
  assert.equal(await shareFile({}, {}), 'unsupported');
  assert.equal(await copyText('x'), false);
});

test('the share util stays separate from the invite card and the video encoder', () => {
  const source = readFileSync(new URL('../src/utils/shareArt.js', import.meta.url), 'utf8');
  assert.ok(!/from\s+["'][^"']*(inviteCard|replayShare)/.test(source));
  assert.ok(source.includes('/icon-192.png'), 'the brand mark is the same-origin PNG icon');
  assert.ok(!/brand-mark\.svg/.test(source));
});
