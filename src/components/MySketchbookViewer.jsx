// The personal sketchbook viewer at /ist?=<handle> (docs/specs/sketchbook.md 3.6, 10).
// View only: a cover with the artist's sketchbook name, then paper pages on a spiral
// binding, turned by swipe, arrows, the keyboard or "Go to page". Page metadata comes in
// pages of 24; pictures load lazily through the greedy-but-polite planner
// (src/utils/mySketchbookPreload.js): the current page and the next three first, then one
// more at a time while the browser is idle, and pages far behind are let go.
// Everything a visitor sees comes from the public endpoints; the owner sees the same,
// plus "Manage" and "Draw on this page". Nothing is kept in browser storage.
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Loader from "./Loader";
import MySketchbookPageSheet from "./MySketchbookPageSheet";
import MySketchbookGoTo from "./MySketchbookGoTo";
import { DrawDialog, ReportDialog } from "./MySketchbookDialogs";
import { getSession, isCloudConfigured } from "../utils/auth";
import { istPath, parseIstQuery } from "../utils/istUrl";
import { sketchbookApi } from "../utils/mySketchbookApi";
import { PRELOAD, lowMemoryDevice, planLoads, windowSettled } from "../utils/mySketchbookPreload";
import { copyText } from "../utils/shareArt";
import "../my-sketchbook.css";

const ShareArtSheet = lazy(() => import("./ShareArtSheet"));
const CHUNK = 24;
const chunkOffset = (n) => Math.floor((Math.max(1, n) - 1) / CHUNK) * CHUNK;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function setHead({ title, description, url }) {
  if (title) document.title = title;
  const set = (marker, attr, value) => document.querySelector(`[data-seo="${marker}"]`)?.setAttribute(attr, value);
  if (description) { set("desc", "content", description); set("og:desc", "content", description); }
  if (title) { set("og:title", "content", title); set("tw:title", "content", title); }
  if (url) { set("canonical", "href", url); set("og:url", "content", url); }
  let robots = document.querySelector('meta[name="robots"][data-msb]');
  if (!robots) {
    robots = document.createElement("meta");
    robots.setAttribute("name", "robots");
    robots.setAttribute("data-msb", "1");
    document.head.appendChild(robots);
  }
  robots.setAttribute("content", "noindex");
}

