// My sketchbook: the moderator console's calls (docs/specs/sketchbook.md 9.3). The admin
// key (the console's session token, getAdminToken) travels in the x-admin-key header,
// as everywhere in the console (never a query string). Images come back as object URLs
// the caller revokes.

async function adminFetch(adminKey, path, { method = "GET", body } = {}) {
  const headers = { "x-admin-key": adminKey || "" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(path, { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    return { ok: false, status: 0, json: null };
  }
  let json = null;
  try { json = await res.json(); } catch { /* image or empty */ }
  return { ok: res.ok, status: res.status, json };
}

const enc = encodeURIComponent;

export function sketchbookAdmin(adminKey) {
  return {
    pages: (state = "held", offset = 0, limit = 50) => adminFetch(adminKey, `/api/admin/sketchbook/pages?state=${enc(state)}&offset=${offset}&limit=${limit}`),
    page: (id) => adminFetch(adminKey, `/api/admin/sketchbook/pages/${enc(id)}`),
    pageAction: (id, action, note = "") => adminFetch(adminKey, `/api/admin/sketchbook/pages/${enc(id)}/${enc(action)}`, { method: "POST", body: { note } }),
    book: (bookId) => adminFetch(adminKey, `/api/admin/sketchbook/books/by-id/${enc(bookId)}`),
    bookAction: (bookId, action, note = "") => adminFetch(adminKey, `/api/admin/sketchbook/books/by-id/${enc(bookId)}/${enc(action)}`, { method: "POST", body: { note } }),
    check: () => adminFetch(adminKey, "/api/admin/sketchbook/check"),
    blockAccount: (userKey, reason = "sketchbook") => adminFetch(adminKey, `/api/admin/users/${enc(userKey)}/block`, { method: "POST", body: { reason } }),
  };
}

// A page picture through the admin header, as an object URL (or "" when it is gone).
export async function adminPageImageUrl(adminKey, id, variant = "thumb") {
  try {
    const res = await fetch(`/api/admin/sketchbook/pages/${enc(id)}/image?v=${variant}`, { headers: { "x-admin-key": adminKey || "" }, cache: "no-store" });
    if (!res.ok) return "";
    return URL.createObjectURL(await res.blob());
  } catch {
    return "";
  }
}

// The sketchbook ids a report reason starts with: "[sketchbook:pg_…]", "[sketchbook-check:pg_…]"
// or "[sketchbook-book:bk_…]".
export function sketchbookRefOf(report) {
  const reason = String(report?.reason || "");
  const page = /^\[sketchbook(?:-check)?:(pg_[A-Za-z0-9_-]{16})\]/.exec(reason);
  if (page) return { pageId: page[1] };
  const book = /^\[sketchbook-book:(bk_[A-Za-z0-9_-]{16})\]/.exec(reason);
  if (book) return { bookId: book[1] };
  if (report?.sketchbook?.pageId) return { pageId: report.sketchbook.pageId };
  if (report?.sketchbook?.bookId) return { bookId: report.sketchbook.bookId };
  return null;
}
