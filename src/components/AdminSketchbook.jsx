// My sketchbook in the moderator console (docs/specs/sketchbook.md 9.2, 9.3): the actions
// on a sketchbook report, the "Sketchbook pages" section of the gallery inspector, and
// the check's budget card on the overview. Every call goes through
// src/utils/mySketchbookAdmin.js with the console's own session key. Pictures are fetched
// with that key into object URLs (never a key in a URL).
import { useCallback, useEffect, useState } from "react";
import { adminPageImageUrl, sketchbookAdmin, sketchbookRefOf } from "../utils/mySketchbookAdmin";

function AdminPageThumb({ adminKey, pageId, size = 150 }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let alive = true;
    let url = "";
    adminPageImageUrl(adminKey, pageId, "thumb").then((u) => { url = u; if (alive) setSrc(u); else if (u) URL.revokeObjectURL(u); });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [adminKey, pageId]);
  return src
    ? <img src={src} alt="Sketchbook page" style={{ display: "block", maxWidth: size, maxHeight: size, borderRadius: 6, border: "1px solid #c3cdd7" }} />
    : <span className="admin-muted">(picture gone)</span>;
}

const STATE_TEXT = { none: "not checked", pending: "checking", passed: "passed", blocked: "blocked", unavailable: "waiting" };

function PageFacts({ page }) {
  return (
    <p className="admin-muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
      {page.handle ? <>Sketchbook <strong>{page.handle}</strong></> : "Sketchbook (no name)"} · page {page.position} · {page.kind}
      {" · "}{page.visibility}{page.live ? " · LIVE" : ""}
      {" · check "}{STATE_TEXT[page.check.state] || page.check.state}{page.check.category && page.check.category !== "none" ? ` (${page.check.category})` : ""}
      {page.check.by === "admin" ? " · approved by a moderator" : ""}
      {page.moderation.held ? " · held by reports" : ""}{page.moderation.hidden ? " · hidden" : ""}{page.bookHidden ? " · book hidden" : ""}
      {" · "}{page.reports} reporter{page.reports === 1 ? "" : "s"}
      {page.title ? <><br />Title: “{page.title}”</> : null}
      {page.caption ? <><br />Caption: “{page.caption}”</> : null}
    </p>
  );
}

// The buttons for one page, shared by a report card and the pages section.
function PageActions({ page, adminKey, onChanged }) {
  const api = sketchbookAdmin(adminKey);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const run = async (label, fn) => {
    if (busy) return;
    setBusy(label);
    const res = await fn();
    setBusy("");
    setNote(res.ok ? `${label}: done` : `${label}: failed (${res.status})`);
    if (res.ok) onChanged?.();
  };
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      {page.moderation.hidden
        ? <button type="button" disabled={Boolean(busy)} onClick={() => run("Restore page", () => api.pageAction(page.id, "restore"))}>Restore page</button>
        : <button type="button" className="admin-danger" disabled={Boolean(busy)} onClick={() => run("Hide page", () => api.pageAction(page.id, "hide"))}>Hide page</button>}
      {page.moderation.held && !page.moderation.hidden
        ? <button type="button" disabled={Boolean(busy)} onClick={() => run("Restore page", () => api.pageAction(page.id, "restore"))}>Release hold</button> : null}
      {page.check.state !== "passed"
        ? <button type="button" disabled={Boolean(busy)} onClick={() => run("Approve check", () => api.pageAction(page.id, "approve"))}>Approve check</button> : null}
      {page.bookHidden
        ? <button type="button" disabled={Boolean(busy)} onClick={() => run("Restore sketchbook", () => api.bookAction(page.bookId, "restore"))}>Restore sketchbook</button>
        : <button type="button" className="admin-danger" disabled={Boolean(busy)} onClick={() => run("Hide sketchbook", () => api.bookAction(page.bookId, "hide"))}>Hide sketchbook</button>}
      <button type="button" className="admin-danger" disabled={Boolean(busy)}
        onClick={() => { if (window.confirm("Block this account everywhere on Drawesome?")) run("Block account", () => api.blockAccount(page.userKey, "sketchbook")); }}>Block account</button>
      {note ? <span className="admin-muted" role="status" style={{ fontSize: 12 }}>{note}</span> : null}
    </div>
  );
}

