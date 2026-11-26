// Rules for the What's new data (src/data/news.js) and the month grouping the page and the
// server landing share. Pure: no DOM, no fs, no git (test/news-data.test.mjs adds the git checks).

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ID_RE = /^[a-z0-9-]{3,40}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SHA_RE = /^[0-9a-f]{7,40}$/;
const DOC_RE = /^docs\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.md$/;
const COMING_SOURCE_RE = /^(?:wip\/[a-z0-9-]+|docs\/specs\/[a-z0-9-]+\.md)$/;
const HREF_RE = /^\/[a-z0-9/-]*$/;
const PRIVATE_HREF_RE = /^\/(?:admin|watch)(?:\/|$)|^\/join\//;
const URL_RE = /https?:|www\.|\.(?:com|art|org|net)\b/i;
// "Coming next" never carries a date or a promise of when.
const WHEN_RE = /\b20\d\d\b|\b(?:January|February|March|April|June|July|August|September|October|November|December)\b|\bsoon\b|\bnext (?:week|month|year)\b|\btomorrow\b/i;

export const NEWS_LIMITS = { title: 70, body: 360, coming: 6, label: 40 };

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A real calendar day written YYYY-MM-DD. */
export function isRealDate(value) {
  const m = DATE_RE.exec(String(value || ""));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** The sources an entry cites, as a list. */
export function entrySources(entry) {
  const s = entry && entry.source;
  return Array.isArray(s) ? s : s == null ? [] : [s];
}

function plainText(problems, where, field, value, max) {
  if (typeof value !== "string" || !value.trim()) { problems.push(`${where}: ${field} is missing`); return; }
  if (value.length > max) problems.push(`${where}: ${field} is ${value.length} characters (at most ${max})`);
  if (/[<>]/.test(value)) problems.push(`${where}: ${field} must be plain text (no < or >)`);
  if (URL_RE.test(value)) problems.push(`${where}: ${field} must not contain a URL`);
}

/**
 * Every rule the What's new data must follow. Returns a list of problems; an empty list means valid.
 * `today` (YYYY-MM-DD) defaults to the local date.
 */
export function validateNews(entries, coming, { today = localToday() } = {}) {
  const problems = [];
  const ids = new Set();
  if (!Array.isArray(entries) || entries.length === 0) problems.push("NEWS_ENTRIES must be a non-empty list");
  if (!Array.isArray(coming)) problems.push("COMING_NEXT must be a list");
  let prev = null;
  for (const [i, e] of (Array.isArray(entries) ? entries : []).entries()) {
    const where = `entry ${e && e.id ? e.id : `#${i}`}`;
    if (!e || typeof e !== "object") { problems.push(`${where}: not an object`); continue; }
    if (!ID_RE.test(String(e.id || ""))) problems.push(`${where}: id must match ${ID_RE}`);
    else if (ids.has(e.id)) problems.push(`${where}: duplicate id`);
    ids.add(e.id);
    if (!isRealDate(e.date)) problems.push(`${where}: date must be a real YYYY-MM-DD day`);
    else {
      if (e.date > today) problems.push(`${where}: date ${e.date} is after today (${today})`);
      if (prev && e.date > prev) problems.push(`${where}: entries must be newest first (${e.date} after ${prev})`);
      prev = e.date;
    }
    plainText(problems, where, "title", e.title, NEWS_LIMITS.title);
    plainText(problems, where, "body", e.body, NEWS_LIMITS.body);
    if (e.link !== undefined) {
      const href = e.link && e.link.href;
      if (typeof href !== "string" || !HREF_RE.test(href) || PRIVATE_HREF_RE.test(href)) {
        problems.push(`${where}: link.href must be an internal public path (got ${JSON.stringify(href)})`);
      }
      plainText(problems, where, "link.label", e.link && e.link.label, NEWS_LIMITS.label);
    }
    const sources = entrySources(e);
    const allSha = sources.length > 0 && sources.every((s) => typeof s === "string" && SHA_RE.test(s));
    const oneDoc = sources.length === 1 && !Array.isArray(e.source) && typeof e.source === "string" && DOC_RE.test(e.source);
    if (!allSha && !oneDoc) problems.push(`${where}: source must be a commit (7 to 40 hex), a list of commits, or one docs/*.md release record`);
    if (oneDoc && isRealDate(e.date) && !e.source.includes(e.date)) problems.push(`${where}: release record ${e.source} does not carry the date ${e.date}`);
  }
  const list = Array.isArray(coming) ? coming : [];
  if (list.length > NEWS_LIMITS.coming) problems.push(`COMING_NEXT has ${list.length} items (at most ${NEWS_LIMITS.coming})`);
  for (const [i, c] of list.entries()) {
    const where = `coming ${c && c.id ? c.id : `#${i}`}`;
    if (!c || typeof c !== "object") { problems.push(`${where}: not an object`); continue; }
    if (!ID_RE.test(String(c.id || ""))) problems.push(`${where}: id must match ${ID_RE}`);
    else if (ids.has(c.id)) problems.push(`${where}: duplicate id`);
    ids.add(c.id);
    if ("date" in c) problems.push(`${where}: coming-next items never carry a date`);
    plainText(problems, where, "title", c.title, NEWS_LIMITS.title);
    plainText(problems, where, "body", c.body, NEWS_LIMITS.body);
    if (WHEN_RE.test(`${c.title || ""} ${c.body || ""}`)) problems.push(`${where}: coming-next text must not name a date or say when`);
    if (typeof c.source !== "string" || !COMING_SOURCE_RE.test(c.source)) problems.push(`${where}: source must be a wip/<branch> or docs/specs/<name>.md`);
  }
  return problems;
}

/** "Nov 24" for 2026-11-24. */
export function shortNewsDate(date) {
  const m = DATE_RE.exec(String(date || ""));
  if (!m) return String(date || "");
  return `${MONTHS[Number(m[2]) - 1].slice(0, 3)} ${Number(m[3])}`;
}

/** Entries grouped by month, in the order given: [{ key: "2026-11", label: "November 2026", entries }]. */
export function groupByMonth(entries) {
  const groups = [];
  for (const e of entries || []) {
    const m = DATE_RE.exec(String(e && e.date || ""));
    const key = m ? `${m[1]}-${m[2]}` : "undated";
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      g = { key, label: m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "Undated", entries: [] };
      groups.push(g);
    }
    g.entries.push(e);
  }
  return groups;
}
