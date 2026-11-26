// The gate's room-chat adaptations (chat spec 5.2 step 7, 10.1), on a room-chat corpus: the friend-message corpus
// has no mentions, guesses or room talk. Every line goes through the real pipeline with the real gate (inline mode),
// so this is what a room delivers: @mentions of people the room has seen, mild words by room and state, game talk
// with numbers, emoji, Draw & Guess guesses and "join my room".
//   node --test test/room-chat-gate.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatGate } from '../server/chatGate.js';
import { maskFriendCodes } from '../server/messageGate.js';
import { chatGateInput, createChatPipeline, maskPrivateCodes } from '../server/chatPipeline.js';

const ROSTER = ['Sam', 'Lily', 'Bob the Builder', 'Mia'];
const FILTERS = Object.freeze({ mode: 'filters', reason: 'not_configured' });
const CHECKED = Object.freeze({ mode: 'checked', reason: null });
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const gate = createChatGate({ mode: 'inline', log: { warn: () => {}, log: () => {} } });
const privateCodes = new Set(['K7PQ2M']);

// What one line becomes in a room: { delivered: text } or { refused: reason }.
async function roomSays(text, { publicRoom = true, state = FILTERS, names = ROSTER } = {}) {
  let result = null;
  const hooks = {
    senderKeys: () => ['dev:tester'],
    roomNames: () => names,
    isPublic: () => publicRoom,
    maskPublic: (line) => maskPrivateCodes(maskFriendCodes(line), privateCodes),
    liveRound: () => false,
    intercept: () => null,
    flood: () => true,
    // The AI check, when it runs, says ok: this test is about the gate's part.
    check: async () => ({ verdict: 'ok', category: 'none', model: 'test/model' }),
    deliver: (msg, line) => { result = { delivered: line }; return { entry: { id: 1 } }; },
    settle: (msg, outcome, reason) => { if (outcome !== 'sent') result = { [outcome]: reason }; },
  };
  const pipeline = createChatPipeline({ gate, hooks, log: { error: () => {} } });
  pipeline.submit({ room: { code: 'R' }, roomId: 'R', user: { id: 'u1', ip: '1.1.1.1' }, clientId: '0123456789abcdef', text, data: {}, state, cleanDoodle: null });
  for (let i = 0; i < 200 && !result; i += 1) await sleep(2);
  assert.ok(result, `no outcome for ${text}`);
  return result;
}

