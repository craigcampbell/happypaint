// The "Advent" tab of /admin (docs/specs/advent.md 6.7): all 25 days with their
// status, the event budget, and per day Generate / Approve / Reject / Upload
// replacement / Hide. Pictures load on demand through the admin key header and
// are shown as blob URLs (never in a public URL).
import { useCallback, useEffect, useRef, useState } from "react";
import "./admin-advent.css";

const ERROR_WORDS = {
  unusable_page: "The picture was not clean line art",
  content_blocked: "A safety reviewer said no",
  brand_blocked: "A safety reviewer said no (a brand or character)",
  provider_unavailable: "The image service did not answer",
  budget_exhausted: "Budget used up",
  interrupted: "The server restarted during the attempt",
  no_content: "The content file is invalid",
};
const STATUS_WORDS = { empty: "No page yet", queued: "Queued", generating: "Generating…", review: "Waiting for review", published: "Published", failed: "Failed" };
const money = (micro) => `$${(Math.max(0, micro) / 1_000_000).toFixed(2)}`;

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(file);
  });
}

function AdminPicture({ src, adminKey, alt }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let live = true;
    let made = "";
    fetch(src, { cache: "no-store", headers: { "x-admin-key": adminKey } })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => { if (blob && live) { made = URL.createObjectURL(blob); setUrl(made); } })
      .catch(() => {});
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [src, adminKey]);
  return url ? <img src={url} alt={alt} className="admin-advent-pic" /> : <span className="admin-advent-pic is-loading" role="img" aria-label={`${alt} (loading)`} />;
}

function DayRow({ day, adminKey, act, showPictures, generationOn }) {
  const [open, setOpen] = useState(false);
  const [upload, setUpload] = useState({ title: "", idea: "" });
  const fileRef = useRef(null);
  const pictures = open || showPictures;
  const waiting = day.candidates.filter((c) => !c.published);
  const live = day.candidates.find((c) => c.published);
  const releases = new Date(day.releasesAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const sendUpload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) { act.note(`Day ${day.day}: the file is over 6 MB.`); return; }
    const image = await readFile(file);
    const body = { image };
    if (upload.title.trim()) body.title = upload.title.trim();
    if (upload.idea.trim()) body.idea = upload.idea.trim();
    await act.run(`/api/admin/advent/days/${day.day}/replace`, "POST", body, `Day ${day.day}: replacement published.`);
    if (fileRef.current) fileRef.current.value = "";
  };
  return (
    <li className={`admin-advent-day is-${day.status}${day.hidden ? " is-hidden" : ""}`}>
      <div className="admin-advent-head">
        <strong className="admin-advent-num">{day.day}</strong>
        <div className="admin-advent-words">
          <strong>{day.title || "(no title)"}</strong>
          <span className="admin-muted">{day.styleLabel || "?"} · opens {releases} (your time){day.released ? " · released" : ""}</span>
        </div>
        <span className={`admin-advent-chip is-${day.status}`}>{STATUS_WORDS[day.status] || day.status}{day.hidden ? " · hidden" : ""}</span>
      </div>
      {day.lastError ? <p className="admin-advent-error">{ERROR_WORDS[day.lastError.code] || day.lastError.code}{day.lastError.stage ? ` (${day.lastError.stage})` : ""}</p> : null}
      {pictures ? (
        <div className="admin-advent-pics">
          {live ? (
            <figure><AdminPicture src={`/api/admin/advent/days/${day.day}/preview.png?r=${day.rev}`} adminKey={adminKey} alt={`Day ${day.day} published page`} /><figcaption>Live ({day.source})</figcaption></figure>
          ) : null}
          {waiting.map((c) => (
            <figure key={c.id}>
              <AdminPicture src={`/api/admin/advent/days/${day.day}/candidates/${c.id}.png`} adminKey={adminKey} alt={`Day ${day.day} candidate`} />
              <figcaption>
                {c.review === "passed" ? "Passed review" : "Needs your review"}{c.hold ? " · held" : ""} · {money(c.costMicroUsd)}
                <span className="admin-advent-btns">
                  <button type="button" onClick={() => act.run(`/api/admin/advent/days/${day.day}/approve`, "POST", { candidate: c.id }, `Day ${day.day}: approved.`)}>Approve</button>
                  <button type="button" onClick={() => act.run(`/api/admin/advent/days/${day.day}/candidates/${c.id}`, "DELETE", undefined, `Day ${day.day}: candidate rejected.`)}>Reject</button>
                </span>
              </figcaption>
            </figure>
          ))}
          {!live && !waiting.length ? <p className="admin-muted">No pictures yet.</p> : null}
        </div>
      ) : null}
      <div className="admin-advent-btns">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={pictures}>{pictures ? "Hide pictures" : "Show pictures"}</button>
        <button type="button" disabled={!generationOn || day.status === "queued" || day.status === "generating"}
          onClick={() => act.run(`/api/admin/advent/days/${day.day}/generate`, "POST", {}, `Day ${day.day}: queued.`)}>Generate new</button>
        <button type="button" onClick={() => act.run(`/api/admin/advent/days/${day.day}/visibility`, "PUT", { hidden: !day.hidden }, `Day ${day.day}: ${day.hidden ? "visible again" : "hidden"}.`)}>
          {day.hidden ? "Unhide" : "Hide"}
        </button>
      </div>
      <details className="admin-advent-upload">
        <summary>Upload replacement</summary>
        <label>Picture (PNG, JPEG or WebP line art, up to 6 MB) <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" /></label>
        <label>New title (optional) <input value={upload.title} maxLength={48} onChange={(e) => setUpload((u) => ({ ...u, title: e.target.value }))} /></label>
        <label>New idea (optional) <input value={upload.idea} maxLength={120} onChange={(e) => setUpload((u) => ({ ...u, idea: e.target.value }))} /></label>
        <button type="button" onClick={sendUpload}>Upload and publish</button>
      </details>
    </li>
  );
}

