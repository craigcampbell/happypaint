// The operator switch for the homepage poster pictures: what POSTER_PICTURES
// becomes on the <html> tag of the served shell.
// Run: node --test test/poster-switch.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPosterSwitch, posterPicturesAttr } from '../server/posterSwitch.js';

test('unset, empty and "on" leave every picture allowed (no attribute)', () => {
  for (const value of [undefined, null, '', '   ', 'on', 'ON', 'all', 'true', '1']) {
    assert.equal(posterPicturesAttr(value), '', JSON.stringify(value));
  }
});

test('"off" in any case switches the pictures off', () => {
  for (const value of ['off', 'OFF', ' Off ', 'none', 'false', '0']) {
    assert.equal(posterPicturesAttr(value), ' data-poster-pictures="off"', JSON.stringify(value));
  }
});

test('a comma list keeps the ids, trimmed and lower-cased', () => {
  assert.equal(posterPicturesAttr('snail, whale'), ' data-poster-pictures="snail,whale"');
  assert.equal(posterPicturesAttr('Mona-Lisa'), ' data-poster-pictures="mona-lisa"');
  assert.equal(posterPicturesAttr('snail,,whale,'), ' data-poster-pictures="snail,whale"');
});

test('a value that cannot be read fails closed, and nothing but [a-z0-9,-] reaches the HTML', () => {
  assert.equal(posterPicturesAttr('<script>'), ' data-poster-pictures="off"');
  assert.equal(posterPicturesAttr('"><img src=x onerror=alert(1)>'), ' data-poster-pictures="off"');
  assert.equal(posterPicturesAttr('snail,"><b>,whale'), ' data-poster-pictures="snail,whale"');
  assert.equal(posterPicturesAttr('x'.repeat(33)), ' data-poster-pictures="off"');
  for (const value of ['<script>', 'a b', 'snail;whale', 'sn"ail,whale', '\u0000', 'ünïcode', 'a'.repeat(500), 'A,B,C']) {
    assert.match(posterPicturesAttr(value), /^ data-poster-pictures="[a-z0-9,-]+"$/, JSON.stringify(value));
  }
});

test('a list is cut to eight ids', () => {
  const nine = 'a,b,c,d,e,f,g,h,i';
  assert.equal(posterPicturesAttr(nine), ' data-poster-pictures="a,b,c,d,e,f,g,h"');
});

test('applyPosterSwitch leaves the shell byte-identical when the pictures are on', () => {
  const html = '<!doctype html>\n<html lang="en">\n  <head><title>x</title></head>\n  <body><div id="root"></div></body>\n</html>\n';
  for (const value of [undefined, '', 'on']) assert.equal(applyPosterSwitch(html, value), html);
});

test('applyPosterSwitch adds exactly one attribute to <html lang="en"> otherwise', () => {
  const html = '<!doctype html>\n<html lang="en">\n  <head><title>x</title></head>\n  <body><div id="root"></div><p>&lt;html&gt; is a tag</p></body>\n</html>\n';
  const off = applyPosterSwitch(html, 'off');
  assert.equal(off, html.replace('<html lang="en">', '<html data-poster-pictures="off" lang="en">'));
  assert.equal(off.split('data-poster-pictures').length, 2, 'one attribute');
  assert.equal(off.length, html.length + ' data-poster-pictures="off"'.length);
  const some = applyPosterSwitch(html, 'snail,whale');
  assert.ok(some.includes('<html data-poster-pictures="snail,whale" lang="en">'));
  // A "$" in the replacement must not be read as a pattern (it cannot get here, but the function does not rely on that).
  assert.equal(applyPosterSwitch('<html>', 'off'), '<html data-poster-pictures="off">');
  // No <html> tag at all: nothing to write on, nothing breaks.
  assert.equal(applyPosterSwitch('', 'off'), '');
});

test('the real shell: index.html gets the attribute on its <html> tag', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const off = applyPosterSwitch(html, 'off');
  assert.match(off, /<html data-poster-pictures="off" lang="en">/);
  assert.equal(off.replace(' data-poster-pictures="off"', ''), html);
});