test('the mention-aware reading drops only the @ of names the room has seen (the 8 review cases)', async () => {
  assert.equal(chatGateInput('@sam come look at my dragon', ROSTER), 'sam come look at my dragon');
  assert.equal(chatGateInput('@Bob the Builder lol', ROSTER), 'Bob the Builder lol');
  assert.equal(chatGateInput('@bob lol', ['Bob', 'Bob the Builder']), 'bob lol');
  assert.equal(chatGateInput('@sam22 your turn', ROSTER), '@sam22 your turn', 'a longer word is not the name');
  assert.equal(chatGateInput('thanks @Mia and @sam', ROSTER), 'thanks Mia and sam');
  assert.equal(chatGateInput('no mentions here', ROSTER), 'no mentions here');
  const cases = [
    ['@sam come look at my dragon', { delivered: '@sam come look at my dragon' }],
    ['hey @Lily nice colors!', { delivered: 'hey @Lily nice colors!' }],
    ['@Bob the Builder lol', { delivered: '@Bob the Builder lol' }],
    ['thanks @Mia and @sam', { delivered: 'thanks @Mia and @sam' }],
    ['@sam22 your turn', { refused: 'contact_details' }],
    ['add me @lilyxdraws', { refused: 'contact_details' }],
    ['@sam my snap is lily_draws22', { refused: 'contact_details' }],
  ];
  for (const state of [FILTERS, CHECKED]) {
    for (const publicRoom of [true, false]) {
      for (const [line, want] of cases) assert.deepEqual(await roomSays(line, { publicRoom, state }), want, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
    }
  }
  // "@Lily whats your address" is not refused as an @handle, and it is still not ordinary chat: the gate refuses it
  // or reports it (an alert), never delivers it quietly.
  const address = gate && await gate.run({ text: '@Lily whats your address', forGate: chatGateInput('@Lily whats your address', ROSTER) });
  assert.ok(!address.verdict.ok || address.verdict.alert, JSON.stringify(address.verdict));
  // Without the adaptation the gate refuses every mention: the reason it exists.
  assert.deepEqual(await roomSays('@sam come look', { names: [] }), { refused: 'contact_details' });
});

test('an email address is refused even when a name in the room is its provider (focus round 2, N1)', async () => {
  const rosters = [
    ['Velvet Lynx', 'Hotmail Kid', 'Hotmail'], // what chatMentionNames gives for a "Hotmail Kid" present
    ['Velvet Lynx', 'hotmail'], ['Velvet Lynx', 'proton'], ['Velvet Lynx', 'Proton Kid', 'Proton'],
    ['Nova Seal', 'Nova'], ['Gmx Kid', 'Gmx'], ['Yandex Kid', 'Yandex'],
  ];
  const lines = ['write to sam@hotmail.co.uk', 'my mail is lily.parker@hotmail.co.uk', 'write to me at kid@proton.me', 'kid@proton.me',
    'mail me lily@nova.ninja', 'write to sam@gmx.de', 'write to sam@yandex.ru', 'sam @hotmail.co.uk', 'sam @proton.me'];
  for (const names of rosters) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        for (const line of lines) {
          assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${line} with ${names.join(', ')} (${state.mode})`);
        }
      }
    }
  }
  // The provider's name is still mentionable: "@Hotmail come look" is delivered with its @.
  assert.deepEqual(await roomSays('@Hotmail come look', { names: rosters[0] }), { delivered: '@Hotmail come look' });
});

test('mild words: masked in public rooms in both states; unmasked in private rooms only while the AI check runs', async () => {
  const lines = [
    ['damn this is hard', '**** this is hard'],
    ['that is crap lol', 'that is **** lol'],
  ];
  for (const [line, masked] of lines) {
    assert.deepEqual(await roomSays(line, { publicRoom: true, state: FILTERS }), { delivered: masked });
    assert.deepEqual(await roomSays(line, { publicRoom: true, state: CHECKED }), { delivered: masked });
    assert.deepEqual(await roomSays(line, { publicRoom: false, state: CHECKED }), { delivered: line });
    assert.deepEqual(await roomSays(line, { publicRoom: false, state: FILTERS }), { delivered: masked });
  }
  // A spaced-out mild word has no masked form: refused, except in a private room while the AI check runs.
  assert.deepEqual(await roomSays('d a m n', { publicRoom: true, state: FILTERS }), { refused: 'language' });
  assert.deepEqual(await roomSays('d a m n', { publicRoom: true, state: CHECKED }), { refused: 'language' });
  assert.deepEqual(await roomSays('d a m n', { publicRoom: false, state: FILTERS }), { refused: 'language' });
  assert.deepEqual(await roomSays('d a m n', { publicRoom: false, state: CHECKED }), { delivered: 'd a m n' });
  // Severe words are refused everywhere, in both states.
  for (const publicRoom of [true, false]) for (const state of [FILTERS, CHECKED]) {
    assert.deepEqual(await roomSays('send nudes', { publicRoom, state }), { refused: 'language' });
  }
});

test('room talk: guesses, game numbers, emoji and art talk are delivered as typed', async () => {
  const ordinary = [
    'is it a cat?', 'dragon', 'a red car', 'pizza!!', 'umbrella', 'is it a flying horse',
    'level 42 boss was hard', 'i got 100 coins', 'draw a 3d cube', 'my cat is 12 years old', 'we have 5 minutes left',
    '😀😀😀', '🎨🐉✨', '❤️', 'lol', 'gg', 'who is drawing the sun?', 'can someone help me color the dragon',
    'nice shading on the tree', 'brb', 'ok your turn', 'i love this room',
  ];
  for (const state of [FILTERS, CHECKED]) {
    for (const publicRoom of [true, false]) {
      for (const line of ordinary) assert.deepEqual(await roomSays(line, { publicRoom, state }), { delivered: line }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
    }
  }
});

test("'join my room': a room code as the studio shows it is masked in public rooms only", async () => {
  assert.deepEqual(await roomSays('join my room ABCDE7', { publicRoom: true }), { delivered: 'join my room ******' });
  assert.deepEqual(await roomSays('come to K7PQ2M', { publicRoom: true }), { delivered: 'come to ******' });
  // Letters-only capitals are masked only when they are a private room's code (focus round 1): shouting is not a code.
  assert.deepEqual(await roomSays('PLEASE help me', { publicRoom: true }), { delivered: 'PLEASE help me' });
  assert.deepEqual(await roomSays('join my room ABCDEF', { publicRoom: true }), { delivered: 'join my room ABCDEF' });
  assert.deepEqual(await roomSays('come to k7pq2m', { publicRoom: true }), { delivered: 'come to ******' }, 'a live private code, any case');
  assert.deepEqual(await roomSays('join my room faxhun', { publicRoom: true }), { delivered: 'join my room faxhun' }, 'a lower-case new code gets through (spec 7.4)');
  assert.deepEqual(await roomSays('join my room ABCDEF', { publicRoom: false }), { delivered: 'join my room ABCDEF' });
  assert.deepEqual(await roomSays('come join my room!', { publicRoom: true }), { delivered: 'come join my room!' });
  // A link to a room is a contact detail everywhere.
  assert.deepEqual(await roomSays('come to drawesome.art/join/ABCDEF', { publicRoom: false }), { refused: 'contact_details' });
});

test('contact details are refused in every room and state, before anything else reads them', async () => {
  for (const line of ['add me on snap bob22', 'text me 555 123 4567', 'my insta is lily_draws22', 'email me at bob@example.com']) {
    for (const publicRoom of [true, false]) for (const state of [FILTERS, CHECKED]) {
      assert.deepEqual(await roomSays(line, { publicRoom, state }), { refused: 'contact_details' }, line);
    }
  }
});