export default function AdminAdvent({ adminKey, onUnauthorized }) {
  const [doc, setDoc] = useState(null);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState("");
  const [showAll, setShowAll] = useState(false);
  const mounted = useRef(true);

  const call = useCallback(async (path, method = "GET", body) => {
    const res = await fetch(path, {
      method, cache: "no-store", redirect: "error",
      headers: { "x-admin-key": adminKey, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 401 || res.status === 403) { onUnauthorized(); throw Object.assign(new Error("unauthorized"), { code: "unauthorized" }); }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(data?.error || `status ${res.status}`), { code: data?.error || `status_${res.status}` });
    return data;
  }, [adminKey, onUnauthorized]);

  const load = useCallback(async () => {
    try {
      const data = await call("/api/admin/advent");
      if (mounted.current) { setDoc(data); setFailed(false); }
    } catch {
      if (mounted.current) setFailed(true);
    }
  }, [call]);

  const busy = doc && (doc.generation.running || doc.generation.queue.length);
  useEffect(() => {
    mounted.current = true;
    load();
    const timer = setInterval(load, busy ? 10_000 : 60_000);
    return () => { mounted.current = false; clearInterval(timer); };
  }, [load, busy]);

  const act = {
    note: setNote,
    run: async (path, method, body, done) => {
      setNote("Working…");
      try {
        const data = await call(path, method, body);
        if (data?.days) setDoc(data);
        setNote(done);
        load();
      } catch (error) {
        setNote(`Could not do that: ${ERROR_WORDS[error.code] || error.code || error.message}.`);
      }
    },
  };

  if (!doc) return <section className="admin-section"><h2>Advent calendar</h2><p className="admin-empty" role="status">{failed ? "Could not load the advent calendar." : "Loading…"}</p></section>;
  const { generation, budget } = doc;
  const left = budget.capMicroUsd - budget.spentMicroUsd - budget.reservedMicroUsd;
  const morePages = budget.perAttemptMicroUsd > 0 ? Math.max(0, Math.floor(left / budget.perAttemptMicroUsd)) : 0;
  const missing = doc.days.filter((d) => d.status !== "published" && !d.hidden && !d.candidates.some((c) => !c.published)).length;
  const generateRemaining = () => {
    const estimate = money(missing * budget.perAttemptMicroUsd);
    if (!window.confirm(`Make pages for every day still missing one (${missing})? At most ${estimate} from the advent budget.`)) return;
    act.run("/api/admin/advent/generate-remaining", "POST", {}, "Queued every remaining day.");
  };
  return (
    <section className="admin-section admin-advent" aria-labelledby="admin-advent-title">
      <h2 id="admin-advent-title">Advent calendar</h2>
      {!doc.content.ok ? <p className="admin-error" role="alert">The advent content file on the server is invalid: released days show “coming soon”.</p> : null}
      <div className="admin-advent-summary">
        <p><strong>AI pages: {generation.enabled ? "on" : "off"}</strong> <span className="admin-muted">(ADVENT_AI_ENABLED)</span> · model {generation.model}</p>
        <p>Second reviewer: {generation.secondReviewModel || <strong className="admin-advent-warn">off: pages wait for your approval</strong>}{generation.autoPublish ? "" : " · auto-publish off"}{generation.placeholders ? " · placeholders ON (test only)" : ""}</p>
        <p>Spent {money(budget.spentMicroUsd)} of {money(budget.capMicroUsd)} (about {morePages} more {morePages === 1 ? "page" : "pages"}){budget.exhausted ? <strong className="admin-advent-warn"> · Budget used up</strong> : null}</p>
        <meter min="0" max={budget.capMicroUsd} value={budget.spentMicroUsd} aria-label="Advent budget used" />
        {generation.running ? <p role="status">Generating day {generation.running}{generation.queue.length ? `, then ${generation.queue.join(", ")}` : ""}.</p> : null}
      </div>
      <div className="admin-advent-btns">
        <button type="button" disabled={!generation.enabled} onClick={() => act.run("/api/admin/advent/generate-ahead", "POST", {}, "Queued the next 3 days.")}>Make the next 3 days now</button>
        <button type="button" disabled={!generation.enabled || !missing} onClick={generateRemaining}>Make all remaining days</button>
        <button type="button" onClick={() => setShowAll((v) => !v)} aria-pressed={showAll}>{showAll ? "Hide all pictures" : "Show all pictures"}</button>
        <button type="button" onClick={load}>Refresh</button>
      </div>
      <p className="admin-muted" role="status">{note}</p>
      <ol className="admin-advent-days">
        {doc.days.map((day) => <DayRow key={day.day} day={day} adminKey={adminKey} act={act} showPictures={showAll} generationOn={generation.enabled} />)}
      </ol>
    </section>
  );
}
