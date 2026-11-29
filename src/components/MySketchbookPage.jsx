// "My sketchbook" (/me/sketchbook): where a signed-in person keeps their own sketchbook
// (docs/specs/sketchbook.md 3.1 to 3.5, 3.7, 10.8). Pick a sketchbook name, add photos of
// drawings on paper or pictures from the saved art, give pages titles and captions,
// switch each page public or private, reorder, delete, share, and "Draw on this page".
//
// Account-gated and failing closed: with no accounts (or the feature off) this page says
// so and nothing else changes anywhere on the site. Every page starts private. Nothing is
// cached in browser storage; thumbnails are fetched with the session into object URLs.
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import Loader from "./Loader";
import MySketchbookShareSheet from "./MySketchbookShareSheet";
import { ConfirmDialog, DrawDialog, SketchDialog } from "./MySketchbookDialogs";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { istPath } from "../utils/istUrl";
import { HANDLE_REASON_TEXT, errorText, fetchOwnPageImage, pageStatus, sketchbookApi } from "../utils/mySketchbookApi";
import { prepareUpload } from "../utils/uploadPrep";
import "../my-sketchbook.css";

const ShareArtSheet = lazy(() => import("./ShareArtSheet"));
const SIGN_IN = "/signup?mode=login&return=%2Fme%2Fsketchbook";