// A report filed about a sketchbook page ("[sketchbook:pg_…]", "[sketchbook-check:pg_…]")
// or about a sketchbook's name or title ("[sketchbook-book:bk_…]").
export function SketchbookReportPanel({ report, adminKey }) {
  const ref = sketchbookRefOf(report);
  const [state, setState] = useState({ status: "loading", page: null, book: null });
  const load = useCallback(async () => {
    if (!ref) return;
    const api = sketchbookAdmin(adminKey);
    if (ref.pageId) {
      const res = await api.page(ref.pageId);
      setState(res.ok ? { status: "ready", page: res.json.page, book: null } : { status: "gone", page: null, book: null });
    } else {
      const res = await api.book(ref.bookId);
      setState(res.ok ? { status: "ready", page: null, book: res.json.book } : { status: "gone", page: null, book: null });
    }
  }, [adminKey, ref?.pageId, ref?.bookId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  if (!ref) return null;
  if (state.status === "loading") return <p className="admin-muted" style={{ fontSize: 12 }}>Loading the sketchbook…</p>;
  if (state.status === "gone") return <p className="admin-muted" style={{ fontSize: 12 }}>The page or sketchbook is gone (deleted by its owner, or the account was erased).</p>;
  if (state.page) {
    return (
      <div className="admin-evidence" style={{ display: "grid", gap: 8 }}>
        <AdminPageThumb adminKey={adminKey} pageId={state.page.id} />
        <PageFacts page={state.page} />
        <PageActions page={state.page} adminKey={adminKey} onChanged={load} />
      </div>
    );
  }
  const book = state.book;
  return <BookPanel book={book} adminKey={adminKey} onChanged={load} />;
}

function BookPanel({ book, adminKey, onChanged }) {
  const api = sketchbookAdmin(adminKey);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const run = async (label, fn) => {
    setBusy(label);
    const res = await fn();
    setBusy("");
    setNote(res.ok ? `${label}: done` : `${label}: failed (${res.status})`);
    if (res.ok) onChanged?.();
  };
  return (
    <div className="admin-evidence" style={{ display: "grid", gap: 8 }}>
      <p className="admin-muted" style={{ fontSize: 12, margin: 0 }}>
        Sketchbook name <strong>{book.handle || "(none, reset)"}</strong>{book.title ? <> · title “{book.title}”</> : null}
        {" · name check "}{book.nameCheck?.state}{book.nameCheck?.category && book.nameCheck.category !== "none" ? ` (${book.nameCheck.category})` : ""}
        {" · "}{book.livePages} live page{book.livePages === 1 ? "" : "s"}{book.hidden ? " · hidden" : ""}
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {book.handle ? (
          <button type="button" className="admin-danger" disabled={Boolean(busy)}
            onClick={() => { if (window.confirm(`Reset the name "${book.handle}"? It can never be used again.`)) run("Reset name", () => api.bookAction(book.bookId, "reset-name")); }}>Reset name</button>
        ) : null}
        {book.hidden
          ? <button type="button" disabled={Boolean(busy)} onClick={() => run("Restore sketchbook", () => api.bookAction(book.bookId, "restore"))}>Restore sketchbook</button>
          : <button type="button" className="admin-danger" disabled={Boolean(busy)} onClick={() => run("Hide sketchbook", () => api.bookAction(book.bookId, "hide"))}>Hide sketchbook</button>}
        <button type="button" className="admin-danger" disabled={Boolean(busy)}
          onClick={() => { if (window.confirm("Block this account everywhere on Drawesome?")) run("Block account", () => api.blockAccount(book.userKey, "sketchbook")); }}>Block account</button>
        {note ? <span className="admin-muted" role="status" style={{ fontSize: 12 }}>{note}</span> : null}
      </div>
    </div>
  );
}

// The evidence note for a server-made copy (not the watcher's client-supplied snapshot).
export function SketchbookEvidenceNote({ ev }) {
  return (
    <p className="admin-muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
      <strong>Server copy of the sketchbook page at report time</strong> (made by the server from the stored picture, not client-supplied)
      {" · "}{ev.w}×{ev.h} JPEG
    </p>
  );
}

// Gallery inspector: sketchbook pages by state.
export function SketchbookPagesSection({ adminKey }) {
  const [filter, setFilter] = useState("held");
  const [state, setState] = useState({ status: "loading", pages: [], total: 0 });
  const load = useCallback(async () => {
    const res = await sketchbookAdmin(adminKey).pages(filter, 0, 60);
    if (res.status === 404) { setState({ status: "off", pages: [], total: 0 }); return; }
    setState(res.ok ? { status: "ready", pages: res.json.pages, total: res.json.total } : { status: "error", pages: [], total: 0 });
  }, [adminKey, filter]);
  useEffect(() => { load(); }, [load]);
  if (state.status === "off") return null;
  return (
    <section className="admin-section">
      <h2>Sketchbook pages <span className="admin-badge">{state.total}</span></h2>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        {[["held", "Held by reports"], ["hidden", "Hidden"], ["blocked", "Blocked by the check"], ["live", "Live"]].map(([key, label]) => (
          <button key={key} type="button" className={filter === key ? "primary-action" : ""} onClick={() => setFilter(key)}>{label}</button>
        ))}
      </div>
      {state.status === "loading" ? <p className="admin-muted">Loading…</p>
        : state.status === "error" ? <p className="admin-muted">Couldn’t load the pages.</p>
          : !state.pages.length ? <p className="admin-empty">Nothing here.</p>
            : (
              <div className="admin-list">
                {state.pages.map((page) => (
                  <div key={page.id} className="admin-report">
                    <div className="admin-report-main">
                      <AdminPageThumb adminKey={adminKey} pageId={page.id} size={120} />
                      <PageFacts page={page} />
                    </div>
                    <div className="admin-actions"><PageActions page={page} adminKey={adminKey} onChanged={load} /></div>
                  </div>
                ))}
              </div>
            )}
    </section>
  );
}

// Overview: the check's configuration and this month's spend.
export function SketchbookCheckCard({ adminKey }) {
  const [state, setState] = useState(null);
  useEffect(() => {
    let alive = true;
    sketchbookAdmin(adminKey).check().then((res) => { if (alive) setState(res.ok ? res.json : null); });
    return () => { alive = false; };
  }, [adminKey]);
  if (!state) return null;
  const usd = (micro) => `$${(micro / 1e6).toFixed(2)}`;
  return (
    <div className="metric">
      <span className={`metric-num ${state.configured ? "" : "is-warn"}`}>{state.configured ? usd(state.month.spentMicroUsd) : "off"}</span>
      <span className="metric-label">Sketchbook checks</span>
      <span className="metric-sub">
        {state.configured ? `of ${usd(state.month.capMicroUsd)} this month · ` : "no key: nothing can be public · "}
        {state.totals.passed} passed · {state.totals.blocked} blocked · {state.totals.unavailable} waiting · queue {state.queue}
      </span>
    </div>
  );
}
