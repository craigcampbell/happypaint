// The address of a personal sketchbook (docs/specs/sketchbook.md section 4.2):
// https://drawesome.art/ist?=<handle>, the exact shape the owner asked for, with
// /ist?u=<handle> and /ist?<handle> accepted too, and &p=<n> for a page.
//
// Pure and shared: the client router, the viewer and server.js (link previews,
// share URLs) all read and build the address through these four exports, so
// the two sides can never disagree about it.

export const HANDLE_RE = /^[a-z][a-z0-9_]{2,19}$/;
const MAX_PAGE = 100000;

function decodePart(part) {
  try {
    return decodeURIComponent(part.replace(/\+/g, " "));
  } catch {
    return "";
  }
}

// The full shape of a handle: HANDLE_RE, no "__" and no trailing "_" (the same
// shape rules the server's validateHandle applies before its word filters).
export function handleShapeOk(text) {
  return typeof text === "string" && HANDLE_RE.test(text) && !text.includes("__") && !text.endsWith("_");
}

function asHandle(candidate) {
  if (typeof candidate !== "string") return null;
  const text = candidate.trim().toLowerCase().replace(/^@/, "");
  return handleShapeOk(text) ? text : null;
}

// search: a location.search string ("?=sunny_otter_42&p=3") or "".
// Returns { handle: string|null, page: number|null }. Never throws.
export function parseIstQuery(search) {
  const out = { handle: null, page: null };
  if (typeof search !== "string" || !search) return out;
  const parts = search.replace(/^\?/, "").split("&");
  let candidate = null;
  let bare = null;
  for (const raw of parts) {
    if (!raw) continue;
    const eq = raw.indexOf("=");
    if (eq < 0) {
      const text = decodePart(raw);
      if (bare === null && HANDLE_RE.test(text.trim().toLowerCase())) bare = text;
      continue;
    }
    const key = decodePart(raw.slice(0, eq));
    const value = decodePart(raw.slice(eq + 1));
    if ((key === "" || key === "u") && candidate === null) {
      candidate = value;
    } else if (key === "p" && out.page === null) {
      if (/^\d{1,6}$/.test(value)) {
        const n = Number(value);
        if (Number.isInteger(n) && n >= 1 && n <= MAX_PAGE) out.page = n;
      }
    }
  }
  out.handle = asHandle(candidate !== null ? candidate : bare);
  return out;
}

// handle, page? -> "/ist?=sunny_otter_42" or "/ist?=sunny_otter_42&p=3"
export function istPath(handle, page) {
  const h = asHandle(handle);
  if (!h) return "/ist";
  const n = Number(page);
  return Number.isInteger(n) && n >= 1 && n <= MAX_PAGE ? `/ist?=${h}&p=${n}` : `/ist?=${h}`;
}

export function istUrl(handle, page, origin = "https://drawesome.art") {
  return `${String(origin || "https://drawesome.art").replace(/\/+$/, "")}${istPath(handle, page)}`;
}
