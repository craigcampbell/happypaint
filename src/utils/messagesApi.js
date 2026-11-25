// Friend messages (Connect): the one fetch helper for /api/messages. Mirrors
// friendsApi.js. The page picks its own copy from `error.code`, so the message
// here is only a fallback.
//
// On a non-2xx answer it throws an Error with `.status`, `.code` (the server's
// `error`) and `.data` (the parsed body, which can carry `roomCode` on an
// invite 429). A network failure throws the browser's TypeError unchanged.
export async function messagesApi(token, path = '', { method = 'GET', body, signal } = {}) {
  const response = await fetch('/api/messages' + path, {
    method, signal, cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || typeof data !== 'object') {
    const error = new Error('Messages couldn’t connect. Check your connection and try again.');
    error.status = response.status;
    error.code = data?.error;
    error.data = data;
    throw error;
  }
  return data;
}