// The image preloader: Map n -> { img, state: 'loading'|'loaded'|'failed', src }.
function usePagePreloader({ total, current, srcFor, metaVersion, rootRef }) {
  const entries = useRef(new Map());
  const currentRef = useRef(current);
  const totalRef = useRef(total);
  currentRef.current = current;
  totalRef.current = total;
  const [version, setVersion] = useState(0);
  const settledAt = useRef(null);
  const lastIdleLoad = useRef(0);
  const idleTimer = useRef(null);
  const lowMemory = useMemo(() => lowMemoryDevice(), []);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const sets = () => {
    const loaded = new Set();
    const loading = new Set();
    const failed = new Set();
    for (const [n, e] of entries.current) (e.state === "loaded" ? loaded : e.state === "failed" ? failed : loading).add(n);
    return { loaded, loading, failed };
  };
  const setPhase = useCallback((phase) => rootRef.current?.setAttribute("data-preload-phase", phase), [rootRef]);

  const drop = useCallback((n) => {
    const e = entries.current.get(n);
    if (!e) return;
    e.dead = true;
    try { e.img.src = ""; } catch { /* gone */ }
    entries.current.delete(n);
  }, []);

  const scheduleIdle = useRef(null);
  const start = useCallback((n, priority) => {
    const src = srcFor(n);
    if (!src || entries.current.has(n)) return false;
    const img = new Image();
    img.decoding = "async";
    try { img.fetchPriority = priority; } catch { /* older browsers */ }
    const entry = { img, state: "loading", src };
    entries.current.set(n, entry);
    img.src = src;
    img.decode().then(() => {
      if (entry.dead) return;
      entry.state = "loaded";
    }).catch(() => {
      if (entry.dead) return;
      entry.state = img.complete && img.naturalWidth ? "loaded" : "failed";
    }).finally(() => {
      if (entry.dead) return;
      bump();
      scheduleIdle.current?.();
    });
    return true;
  }, [srcFor, bump]);

  // The idle phase: one more page at a time, at most once per idleGapMs, never while two
  // idle loads are out.
  const tick = useCallback(() => {
    idleTimer.current = null;
    const { loaded, loading, failed } = sets();
    if (!windowSettled({ current: currentRef.current, total: totalRef.current, loaded, failed })) return;
    if (settledAt.current == null) settledAt.current = Date.now();
    const now = Date.now();
    // At most one idle load per idleGapMs, and the first only idleGapMs after the window settled.
    if (now - settledAt.current < PRELOAD.idleGapMs || now - lastIdleLoad.current < PRELOAD.idleGapMs) { scheduleIdle.current?.(); return; }
    setPhase("idle");
    const plan = planLoads({ current: currentRef.current, total: totalRef.current, loaded, loading, failed, phase: "idle", lowMemory, settledAt: settledAt.current, now });
    plan.unload.forEach(drop);
    let started = false;
    for (const n of plan.load) started = start(n, "low") || started;
    if (started) lastIdleLoad.current = now;
    if (started || plan.unload.length) bump();
    if (started) scheduleIdle.current?.();
  }, [drop, start, bump, lowMemory, setPhase]);
  scheduleIdle.current = () => {
    if (idleTimer.current) return;
    const { loaded, failed } = sets();
    if (!windowSettled({ current: currentRef.current, total: totalRef.current, loaded, failed })) return;
    if (settledAt.current == null) settledAt.current = Date.now();
    const now = Date.now();
    const wait = Math.max(0, PRELOAD.idleGapMs - (now - settledAt.current), PRELOAD.idleGapMs - (now - lastIdleLoad.current));
    idleTimer.current = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(() => tick(), { timeout: 1500 });
      else tick();
    }, Math.max(wait, 50));
  };

  // The initial phase, on load and on every page turn (and when new metadata arrives).
  useEffect(() => {
    if (!(total > 0)) return;
    setPhase("initial");
    settledAt.current = null;
    if (idleTimer.current) { window.clearTimeout(idleTimer.current); idleTimer.current = null; }
    const { loaded, loading, failed } = sets();
    const plan = planLoads({ current, total, loaded, loading, failed, phase: "initial", lowMemory });
    plan.unload.forEach(drop);
    // A turn cancels loads that fell outside the new window.
    const lo = Math.max(1, current - (lowMemory ? PRELOAD.keepBehindLow : PRELOAD.keepBehind));
    const hi = Math.max(current, 0) + (lowMemory ? PRELOAD.idleAheadMaxLow : PRELOAD.idleAheadMax);
    for (const n of loading) if (n < lo || n > hi) drop(n);
    plan.load.forEach((n) => start(n, n === current ? "high" : "low"));
    bump();
    scheduleIdle.current?.();
  }, [current, total, metaVersion, lowMemory, drop, start, bump, setPhase]);

  useEffect(() => () => {
    if (idleTimer.current) window.clearTimeout(idleTimer.current);
    for (const n of [...entries.current.keys()]) drop(n);
  }, [drop]);

  const retry = useCallback((n) => {
    drop(n);
    start(n, "high");
    bump();
  }, [drop, start, bump]);

  return { entry: (n) => entries.current.get(n) || null, version, retry };
}

