/* eslint-env node */
// Loaded ONLY by tests, with `node --import test/fixtures/openrouter-redirect.mjs server.js`.
// Every request the server makes to OpenRouter goes to the test's own mock
// instead (OPENROUTER_TEST_ORIGIN, a 127.0.0.1 address), and any request to
// another outside host throws, so a test can never reach a paid service.
const actual = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const u = new URL(url);
  if (u.origin === 'https://openrouter.ai') return actual(process.env.OPENROUTER_TEST_ORIGIN + u.pathname, options);
  if (u.hostname !== '127.0.0.1') throw Error('Unexpected external request in fixture');
  return actual(url, options);
};
