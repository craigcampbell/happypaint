// My sketchbook API client (docs/specs/sketchbook.md 5). Thin fetch wrappers for the
// personal sketchbook routes under /api/sketchbook/ (singular; the Inktober books keep
// src/utils/sketchbookApi.js and /api/sketchbooks). Owner calls carry the PocketBase
// session as `Authorization: Bearer`; public calls carry nothing. Nothing is cached in
// browser storage: every answer lives in the calling component's memory only.

async function apiFetch(path, { method = "GET", token = "", body, blob, signal } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (blob) {
    headers["Content-Type"] = blob.type || "image/jpeg";
    payload = blob;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, { method, headers, cache: "no-store", body: payload, signal });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    return { ok: false, status: 0, json: null, error: "offline" };
  }
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { ok: res.ok, status: res.status, json, error: res.ok ? null : (json?.error || `http_${res.status}`) };
}

const enc = encodeURIComponent;

export const sketchbookApi = {
  config: (token = "") => apiFetch("/api/sketchbook/config", { token }),
  me: (token) => apiFetch("/api/sketchbook/me", { token }),
  suggestions: (token) => apiFetch("/api/sketchbook/me/handle-suggestions", { token }),
  handleCheck: (token, handle, signal) => apiFetch(`/api/sketchbook/handle-check?h=${enc(handle)}`, { token, signal }),
  claim: (token, handle) => apiFetch("/api/sketchbook/me/handle", { method: "POST", token, body: { handle } }),
  settings: (token, patch) => apiFetch("/api/sketchbook/me/settings", { method: "POST", token, body: patch }),
  upload: (token, blob) => apiFetch("/api/sketchbook/me/uploads", { method: "POST", token, blob }),
  fromArt: (token, artId) => apiFetch("/api/sketchbook/me/pages/from-art", { method: "POST", token, body: { artId } }),
  patchPage: (token, id, patch) => apiFetch(`/api/sketchbook/me/pages/${enc(id)}`, { method: "PATCH", token, body: patch }),
  visibility: (token, id, isPublic) => apiFetch(`/api/sketchbook/me/pages/${enc(id)}/visibility`, { method: "POST", token, body: { public: isPublic === true } }),
  recheck: (token, id) => apiFetch(`/api/sketchbook/me/pages/${enc(id)}/recheck`, { method: "POST", token }),
  order: (token, ids) => apiFetch("/api/sketchbook/me/order", { method: "POST", token, body: { ids } }),
  deletePage: (token, id) => apiFetch(`/api/sketchbook/me/pages/${enc(id)}`, { method: "DELETE", token }),
  deleteBook: (token) => apiFetch("/api/sketchbook/me", { method: "DELETE", token, body: { confirm: "delete" } }),
  publicBook: (handle) => apiFetch(`/api/sketchbook/u/${enc(handle)}`),
  publicPages: (handle, offset = 0, limit = 24) => apiFetch(`/api/sketchbook/u/${enc(handle)}/pages?offset=${offset}&limit=${limit}`),
  reportPage: (handle, pageId, reason) => apiFetch(`/api/sketchbook/u/${enc(handle)}/pages/${enc(pageId)}/report`, { method: "POST", body: { reason: reason || "" } }),
  reportBook: (handle, reason) => apiFetch(`/api/sketchbook/u/${enc(handle)}/report`, { method: "POST", body: { reason: reason || "" } }),
};