const plain = (event) => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0);
const mb = (bytes) => (bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// At most four thumbnails in flight, started as cards scroll in.
const thumbQueue = { active: 0, waiting: [] };
function queued(job) {
  return new Promise((resolve) => {
    const run = () => {
      thumbQueue.active += 1;
      job().then(resolve, () => resolve(null)).finally(() => {
        thumbQueue.active -= 1;
        thumbQueue.waiting.shift()?.();
      });
    };
    if (thumbQueue.active < 4) run();
    else thumbQueue.waiting.push(run);
  });
}

function useSession() {
  const [session, setSession] = useState(isCloudConfigured ? undefined : null);
  useEffect(() => {
    if (!isCloudConfigured) return undefined;
    let active = true;
    let changed = false;
    const unsubscribe = onAuthStateChange((value) => { changed = true; if (active) setSession(value); });
    getSession().then((value) => { if (active && !changed) setSession(value); });
    return () => { active = false; unsubscribe(); };
  }, []);
  return session;
}

// The tallest a card thumbnail gets (matches .msb-card-thumb max-height in my-sketchbook.css).
const THUMB_MAX_H = 280;

function OwnerThumb({ token, page }) {
  const [url, setUrl] = useState("");
  const holder = useRef(null);
  useEffect(() => {
    let alive = true;
    let objectUrl = "";
    const node = holder.current;
    const load = () => queued(() => fetchOwnPageImage(token, page.id, "thumb")).then((blob) => {
      if (!alive || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    let observer = null;
    if (typeof IntersectionObserver !== "undefined" && node) {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { observer.disconnect(); load(); }
      }, { rootMargin: "300px" });
      observer.observe(node);
    } else {
      load();
    }
    return () => { alive = false; observer?.disconnect(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [token, page.id]);
  // The box takes the picture's own shape, at most THUMB_MAX_H tall: a portrait page gets a
  // narrower box instead of a full-width one that cuts its bottom off (fixer D1).
  const w = page.w > 0 ? page.w : 4;
  const h = page.h > 0 ? page.h : 3;
  return (
    <div ref={holder} className="msb-card-thumb" style={{ aspectRatio: `${w} / ${h}`, width: `min(100%, ${Math.round((THUMB_MAX_H * w) / h)}px)` }}>
      {url ? <img src={url} alt={page.title || `Page ${page.position}`} /> : <Loader size="sm" label="" />}
    </div>
  );
}

// One inline text field saved on blur (title or caption), with the refusal under it.
function TextField({ label, value, max, multiline, placeholder, onSave }) {
  const [text, setText] = useState(value);
  const [state, setState] = useState({ busy: false, error: "" });
  useEffect(() => { setText(value); }, [value]);
  const save = async () => {
    if (text === value) return;
    setState({ busy: true, error: "" });
    const error = await onSave(text);
    setState({ busy: false, error: error || "" });
  };
  const Tag = multiline ? "textarea" : "input";
  return (
    <label className="msb-field msb-inline-field">
      <span>{label}</span>
      <Tag value={text} maxLength={max} placeholder={placeholder} rows={multiline ? 2 : undefined}
        onChange={(e) => setText(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (!multiline && e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
        aria-invalid={state.error ? "true" : undefined} />
      {state.error ? <span className="msb-field-error" role="alert">{state.error}</span> : state.busy ? <span className="msb-field-hint">Saving…</span> : null}
    </label>
  );
}

function StatusPill({ page, book, onRetry, onNavigate }) {
  const status = pageStatus(page, book);
  return (
    <div className="msb-status">
      <span className={`msb-pill is-${status.tone}`}>{status.label}</span>
      {status.sentence ? <p className="msb-status-text">{status.sentence}</p> : null}
      {status.canRetry ? <button type="button" className="msb-link" onClick={onRetry}>Try again</button> : null}
      {status.mistake ? (
        <p className="msb-status-text">Think this is a mistake? <a className="msb-mistake" href="/contact" onClick={(e) => { if (plain(e)) { e.preventDefault(); onNavigate("/contact"); } }}>Ask a grown-up to contact us.</a></p>
      ) : null}
    </div>
  );
}

// A share address that may only break after the site name ("drawesome.art/" | "ist?=name"),
// never inside "?=" or the name (fixer D2).
function LinkText({ url }) {
  const text = String(url || "").replace(/^https?:\/\//, "");
  const cut = text.indexOf("/") + 1;
  if (cut <= 0) return <span className="msb-nowrap">{text}</span>;
  return (
    <>
      <span className="msb-nowrap">{text.slice(0, cut)}</span>
      <wbr />
      <span className="msb-nowrap">{text.slice(cut)}</span>
    </>
  );
}

function PublicSwitch({ checked, disabled, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className={`msb-switch${checked ? " is-on" : ""}`} disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="msb-switch-track" aria-hidden="true"><span className="msb-switch-knob" /></span>
      <span>{label}</span>
    </button>
  );
}

// ---- The handle step (3.1) ----
function HandleStep({ token, current, onClaimed, onCancel }) {
  const [suggestions, setSuggestions] = useState([]);
  const [choice, setChoice] = useState("");
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [check, setCheck] = useState({ state: "idle", reason: null });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const shuffle = useCallback(async () => {
    const res = await sketchbookApi.suggestions(token);
    if (res.ok) {
      setSuggestions(res.json.suggestions || []);
      setChoice((c) => (c && !typing ? res.json.suggestions?.[0] || c : c || res.json.suggestions?.[0] || ""));
    }
  }, [token, typing]);
  useEffect(() => { shuffle(); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live availability, debounced 400 ms.
  useEffect(() => {
    if (!typing) return undefined;
    const value = typed.trim().toLowerCase();
    if (!value) { setCheck({ state: "idle", reason: null }); return undefined; }
    setCheck({ state: "checking", reason: null });
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await sketchbookApi.handleCheck(token, value, controller.signal);
        if (!res.ok) { setCheck({ state: "idle", reason: null }); return; }
        setCheck({ state: res.json.available ? "ok" : "no", reason: res.json.reason });
      } catch { /* aborted */ }
    }, 400);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [typed, typing, token]);

  const name = typing ? typed.trim().toLowerCase() : choice;
  const claim = async () => {
    if (!name || busy) return;
    setBusy(true);
    setError("");
    const res = await sketchbookApi.claim(token, name);
    setBusy(false);
    if (res.ok) { onClaimed(res.json.book); return; }
    if (res.json?.error === "invalid_handle") setError(HANDLE_REASON_TEXT[res.json.reason] || errorText("language"));
    else if (res.json?.error === "handle_change_too_soon") setError(`You can change your name again on ${new Date(res.json.retryAt).toLocaleDateString()}.`);
    else setError(errorText(res.json?.error || res.error));
    if (res.json?.error === "handle_taken" || res.json?.error === "invalid_handle") shuffle();
  };

  return (
    <section className="msb-handle-step" aria-labelledby="msb-handle-title">
      <h2 id="msb-handle-title">{current ? "Change my sketchbook name" : "Pick a name for your sketchbook"}</h2>
      <p className="msb-handle-warn"><span aria-hidden="true">🙈</span> This name is public. Don’t use your real name, your school or your age.</p>
      {current ? <p className="msb-note">You can change your name once a month. Your old link stops working.</p> : null}
      {!typing ? (
        <>
          <div className="msb-chips" role="radiogroup" aria-label="Name ideas">
            {suggestions.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={choice === s} className={`msb-chip${choice === s ? " is-on" : ""}`} onClick={() => setChoice(s)}>{s}</button>
            ))}
            {!suggestions.length ? <Loader size="sm" inline label="Thinking of names…" /> : null}
          </div>
          <div className="msb-handle-tools">
            <button type="button" className="msb-link" onClick={shuffle}><span aria-hidden="true">🔀</span> Shuffle</button>
            <button type="button" className="msb-link" onClick={() => { setTyping(true); setTyped(choice); }}>Type my own</button>
          </div>
        </>
      ) : (
        <div className="msb-handle-own">
          <label className="msb-field">
            <span>Your sketchbook name</span>
            <input type="text" value={typed} maxLength={20} autoCapitalize="none" autoCorrect="off" spellCheck={false}
              onChange={(e) => setTyped(e.target.value.toLowerCase().replace(/\s/g, "_"))} aria-describedby="msb-handle-check" />
          </label>
          <p id="msb-handle-check" className={`msb-handle-check is-${check.state}`} role="status">
            {check.state === "checking" ? "Checking…" : check.state === "ok" ? "✓ That name is free!" : check.state === "no" ? (HANDLE_REASON_TEXT[check.reason] || "Try another name.") : "3 to 20 letters, numbers or _"}
          </p>
          <button type="button" className="msb-link" onClick={() => setTyping(false)}>Back to ideas</button>
        </div>
      )}
      {name ? <p className="msb-handle-preview">Your link: <strong><LinkText url={`drawesome.art/ist?=${name}`} /></strong></p> : null}
      {error ? <p className="msb-error" role="alert">{error}</p> : null}
      <div className="msb-modal-actions">
        {onCancel ? <button type="button" className="msb-button is-quiet" onClick={onCancel}>Cancel</button> : null}
        <button type="button" className="msb-button is-loud" disabled={!name || busy || (typing && check.state === "no")} onClick={claim}>{busy ? "Saving…" : "Use this name"}</button>
      </div>
    </section>
  );
}

// ---- Picking from the saved art (3.3) ----
function ArtPicker({ token, onPick, onClose }) {
  const [state, setState] = useState({ status: "loading", items: [] });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    fetch("/api/artworks", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load"))))
      .then((data) => { if (alive) setState({ status: "ready", items: Array.isArray(data.items) ? data.items : [] }); })
      .catch(() => { if (alive) setState({ status: "error", items: [] }); });
    return () => { alive = false; };
  }, [token]);
  const pick = async (item) => {
    setBusy(item.id);
    setError("");
    const message = await onPick(item.id);
    setBusy("");
    if (message) setError(message);
  };
  return (
    <SketchDialog title="Add from my saved art" onClose={onClose} className="msb-art-picker">
      <p className="msb-modal-lead">Only add pictures you made. A picture saved from a shared room can hold other people’s drawing.</p>
      {error ? <p className="msb-error" role="alert">{error}</p> : null}
      {state.status === "loading" ? <Loader size="sm" label="Finding your pictures…" />
        : state.status === "error" ? <p className="msb-error">Your saved pictures couldn’t load. Please try again.</p>
          : !state.items.length ? <p className="msb-empty-note">Save a drawing from the studio first (the <strong>Save</strong> button), then add it here.</p>
            : (
              <ul className="msb-art-grid">
                {state.items.map((item) => (
                  <li key={item.id}>
                    <button type="button" className="msb-art-item" disabled={Boolean(busy)} onClick={() => pick(item)}>
                      {item.thumb ? <img src={item.thumb} alt="" /> : <span aria-hidden="true">🎨</span>}
                      <span>{busy === item.id ? "Adding…" : (item.name || "My drawing")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
    </SketchDialog>
  );
}

// ---- One page card ----
function PageCard({ page, book, token, index, count, onPatch, onPublic, onMove, onMoveTo, onDelete, onDraw, onShare, onRecheck, onNavigate }) {
  return (
    <li className={`msb-card${page.live ? " is-live" : ""}`} id={`msb-page-${page.id}`}>
      <div className="msb-card-top">
        <span className="msb-card-num">Page {page.position}</span>
        <span className="msb-card-kind">{page.kind === "upload" ? "📷 Photo" : "🖌️ Drawesome"}</span>
      </div>
      <OwnerThumb token={token} page={page} />
      <TextField label="Title" value={page.title} max={60} placeholder="Add a title" onSave={(title) => onPatch(page, { title })} />
      <TextField label="Caption" value={page.caption} max={280} multiline placeholder="Say something about it (optional)" onSave={(caption) => onPatch(page, { caption })} />
      <StatusPill page={page} book={book} onRetry={() => onRecheck(page)} onNavigate={onNavigate} />
      {/* One fixed label: the pill above already says Public or Private (fixer D3). */}
      <PublicSwitch checked={page.visibility === "public"} disabled={page.moderation.hidden && page.visibility !== "public"}
        label="Show to visitors" onChange={(next) => onPublic(page, next)} />
      <div className="msb-card-actions">
        <button type="button" className="msb-mini" disabled={index === 0} onClick={() => onMove(page, -1)} aria-label={`Move page ${page.position} up`}>↑ Up</button>
        <button type="button" className="msb-mini" disabled={index === count - 1} onClick={() => onMove(page, 1)} aria-label={`Move page ${page.position} down`}>↓ Down</button>
        <button type="button" className="msb-mini" onClick={() => onMoveTo(page)}>Move to…</button>
      </div>
      <div className="msb-card-actions">
        <button type="button" className="msb-button is-small is-loud" onClick={() => onDraw(page)}>Draw on this page</button>
        {page.live ? <button type="button" className="msb-button is-small" onClick={() => onShare(page)}>Share picture</button> : null}
        <button type="button" className="msb-link is-quiet" onClick={() => onDelete(page)}>Delete</button>
      </div>
    </li>
  );
}

function Shell({ onNavigate, children }) {
  return (
    <div className="site-page msb-owner">
      <SiteNav onNavigate={onNavigate} current="/me" />
      <main className="msb-owner-main" id="main-content">{children}</main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}

export default function MySketchbookPage({ onNavigate }) {
  const session = useSession();
  const token = session?.access_token || "";
  const [config, setConfig] = useState(undefined);
  const [state, setState] = useState({ status: "loading", book: null, error: "" });
  const [dialog, setDialog] = useState(null); // { kind, page? }
  const [note, setNote] = useState("");
  const [upload, setUpload] = useState(null); // { stage }
  const [pendingPublic, setPendingPublic] = useState(null);
  const takeRef = useRef(null);
  const chooseRef = useRef(null);
  const pollStart = useRef(0);
  const book = state.book;

  useEffect(() => {
    document.title = "My sketchbook: Drawesome";
    let alive = true;
    sketchbookApi.config().then((res) => { if (alive) setConfig(res.ok ? res.json : null); });
    return () => { alive = false; };
  }, []);

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!token) return;
    if (!quiet) setState((s) => ({ ...s, status: s.book ? "ready" : "loading" }));
    const res = await sketchbookApi.me(token);
    if (res.ok) setState({ status: "ready", book: res.json.book, error: "" });
    else if (!quiet) setState({ status: "error", book: null, error: res.json?.error || res.error });
  }, [token]);
  useEffect(() => { if (token && config?.enabled && config?.accounts) load(); }, [token, config, load]);

  // Poll while a check is pending: every 3 s for two minutes, then every 30 s; never while hidden.
  const anyPending = Boolean(book && (book.pages.some((p) => p.visibility === "public" && p.check.state === "pending" && !p.live) || book.nameCheck.state === "pending"));
  useEffect(() => {
    if (!anyPending) { pollStart.current = 0; return undefined; }
    if (!pollStart.current) pollStart.current = Date.now();
    let timer = null;
    const schedule = () => {
      const delay = Date.now() - pollStart.current < 120_000 ? 3000 : 30_000;
      timer = window.setTimeout(async () => {
        if (document.visibilityState === "visible") await load({ quiet: true });
        schedule();
      }, delay);
    };
    schedule();
    const onVisible = () => { if (document.visibilityState === "visible") load({ quiet: true }); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [anyPending, load]);

  const replacePage = (page) => setState((s) => (s.book ? { ...s, book: { ...s.book, pages: s.book.pages.map((p) => (p.id === page.id ? page : p)) } } : s));
  const say = (text) => { setNote(text); if (text) window.setTimeout(() => setNote((n) => (n === text ? "" : n)), 5000); };

  // ---- Actions ----
  const onFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    setDialog(null);
    if (!file) return;
    setUpload({ stage: "prep" });
    say("");
    let blob;
    try {
      blob = await prepareUpload(file);
    } catch (error) {
      setUpload(null);
      say(errorText(error.code));
      return;
    }
    setUpload({ stage: "upload" });
    const res = await sketchbookApi.upload(token, blob);
    if (!res.ok) {
      setUpload(null);
      say(errorText(res.json?.error || res.error, book?.limits?.maxPages));
      return;
    }
    setUpload({ stage: "adding" });
    await load({ quiet: true });
    setUpload(null);
    say("Your picture is in your sketchbook. Give it a title!");
    window.setTimeout(() => document.querySelector(`#msb-page-${res.json.page.id} input`)?.focus(), 80);
  };

  const fromArt = async (artId) => {
    const res = await sketchbookApi.fromArt(token, artId);
    if (!res.ok) return errorText(res.json?.error || res.error, book?.limits?.maxPages);
    setDialog(null);
    await load({ quiet: true });
    say("Added! It’s private until you make it public.");
    return "";
  };

  const patch = async (page, fields) => {
    const res = await sketchbookApi.patchPage(token, page.id, fields);
    if (!res.ok) return errorText(res.json?.error || res.error);
    replacePage(res.json.page);
    return "";
  };

  const setPublic = async (page, next) => {
    if (next && !book.consent) { setPendingPublic(page); setDialog({ kind: "consent" }); return; }
    const res = await sketchbookApi.visibility(token, page.id, next);
    if (!res.ok) { say(errorText(res.json?.error || res.error)); return; }
    replacePage(res.json.page);
    if (next) load({ quiet: true });
  };
  const giveConsent = async () => {
    const res = await sketchbookApi.settings(token, { consent: true });
    if (!res.ok) { say(errorText(res.json?.error || res.error)); setDialog(null); return; }
    setState((s) => ({ ...s, book: res.json.book }));
    setDialog(null);
    const page = pendingPublic;
    setPendingPublic(null);
    if (page) {
      const vis = await sketchbookApi.visibility(token, page.id, true);
      if (!vis.ok) say(errorText(vis.json?.error || vis.error));
      await load({ quiet: true });
    }
  };

  const reorder = async (ids) => {
    const before = book.pages;
    const byId = new Map(before.map((p) => [p.id, p]));
    setState((s) => ({ ...s, book: { ...s.book, pages: ids.map((id, i) => ({ ...byId.get(id), position: i + 1 })) } }));
    const res = await sketchbookApi.order(token, ids);
    if (!res.ok) { setState((s) => ({ ...s, book: { ...s.book, pages: before } })); say(errorText(res.json?.error || res.error)); return; }
    setState((s) => ({ ...s, book: res.json.book }));
  };
  const move = (page, delta) => {
    const ids = book.pages.map((p) => p.id);
    const i = ids.indexOf(page.id);
    const j = i + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    reorder(ids);
  };
  const moveTo = (page, position) => {
    const ids = book.pages.map((p) => p.id).filter((id) => id !== page.id);
    ids.splice(Math.min(ids.length, Math.max(0, position - 1)), 0, page.id);
    reorder(ids);
  };
  const removePage = async (page) => {
    const res = await sketchbookApi.deletePage(token, page.id);
    setDialog(null);
    if (!res.ok) { say(errorText(res.json?.error || res.error)); return; }
    await load({ quiet: true });
    say("Page deleted.");
  };
  const recheck = async (page) => {
    const res = await sketchbookApi.recheck(token, page.id);
    if (!res.ok) { say(errorText(res.json?.error || res.error)); return; }
    replacePage(res.json.page);
  };
  const saveTitle = async (title) => {
    const res = await sketchbookApi.settings(token, { title });
    if (!res.ok) return errorText(res.json?.error || res.error);
    setState((s) => ({ ...s, book: res.json.book }));
    return "";
  };
  const setInktober = async (on) => {
    const res = await sketchbookApi.settings(token, { showInktober: on });
    if (res.ok) setState((s) => ({ ...s, book: res.json.book }));
  };

  const go = (path) => (event) => { if (event && !plain(event)) return; event?.preventDefault(); onNavigate(path); };

  // ---- States ----
  if (config === undefined || (isCloudConfigured && session === undefined)) {
    return <Shell onNavigate={onNavigate}><Loader size="lg" label="Opening your sketchbook…" /></Shell>;
  }
  if (!config || !config.enabled) {
    return (
      <Shell onNavigate={onNavigate}>
        <div className="msb-gate">
          <h1>This sketchbook isn’t here</h1>
          <p>Sketchbooks aren’t switched on right now.</p>
          <a className="msb-button is-loud" href="/draw" onClick={go("/draw")}>Draw something</a>
        </div>
      </Shell>
    );
  }
  if (!isCloudConfigured || !config.accounts) {
    return (
      <Shell onNavigate={onNavigate}>
        <div className="msb-gate">
          <h1>My sketchbook</h1>
          <p>Sketchbooks need accounts, and this Drawesome doesn’t have accounts set up.</p>
          <a className="msb-button is-loud" href="/draw" onClick={go("/draw")}>Draw something</a>
        </div>
      </Shell>
    );
  }
  if (!session) {
    return (
      <Shell onNavigate={onNavigate}>
        <div className="msb-gate msb-gate--signin">
          <p className="msb-kicker">My sketchbook</p>
          <h1>Keep your drawings in a sketchbook</h1>
          <p>Add drawings from Drawesome and photos of drawings on paper. Every page is private until you choose to share it.</p>
          <a className="msb-button is-loud" href={SIGN_IN} onClick={go(SIGN_IN)}>Sign in to keep a sketchbook</a>
          <p className="msb-note">Drawing never needs an account. <a href="/draw" onClick={go("/draw")}>Draw something now</a>.</p>
        </div>
      </Shell>
    );
  }
  if (state.status === "loading") return <Shell onNavigate={onNavigate}><Loader size="lg" label="Opening your sketchbook…" /></Shell>;
  if (state.status === "error") {
    return (
      <Shell onNavigate={onNavigate}>
        <div className="msb-gate">
          <h1>My sketchbook</h1>
          <p>{state.error === "accounts_required" ? "Please sign in again." : state.error === "blocked" ? errorText("blocked") : errorText(state.error)}</p>
          {state.error === "accounts_required"
            ? <a className="msb-button is-loud" href={SIGN_IN} onClick={go(SIGN_IN)}>Sign in</a>
            : <button type="button" className="msb-button is-loud" onClick={() => load()}>Try again</button>}
        </div>
      </Shell>
    );
  }
  if (!book.handle) {
    return (
      <Shell onNavigate={onNavigate}>
        <header className="msb-owner-head"><p className="msb-kicker">My sketchbook</p><h1>Start your sketchbook</h1></header>
        <HandleStep token={token} onClaimed={(b) => setState({ status: "ready", book: b, error: "" })} />
      </Shell>
    );
  }

  const title = book.title || `${book.handle}'s sketchbook`;
  const { limits } = book;
  const shareDisabled = book.livePages < 1;
  return (
    <Shell onNavigate={onNavigate}>
      <header className="msb-owner-head">
        <p className="msb-kicker">My sketchbook</p>
        <h1 className="msb-owner-handle">{book.handle.replace(/_/g, "_​")}</h1>
        <div className="msb-owner-title">
          <TextField label="Sketchbook title" value={book.title} max={60} placeholder={title} onSave={saveTitle} />
        </div>
        <p className="msb-owner-link"><span>Your link</span> <code><LinkText url={book.shareUrl} /></code></p>
        <div className="msb-owner-actions">
          <button type="button" className="msb-button is-loud" disabled={shareDisabled} onClick={() => setDialog({ kind: "share" })}>Share</button>
          <a className="msb-button" href={istPath(book.handle)} onClick={go(istPath(book.handle))}>View as a visitor</a>
        </div>
        {shareDisabled ? <p className="msb-note">Make a page public to share.</p> : null}
      </header>

      {book.hidden ? <p className="msb-banner is-warn" role="status">A moderator hid your sketchbook. Your pages are safe and only you can see them.</p> : null}
      {book.nameCheck.state === "blocked" ? (
        <div className="msb-banner is-warn" role="status">
          <p>Your sketchbook name or title can’t be public: it looks like it shows personal details. Choose another.</p>
          <button type="button" className="msb-button is-small" onClick={() => setDialog({ kind: "rename" })}>Change my sketchbook name</button>
        </div>
      ) : null}

      <section className="msb-add" aria-labelledby="msb-add-title">
        <h2 id="msb-add-title" className="msb-visually-hidden">Add pages</h2>
        <div className="msb-add-buttons">
          <button type="button" className="msb-big-add" disabled={Boolean(upload)} onClick={() => setDialog({ kind: "photo" })}>
            <span aria-hidden="true">📷</span><strong>Add a photo of a drawing</strong><span>A drawing or painting on paper</span>
          </button>
          <button type="button" className="msb-big-add is-alt" disabled={Boolean(upload)} onClick={() => setDialog({ kind: "art" })}>
            <span aria-hidden="true">🖼️</span><strong>Add from my saved art</strong><span>Pictures you saved on Drawesome</span>
          </button>
        </div>
        <input ref={takeRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" hidden onChange={onFile} data-testid="msb-take" />
        <input ref={chooseRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={onFile} data-testid="msb-choose" />
        <p className="msb-usage">{book.pages.length} of {limits.maxPages} pages · {mb(limits.usedBytes)} of {mb(limits.maxBytes)} · {limits.uploadsToday} of {limits.uploadsPerDay} uploads today</p>
        {upload ? (
          <div className="msb-upload-progress">
            <Loader size="sm" inline label={upload.stage === "prep" ? "Getting your picture ready…" : upload.stage === "upload" ? "Uploading…" : "Adding it to your sketchbook…"} />
          </div>
        ) : null}
        {note ? <p className="msb-note is-flash" role="status">{note}</p> : null}
      </section>

      {!book.pages.length ? (
        <div className="msb-empty">
          <div className="msb-tip"><span aria-hidden="true">💡</span><p><strong>Photograph just the paper.</strong> No faces, names, school or address in the picture.</p></div>
          <p>Your sketchbook is empty. Add your first page above!</p>
        </div>
      ) : (
        <>
          <div className="msb-tip"><span aria-hidden="true">💡</span><p><strong>Photograph just the paper.</strong> No faces, names, school or address in the picture.</p></div>
          <ol className="msb-cards">
            {book.pages.map((page, i) => (
              <PageCard key={page.id} page={page} book={book} token={token} index={i} count={book.pages.length}
                onPatch={patch} onPublic={setPublic} onMove={move} onMoveTo={(p) => setDialog({ kind: "moveto", page: p })}
                onDelete={(p) => setDialog({ kind: "delete", page: p })} onDraw={(p) => setDialog({ kind: "draw", page: p })}
                onShare={(p) => setDialog({ kind: "shareart", page: p })} onRecheck={recheck} onNavigate={onNavigate} />
            ))}
          </ol>
        </>
      )}

      <details className="msb-settings">
        <summary>Sketchbook settings</summary>
        <div className="msb-settings-body">
          {book.inktoberAvailable ? (
            <PublicSwitch checked={book.showInktober} label="Show my October 2026 sketchbook on the cover" onChange={setInktober} />
          ) : null}
          <button type="button" className="msb-button is-small" onClick={() => setDialog({ kind: "rename" })}>Change my sketchbook name</button>
          <button type="button" className="msb-button is-small is-danger" onClick={() => setDialog({ kind: "deletebook" })}>Delete my sketchbook</button>
        </div>
      </details>

      {dialog?.kind === "photo" ? (
        <SketchDialog title="Add a photo of a drawing" onClose={() => setDialog(null)}>
          <p className="msb-modal-lead">Lay the paper flat in good light and photograph just the paper.</p>
          <div className="msb-draw-choices">
            <button type="button" className="msb-choice" onClick={() => takeRef.current?.click()}><span className="msb-choice-icon" aria-hidden="true">📸</span><span><strong>Take a photo</strong><span>Use the camera</span></span></button>
            <button type="button" className="msb-choice" onClick={() => chooseRef.current?.click()}><span className="msb-choice-icon" aria-hidden="true">🗂️</span><span><strong>Choose a photo</strong><span>From your photos or files</span></span></button>
          </div>
        </SketchDialog>
      ) : null}
      {dialog?.kind === "art" ? <ArtPicker token={token} onPick={fromArt} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "consent" ? (
        <ConfirmDialog title="Make pages public?" confirmLabel="I’m 13 or older, or a grown-up said yes" cancelLabel="Not now"
          onConfirm={giveConsent} onClose={() => { setDialog(null); setPendingPublic(null); }}>
          <ul className="msb-consent-list">
            <li>Anyone with your sketchbook link can see your <strong>public</strong> pages.</li>
            <li>A computer check looks at each picture first. It says no to photos of people, personal details (names, addresses, school names, phone numbers) and anything unsafe.</li>
            <li>You can make a page private again any time.</li>
          </ul>
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "delete" ? (
        <ConfirmDialog title="Delete this page?" confirmLabel="Delete" danger onConfirm={() => removePage(dialog.page)} onClose={() => setDialog(null)}>
          <p>This can’t be undone.</p>
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "moveto" ? <MoveToDialog page={dialog.page} count={book.pages.length} onMove={(n) => { setDialog(null); moveTo(dialog.page, n); }} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "draw" ? (
        <DrawDialog pageId={dialog.page.id} token={token} onNavigate={onNavigate} onClose={() => setDialog(null)}
          canPublic={dialog.page.check.state === "passed" && !dialog.page.moderation.hidden && !dialog.page.moderation.held} />
      ) : null}
      {dialog?.kind === "share" ? <MySketchbookShareSheet url={book.shareUrl} title={title} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "shareart" ? (
        <Suspense fallback={null}>
          <ShareArtSheet title={dialog.page.title} publicUrl={book.shareUrl + (dialog.page.publicNumber ? `&p=${dialog.page.publicNumber}` : "")}
            getImage={() => fetchOwnPageImage(token, dialog.page.id, "full")} onClose={() => setDialog(null)} />
        </Suspense>
      ) : null}
      {dialog?.kind === "rename" ? (
        <SketchDialog title="Sketchbook name" onClose={() => setDialog(null)}>
          <HandleStep token={token} current={book.handle} onCancel={() => setDialog(null)} onClaimed={(b) => { setState((s) => ({ ...s, book: b })); setDialog(null); say("Your sketchbook has a new name."); }} />
        </SketchDialog>
      ) : null}
      {dialog?.kind === "deletebook" ? <DeleteBookDialog token={token} onDone={() => { setDialog(null); load(); say("Your sketchbook was deleted."); }} onClose={() => setDialog(null)} /> : null}
    </Shell>
  );
}

function MoveToDialog({ page, count, onMove, onClose }) {
  const [value, setValue] = useState(String(page.position));
  return (
    <SketchDialog title="Move to page…" onClose={onClose}>
      <form className="msb-goto-form" onSubmit={(e) => { e.preventDefault(); onMove(Math.min(count, Math.max(1, Math.round(Number(value) || 1)))); }}>
        <label className="msb-field msb-goto-field">
          <span>New page number (1 to {count})</span>
          <input type="number" inputMode="numeric" min={1} max={count} value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        <button type="submit" className="msb-button is-loud">Move</button>
      </form>
    </SketchDialog>
  );
}

function DeleteBookDialog({ token, onDone, onClose }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ok = useMemo(() => typed.trim().toLowerCase() === "delete", [typed]);
  const run = async () => {
    setBusy(true);
    const res = await sketchbookApi.deleteBook(token);
    setBusy(false);
    if (!res.ok) { setError(errorText(res.json?.error || res.error)); return; }
    onDone();
  };
  return (
    <SketchDialog title="Delete my sketchbook" onClose={onClose}>
      <p className="msb-modal-lead">Every page and picture goes for good, and your sketchbook link stops working. Type <strong>delete</strong> to confirm.</p>
      <label className="msb-field"><span>Type delete</span><input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" /></label>
      {error ? <p className="msb-error" role="alert">{error}</p> : null}
      <div className="msb-modal-actions">
        <button type="button" className="msb-button is-quiet" onClick={onClose}>Keep it</button>
        <button type="button" className="msb-button is-danger" disabled={!ok || busy} onClick={run}>{busy ? "Deleting…" : "Delete everything"}</button>
      </div>
    </SketchDialog>
  );
}