export default function MySketchbookViewer({ onNavigate }) {
  const { handle, page: startPage } = useMemo(() => parseIstQuery(window.location.search), []);
  const [status, setStatus] = useState(handle ? "loading" : "missing"); // loading | ready | missing | own-empty | error
  const [book, setBook] = useState(null);
  const [total, setTotal] = useState(0);
  const [current, setCurrent] = useState(0);
  const [direction, setDirection] = useState("next");
  const [session, setSession] = useState(null);
  const [owner, setOwner] = useState(false);
  const [dialog, setDialog] = useState(null); // goto | report-page | report-book | draw | share
  const [copied, setCopied] = useState("");
  const chunks = useRef(new Map()); // offset -> PublicPage[]
  const pending = useRef(new Map()); // offset -> Promise
  const [metaVersion, setMetaVersion] = useState(0);
  const rootRef = useRef(null);
  const live = useRef(null);
  const swipe = useRef(null);
  const totalRef = useRef(total);
  const currentRef = useRef(current);
  totalRef.current = total;
  currentRef.current = current;

  const pageAt = useCallback((n) => chunks.current.get(chunkOffset(n))?.[(n - 1) % CHUNK] || null, []);
  // view (1024) unless the sheet is wide on a dense screen.
  const srcFor = useCallback((n) => {
    const page = pageAt(n);
    if (!page) return null;
    const sheet = Math.min(window.innerWidth - 32, 720);
    return sheet * (window.devicePixelRatio || 1) > 1100 ? page.src.full : page.src.view;
  }, [pageAt]);

  const ensureChunk = useCallback(async (n) => {
    if (!handle) return null;
    const offset = chunkOffset(n);
    if (chunks.current.has(offset)) return chunks.current.get(offset);
    if (pending.current.has(offset)) return pending.current.get(offset);
    const job = sketchbookApi.publicPages(handle, offset, CHUNK).then((res) => {
      pending.current.delete(offset);
      if (!res.ok) return null;
      chunks.current.set(offset, res.json.pages || []);
      if (Number.isInteger(res.json.total)) {
        setTotal((known) => {
          if (known && res.json.total !== known) {
            // The owner changed the book: keep the view inside it.
            setCurrent((c) => Math.min(c, res.json.total));
          }
          return res.json.total;
        });
      }
      setMetaVersion((v) => v + 1);
      return res.json.pages;
    });
    pending.current.set(offset, job);
    return job;
  }, [handle]);

  const preload = usePagePreloader({ total, current, srcFor, metaVersion, rootRef });

  // Load: the owner check (only a session unlocks myHandle) and the public book.
  useEffect(() => {
    if (!handle) {
      setHead({ title: "A sketchbook on Drawesome", url: "https://drawesome.art/ist" });
      return undefined;
    }
    let active = true;
    (async () => {
      let token = "";
      if (isCloudConfigured) {
        const s = await getSession().catch(() => null);
        if (!active) return;
        setSession(s);
        token = s?.access_token || "";
      }
      const [config, res] = await Promise.all([sketchbookApi.config(token), sketchbookApi.publicBook(handle)]);
      if (!active) return;
      const mine = Boolean(config.ok && config.json?.myHandle && config.json.myHandle === handle);
      setOwner(mine);
      if (!res.ok) {
        setStatus(res.status === 404 ? (mine ? "own-empty" : "missing") : "error");
        return;
      }
      const b = res.json.book;
      setBook(b);
      setTotal(b.pages);
      const name = b.title || `${b.handle}'s sketchbook`;
      setHead({ title: `${name} on Drawesome`, description: `A sketchbook of ${b.pages} drawing${b.pages === 1 ? "" : "s"} on Drawesome. View only.`, url: b.shareUrl });
      const first = startPage ? Math.min(startPage, b.pages) : 0;
      if (first) await ensureChunk(first);
      else ensureChunk(1);
      if (!active) return;
      setCurrent(first);
      setStatus("ready");
    })();
    return () => { active = false; };
  }, [handle, startPage, ensureChunk]);

  // Keep the next chunk coming when the reader nears the end of what is loaded.
  useEffect(() => {
    if (status !== "ready" || !total) return;
    ensureChunk(Math.max(1, current));
    const nextStart = chunkOffset(Math.max(1, current)) + CHUNK + 1;
    if (nextStart <= total && Math.max(1, current) + 6 >= nextStart) ensureChunk(nextStart);
  }, [current, total, status, ensureChunk]);

  const turn = useCallback((n, dir) => {
    const c = currentRef.current;
    const target = Math.max(0, Math.min(totalRef.current, n));
    if (target === c) return;
    currentRef.current = target; // two quick taps turn two pages
    setDirection(dir || (target > c ? "next" : "prev"));
    setCurrent(target);
  }, []);

  // The address follows the page (no history entry per page) and the live region speaks it.
  useEffect(() => {
    if (status !== "ready" || !handle) return;
    window.history.replaceState(window.history.state, "", istPath(handle, current || null));
    if (live.current) live.current.textContent = current ? `Page ${current} of ${total}` : "Cover";
  }, [current, total, status, handle]);

  // Keyboard: arrows, PageUp/PageDown, Home, End, g.
  useEffect(() => {
    if (status !== "ready") return undefined;
    const onKey = (event) => {
      if (dialog || event.altKey || event.ctrlKey || event.metaKey) return;
      const tag = event.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) return;
      if (event.key === "ArrowRight" || event.key === "PageDown") { event.preventDefault(); turn(currentRef.current + 1, "next"); }
      else if (event.key === "ArrowLeft" || event.key === "PageUp") { event.preventDefault(); turn(currentRef.current - 1, "prev"); }
      else if (event.key === "Home") { event.preventDefault(); turn(0, "prev"); }
      else if (event.key === "End") { event.preventDefault(); ensureChunk(totalRef.current).then(() => turn(totalRef.current, "next")); }
      else if (event.key === "g" && total > 0) { event.preventDefault(); setDialog("goto"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [status, dialog, turn, ensureChunk, total]);

  // Swipe: a horizontal move over 40 px (or a quick fling) turns the page; vertical scrolls.
  const onPointerDown = (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    swipe.current = { x: event.clientX, y: event.clientY, t: performance.now(), id: event.pointerId };
  };
  const onPointerUp = (event) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || s.id !== event.pointerId) return;
    const dx = event.clientX - s.x;
    const dy = event.clientY - s.y;
    const v = Math.abs(dx) / Math.max(1, performance.now() - s.t);
    if (Math.abs(dx) < Math.abs(dy) * 1.2) return;
    if (Math.abs(dx) > 40 || (v > 0.4 && Math.abs(dx) > 12)) turn(currentRef.current + (dx < 0 ? 1 : -1), dx < 0 ? "next" : "prev");
  };

  const go = (path) => (event) => {
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0)) return;
    event?.preventDefault();
    onNavigate(path);
  };
  const copyLink = async () => {
    const ok = await copyText(book?.shareUrl || window.location.href);
    setCopied(ok ? "Link copied!" : "Copy it from the address bar.");
    window.setTimeout(() => setCopied(""), 2600);
  };

  const page = current ? pageAt(current) : null;
  const name = book ? (book.title || `${book.handle}'s sketchbook`) : "";
  const ratio = current === 0 || !page ? 3 / 4 : Math.min(4 / 3, Math.max(3 / 4, page.w / page.h));
  void preload.version; // re-render when a picture settles

  if (status === "loading") {
    return <div className="msb-viewer msb-viewer--status"><Loader size="lg" label="Opening the sketchbook…" /></div>;
  }
  if (status === "missing" || status === "error" || status === "own-empty") {
    return (
      <div className="msb-viewer msb-viewer--status">
        <TopBar onNavigate={onNavigate} />
        <div className="msb-missing">
          <div className="msb-missing-sheet" aria-hidden="true"><span className="msb-spiral msb-spiral--top" /><img src="/brand-mark.svg" alt="" /><span className="msb-missing-q">?</span></div>
          {status === "own-empty" ? (
            <>
              <h1>Your sketchbook has no public pages yet</h1>
              <p>Make a page public and it shows up here for anyone with your link.</p>
              <a className="msb-button is-loud" href="/me/sketchbook" onClick={go("/me/sketchbook")}>Manage my sketchbook</a>
            </>
          ) : (
            <>
              <h1>{status === "error" ? "This sketchbook couldn’t open" : "This sketchbook isn’t here"}</h1>
              <p>{status === "error" ? "Check your connection, then try again." : "The link might be old, or the pages aren’t shared right now."}</p>
              {status === "error"
                ? <button type="button" className="msb-button is-loud" onClick={() => window.location.reload()}>Try again</button>
                : <a className="msb-button is-loud" href="/draw" onClick={go("/draw")}>Draw something</a>}
            </>
          )}
        </div>
      </div>
    );
  }

  const atEnd = current === total;
  return (
    <div ref={rootRef} className="msb-viewer" data-preload-phase="initial">
      <TopBar onNavigate={onNavigate} title={name}>
        {owner
          ? <a className="msb-top-action" href="/me/sketchbook" onClick={go("/me/sketchbook")}>Manage</a>
          : <button type="button" className="msb-top-action" onClick={copyLink}>{copied || "Copy link"}</button>}
      </TopBar>
      {owner ? (
        <p className="msb-owner-banner">This is how visitors see your sketchbook · <a href="/me/sketchbook" onClick={go("/me/sketchbook")}>Manage</a></p>
      ) : null}
      <main className="msb-stage" id="main-content">
        <button type="button" className="msb-arrow msb-arrow--prev" aria-label="Previous page" disabled={current === 0} onClick={() => turn(current - 1, "prev")}><Chevron dir="left" /></button>
        <div className="msb-book" style={{ "--msb-ratio": ratio }} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => { swipe.current = null; }}>
          <div className="msb-sheet-edges" aria-hidden="true" />
          <article key={current} className={`msb-sheet${reducedMotion() ? "" : ` msb-turn-${direction}`}`} aria-roledescription="page" aria-label={current ? `Page ${current} of ${total}` : "Cover"}>
            <span className="msb-spiral" aria-hidden="true" />
            {current === 0 ? (
              <div className="msb-cover">
                <img className="msb-cover-mark" src="/brand-mark.svg" alt="" />
                <p className="msb-cover-kicker">A Drawesome sketchbook</p>
                <h1 className="msb-cover-handle" style={{ "--msb-handle-len": book.handle.length }}>{book.handle}</h1>
                {book.title ? <p className="msb-cover-title">{book.title}</p> : null}
                <p className="msb-cover-count">{total} {total === 1 ? "page" : "pages"}</p>
                {book.inktober ? (
                  <a className="msb-inktober-card" href={book.inktober.url} onClick={go(book.inktober.url)}>
                    <span aria-hidden="true">✒️</span> See my Inktober 2026 sketchbook
                  </a>
                ) : null}
                <button type="button" className="msb-button is-loud msb-cover-open" onClick={() => turn(1, "next")}>Open the sketchbook <span aria-hidden="true">→</span></button>
              </div>
            ) : (
              <MySketchbookPageSheet page={page} entry={preload.entry(current)} number={current} onRetry={() => preload.retry(current)} />
            )}
          </article>
        </div>
        <button type="button" className="msb-arrow msb-arrow--next" aria-label="Next page" disabled={atEnd} onClick={() => turn(current + 1, "next")}><Chevron dir="right" /></button>
      </main>

      <section className="msb-under" aria-label="About this page">
        {current > 0 && page ? (
          <>
            {page.title ? <h2 className="msb-page-title">{page.title}</h2> : null}
            {page.caption ? <p className="msb-page-caption">{page.caption}</p> : null}
            <p className="msb-page-meta">{page.kind === "upload" ? "Drawn on paper" : "Drawn on Drawesome"}{page.month ? ` · ${formatMonth(page.month)}` : ""}</p>
          </>
        ) : null}
        <div className="msb-under-actions">
          {owner && current > 0 && page ? (
            <>
              <button type="button" className="msb-button is-loud" onClick={() => setDialog("draw")}>Draw on this page</button>
              <button type="button" className="msb-button" onClick={() => setDialog("share")}>Share this picture</button>
            </>
          ) : null}
          {!owner && (current === 0 || atEnd) ? (
            <a className="msb-button is-loud" href="/me/sketchbook" onClick={go("/me/sketchbook")}>Start your own sketchbook</a>
          ) : null}
          {!owner && current > 0 && page ? <button type="button" className="msb-link" onClick={() => setDialog("report-page")}>Report this page</button> : null}
          {!owner && current === 0 ? <button type="button" className="msb-link" onClick={() => setDialog("report-book")}>Report this sketchbook</button> : null}
        </div>
      </section>

      <nav className="msb-pagebar" aria-label="Pages">
        <button type="button" className="msb-pagebar-btn" disabled={current === 0} onClick={() => turn(current - 1, "prev")}><span aria-hidden="true">‹</span> Prev</button>
        <button type="button" className="msb-pagebar-count" onClick={() => setDialog("goto")} aria-label={`${current ? `Page ${current} of ${total}` : "Cover"}. Go to page`}>
          <span>{current ? <>Page <strong>{current}</strong> of {total}</> : <>Cover · {total} {total === 1 ? "page" : "pages"}</>}</span>
        </button>
        <button type="button" className="msb-pagebar-btn" disabled={atEnd} onClick={() => turn(current + 1, "next")}>Next <span aria-hidden="true">›</span></button>
      </nav>
      <div ref={live} className="msb-sr" aria-live="polite" />

      {dialog === "goto" ? (
        <MySketchbookGoTo total={total} current={current} pageAt={pageAt} ensureChunk={ensureChunk} chunkSize={CHUNK}
          onGo={(n) => { setDialog(null); turn(n); }} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "report-page" && page ? (
        <ReportDialog onClose={() => setDialog(null)} onSend={async (reason) => (await sketchbookApi.reportPage(handle, page.id, reason)).ok} />
      ) : null}
      {dialog === "report-book" ? (
        <ReportDialog title="Report this sketchbook" lead="Is something wrong with this sketchbook’s name or title? Tell us (you can leave this empty)."
          onClose={() => setDialog(null)} onSend={async (reason) => (await sketchbookApi.reportBook(handle, reason)).ok} />
      ) : null}
      {dialog === "draw" && page ? (
        <DrawDialog pageId={page.id} canPublic token={session?.access_token || ""} onNavigate={onNavigate} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "share" && page ? (
        <Suspense fallback={null}>
          <ShareArtSheet title={page.title} publicUrl={book.shareUrl.replace(/(\?=[^&]+).*$/, `$1&p=${current}`)}
            getImage={() => fetch(page.src.full, { cache: "no-store" }).then((r) => (r.ok ? r.blob() : null)).catch(() => null)}
            onClose={() => setDialog(null)} />
        </Suspense>
      ) : null}
    </div>
  );
}

function formatMonth(month) {
  const [y, m] = String(month).split("-").map(Number);
  if (!y || !m) return "";
  try { return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString(undefined, { month: "long", year: "numeric" }); } catch { return month; }
}

function Chevron({ dir }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={dir === "left" ? "M15 4 7 12l8 8" : "m9 4 8 8-8 8"} fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TopBar({ onNavigate, title = "", children }) {
  return (
    <header className="msb-topbar">
      <a className="msb-home" href="/" onClick={(e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onNavigate("/"); } }}>
        <img src="/brand-mark.svg" alt="" width="34" height="34" />
        <span>Drawesome</span>
      </a>
      {title ? <span className="msb-topbar-title">{title}</span> : null}
      <span className="msb-topbar-side">{children}</span>
    </header>
  );
}