// The owner's own page picture (authenticated, never a URL with a credential in it): a Blob or null.
export async function fetchOwnPageImage(token, id, variant = "thumb", signal) {
  try {
    const res = await fetch(`/api/sketchbook/me/pages/${enc(id)}/image?v=${variant}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal,
    });
    return res.ok ? await res.blob() : null;
  } catch {
    return null;
  }
}

// Plain-sentence copy for every error code (5.6).
const ERROR_TEXT = {
  too_large: "That file is too big. 10 MB is the most.",
  unsupported_type: "Please choose a JPEG, PNG or WebP photo.",
  heic_unsupported: "Please choose a JPEG or PNG. On iPhone: Settings > Camera > Formats > Most Compatible.",
  bad_image: "We couldn’t read that picture. Try another photo.",
  too_small: "That picture is too small. Try a bigger photo.",
  bad_shape: "That picture is too long and thin.",
  book_full: "Your sketchbook is full.",
  account_storage_full: "Your sketchbook is out of space. Delete a page to add more.",
  storage_full: "Uploads are paused for a moment. Please try again later.",
  busy: "Uploads are paused for a moment. Please try again later.",
  daily_limit: "That’s all the uploads for today. Come back tomorrow!",
  slow_down: "Slow down a little, then try again.",
  handle_taken: "Someone already has that name.",
  handle_change_too_soon: "You can change your sketchbook name once a month.",
  handle_required: "Pick a name for your sketchbook first.",
  language: "Please choose different words.",
  contact_details: "Please leave out contact details like emails, numbers or usernames.",
  lure: "Please leave out ages, meeting up, keeping secrets, money and dating words.",
  personal_info: "Please leave out real names, schools and addresses.",
  too_long: "That’s a bit long. Try fewer words.",
  public_off: "Public pages are switched off right now.",
  check_blocked: "This picture can’t be public.",
  moderated: "A moderator hid this page.",
  book_hidden: "A moderator hid your sketchbook.",
  consent_required: "Please confirm first.",
  accounts_required: "Sign in to keep a sketchbook.",
  already_added: "That picture is already in your sketchbook.",
  art_not_found: "That saved picture isn’t there any more.",
  blocked: "This account can’t do that right now.",
  not_waiting: "This page isn’t waiting for the check.",
  unavailable: "Your sketchbook couldn’t be opened just now. Please try again later.",
  offline: "You’re offline. Check your connection.",
};
export function errorText(code, maxPages) {
  if (code === "book_full" && maxPages) return `Your sketchbook is full (${maxPages} pages).`;
  return ERROR_TEXT[code] || "Something went wrong. Please try again.";
}

export const HANDLE_REASON_TEXT = {
  invalid: "Use 3 to 20 letters, numbers or _ (start with a letter, at most 3 numbers).",
  reserved: "That name is saved for Drawesome. Try another.",
  taken: "Someone already has that name.",
  language: "Please choose different words.",
  contact_details: "Names can’t hold contact details or other apps’ names.",
  lure: "Names can’t hold ages, school years or meet-up words.",
  personal_info: "Names can’t hold a school or other personal details.",
};

const BLOCK_TEXT = {
  person: "Can’t be public: it looks like a photo of a person.",
  personal_info: "Can’t be public: it looks like it shows personal details (a name, school, address or number). Remove them from the title, caption or picture.",
  not_art: "Can’t be public: it doesn’t look like a drawing or painting.",
  unsafe: "Can’t be public: this picture isn’t right for Drawesome.",
};

// The status pill of an owner page (7.5): { tone, label, sentence, canRetry, mistake }.
export function pageStatus(page, book) {
  if (!page) return { tone: "private", label: "Private", sentence: "" };
  if (page.moderation?.hidden) return { tone: "blocked", label: "Hidden", sentence: "A moderator hid this page." };
  if (page.moderation?.held && page.visibility === "public") return { tone: "waiting", label: "Being checked", sentence: "A moderator is taking a look." };
  const check = page.check || {};
  if (check.state === "blocked") return { tone: "blocked", label: "Can’t be public", sentence: BLOCK_TEXT[check.reason] || BLOCK_TEXT.unsafe, mistake: true };
  if (page.live) return { tone: "public", label: "Public", sentence: "" };
  if (page.visibility === "public") {
    if (check.state === "unavailable") {
      if (check.reason === "off") return { tone: "waiting", label: "Waiting", sentence: "Public pages are switched off right now." };
      const due = !check.retryAt || Date.parse(check.retryAt) <= Date.now();
      return { tone: "waiting", label: "Waiting for the check", sentence: "Waiting for the check. We’ll try again soon.", canRetry: due };
    }
    if (book?.nameCheck?.state === "blocked") return { tone: "blocked", label: "Name can’t be public", sentence: "Your sketchbook name or title can’t be public. Choose another." };
    return { tone: "checking", label: "Checking…", sentence: "A computer check looks at each picture before anyone can see it." };
  }
  if (check.state === "passed") return { tone: "private", label: "Private", sentence: "Ready to be public." };
  return { tone: "private", label: "Private", sentence: "" };
}
