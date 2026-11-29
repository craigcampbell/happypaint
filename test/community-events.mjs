import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGallery, roomProfileFor } from '../server/artistRooms.js';

test('persisted gallery associations accept curated ids only', () => {
  assert.equal(normalizeGallery({ event: 'draw-for-rhoam' }).event, 'draw-for-rhoam');
  assert.equal(normalizeGallery({ event: 'made-up' }).event, null);
  assert.equal(normalizeGallery({ event: { id: 'little-joys' } }).event, null);
});

test('public studio profile exposes association, never owner identity or publication consent', () => {
  const room = { audience: 'artist_public', ownerProfileId: 'secret-account', gallery: { event: 'draw-for-rhoam', listed: false } };
  const profile = roomProfileFor(room);
  assert.equal(profile.event.id, 'draw-for-rhoam');
  assert.equal(JSON.stringify(profile).includes('secret-account'), false);
  assert.equal(Object.hasOwn(profile, 'listed'), false);
});

test('a studio that opted into the retired October event carries no event, and not its tag', () => {
  // The October event ended (2026-11-29): a stored opt-in and the event's id or tag add nothing.
  const state = { id: 'inktober-2026', day: 5, prompt: 'Test prompt' };
  const profile = roomProfileFor({ audience: 'artist_public', inktober: true, gallery: { event: 'inktober-2026', tags: ['inktober', 'ink'] } }, state);
  assert.equal(profile.event, null);
  assert.deepEqual(profile.tags, ['ink']);
  assert.equal(normalizeGallery({ event: 'inktober-2026' }).event, null);
});

test('studio profile carries owner handles only when given some (Connect)', () => {
  const room = { audience: 'artist_public', ownerProfileId: 'secret-account', gallery: { description: 'Harbours' } };
  assert.equal(Object.hasOwn(roomProfileFor(room), 'handles'), false);
  assert.equal(Object.hasOwn(roomProfileFor(room, null, {}), 'handles'), false);
  assert.deepEqual(roomProfileFor(room, null, { x: 'BluePaints' }).handles, { x: 'BluePaints' });
  assert.equal(roomProfileFor({ audience: 'friends' }, null, { x: 'BluePaints' }), null);
});
