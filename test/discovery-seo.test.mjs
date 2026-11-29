import test from 'node:test';
import assert from 'node:assert/strict';
import { getDiscoverySeo, DISCOVERY_PATHS } from '../src/data/discoverySeo.js';
import { renderDiscoveryLanding } from '../server/discoverySeo.js';

test('new discovery pages have unique canonical metadata without changing legacy URLs', () => {
  assert.deepEqual(DISCOVERY_PATHS, ['/friends', '/jam-pass', '/gallery', '/studios', '/events', '/draw', '/events/draw-for-rhoam', '/events/little-joys']);
  const titles = new Set(DISCOVERY_PATHS.map((path) => getDiscoverySeo(path).title));
  assert.equal(titles.size, DISCOVERY_PATHS.length);
  assert.equal(getDiscoverySeo('/events/no-such-event'), null);
  assert.equal(getDiscoverySeo('/gallery?event=little-joys').path, '/gallery');
  assert.equal(getDiscoverySeo('/draw?event=little-joys').path, '/draw');
  // The October ink event's landing retired on 2026-11-29: no metadata (the server moves the address to /gallery).
  assert.equal(getDiscoverySeo('/inktober'), null);
});

test('landing HTML has real crawlable links and escapes artwork text', () => {
  const html = renderDiscoveryLanding('/gallery', [{ id: 'wp_safe', title: '<script>bad</script>', artist: 'A & B', hidden: false }]);
  assert.match(html, /href="\/wall\/wp_safe"/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /href="\/events"/);
  assert.match(html, /href="\/studios"/);
  assert.match(html, /<h1>/);
});

test('sensitive landing is sourced and noncompetitive; hidden art never rendered', () => {
  const html = renderDiscoveryLanding('/events/draw-for-rhoam', [
    {id:'wp_hidden',title:'Secret title',artist:'Private name',hidden:true,event:'draw-for-rhoam'},
    {id:'wp_other',title:'Other event',artist:'A',event:'little-joys'},
  ]);
  assert.match(html, /independent community response/i);
  assert.match(html, /https:\/\/www.opb.org\//);
  assert.match(html, /\/draw\?event=draw-for-rhoam/);
  assert.doesNotMatch(html, /Secret title|Private name|Other event|leaderboard/i);
  assert.equal(renderDiscoveryLanding('/sketchbook/private', []), '');
});

test('events calendar: the upcoming list renders escaped, on /events only, and DISCOVERY_PATHS is unchanged', () => {
  const upcoming = [
    { title: "Valentine's Day <3", href: '/events/valentines-day', date: 'Sunday, February 14, 2027' },
    { title: 'Pi Day', href: '/events/pi-day', date: 'Sunday, March 14, 2027' },
  ];
  const html = renderDiscoveryLanding('/events', [], {}, { upcoming });
  assert.match(html, /<h2>Coming up on Drawesome<\/h2>/);
  assert.match(html, /<li><a href="\/events\/valentines-day">Valentine&#39;s Day &lt;3<\/a> Sunday, February 14, 2027<\/li>/);
  assert.doesNotMatch(html, /<3/);
  assert.ok(html.indexOf('Community drawing invitations') < html.indexOf('Coming up on Drawesome'), 'after the invitations list');
  for (const path of ['/gallery', '/draw', '/events/little-joys', '/studios']) {
    assert.doesNotMatch(renderDiscoveryLanding(path, [], {}, { upcoming }), /Coming up on Drawesome/, path);
  }
  assert.doesNotMatch(renderDiscoveryLanding('/events', [], {}, { upcoming: [] }), /Coming up on Drawesome/);
  assert.doesNotMatch(renderDiscoveryLanding('/events'), /Coming up on Drawesome/);
  assert.equal(DISCOVERY_PATHS.length, 8);
});
