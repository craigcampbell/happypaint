import { useCallback, useEffect, useMemo, useState } from "react";
import AdminLogin from "./AdminLogin";
import { CalendarEventHero } from "./CalendarEventPage";
import { clearAdminToken, getAdminToken } from "../utils/adminAuth";
import {
  CALENDAR_ROOMS, EVENT_KINDS, FAN_DISCLAIMER, KIND_LABELS, LIMITS, LINK_PATHS, occurrencesBetween, validateSeries,
} from "../data/eventCalendar";
import { addDays, dateLine, localToday } from "../utils/eventDates";
import "./discovery.css";
import "./events.css";

// /admin/events: the owner's schedule (spec 5.7.6). Behind the admin login and 2FA, like
// Curator: edits live in this tab's memory only, and a 409 (someone else saved first)
// blocks saving until "Reload server content". Only Drawesome lists public events; this
// page is where it does so. Reported plans join this page with event planning.

const FIELD_LABELS = {
  id: "Id", title: "Title", emoji: "Emoji", kind: "Kind", region: "Region", rule: "Date rule", days: "Length in days",
  blurb: "What the day is", prompt: "Drawing idea", more: "More ideas", note: "Note", room: "Room", path: "Link-out",
  sourceUrl: "Source link", sourceLabel: "Source link text", priority: "Priority", published: "Published",
  verifyBy: "Check the date again by", verifySource: "Where did you check the date?", series: "Event",
};
const ERROR_TEXT = {
  reserved_id: "That id belongs to a community invitation or is reserved. Pick another.",
  bad_id: "Use 3 to 40 lowercase letters, digits and single dashes.",
  too_long: "That is too long.",
  language: "Some of those words can't be used.",
  fan_title: "A fan week title can't say official, presents, sponsored, partner, ™, © or ®.",
  fan_unverified: "Add where you checked the date (or the free original text for a book day) before publishing a fan week.",
  bad_rule: "Check the date rule: February 29 and a fifth weekday are not allowed, and a dated table needs one date per year (its own year).",
  rule_locked: "This event's date is computed every year and can't be changed here.",
  kind_locked: "The kind of a seeded event can't change.",
  too_many_series: "There are already 60 added events. Delete one first.",
  persistence_failed: "The server couldn't save. Nothing changed. Try again.",
  revision_conflict: "Someone else changed the schedule.",
};
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ORDINALS = { 1: "first", 2: "second", 3: "third", 4: "fourth", "-1": "last" };
const ADMIN_EXTRA = ["source", "overridden", "tableEndsIn"];

function errorText(result) {
  if (!result || result.ok) return "";
  return ERROR_TEXT[result.error] || `Check “${FIELD_LABELS[result.field] || result.field}”.`;
}

function ruleText(rule) {
  if (!rule) return "";
  switch (rule.type) {
    case "fixed": return `Every year on ${MONTH_NAMES[rule.month - 1]} ${rule.day}`;
    case "nth": return `Every year on the ${ORDINALS[rule.n]} ${WEEKDAY_NAMES[rule.weekday]} of ${MONTH_NAMES[rule.month - 1]}`;
    case "easter": return `${rule.offset ? `${Math.abs(rule.offset)} days ${rule.offset > 0 ? "after" : "before"} ` : ""}${rule.orthodox ? "Orthodox" : "Western"} Easter, every year`;
    case "dates": return `Dated table: ${Object.values(rule.dates || {}).join(", ")}`;
    case "once": return `Once, on ${rule.start}`;
    default: return "";
  }
}

// The series as the edit form holds it: the admin-only extras removed, `more` padded to
// three inputs, and a dated table as editable text.
function toDraft(series) {
  const draft = { ...series };
  for (const key of ADMIN_EXTRA) delete draft[key];
  draft.more = [...(series.more || []), "", "", ""].slice(0, LIMITS.more);
  if (series.rule?.type === "dates") draft._datesText = Object.values(series.rule.dates || {}).join("\n");
  return draft;
}
// The draft as validateSeries and the server take it.
function candidateOf(draft) {
  const out = {};
  for (const [key, value] of Object.entries(draft)) if (!key.startsWith("_")) out[key] = value;
  out.more = (draft.more || []).map((s) => String(s || "").trim()).filter(Boolean);
  for (const key of ["note", "room", "path", "sourceUrl", "sourceLabel", "verifyBy", "verifySource"]) {
    if (out[key] === "" || out[key] === undefined) out[key] = null;
  }
  if (draft.rule?.type === "dates") {
    const dates = {};
    for (const line of String(draft._datesText || "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) dates[line.slice(0, 4)] = line;
    out.rule = { type: "dates", dates };
  }
  return out;
}
const asInt = (value) => (value === "" || value === null || value === undefined ? undefined : Number(value));
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function eighteenMonthYear(today) {
  const [y, m] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + 18, 1)).getUTCFullYear();
}
function needsCheck(series, today) {
  const reasons = [];
  if (series.verifyBy && series.verifyBy < today) reasons.push(`Re-check the date (due ${series.verifyBy})`);
  if (series.tableEndsIn && Number(series.tableEndsIn) < eighteenMonthYear(today)) reasons.push(`Its dated table ends in ${series.tableEndsIn}`);
  return reasons;
}

function RuleEditor({ draft, locked, onChange, onDatesText }) {
  const rule = draft.rule || { type: "fixed", month: 1, day: 1 };
  if (locked) return <p className="admin-events-hint">{ruleText(rule)}. Computed every year; it can&apos;t be changed here.</p>;
  const set = (patch) => onChange({ ...rule, ...patch });
  const switchType = (type) => {
    const today = localToday();
    const fresh = {
      fixed: { type, month: 1, day: 1 }, nth: { type, month: 1, weekday: 1, n: 1 }, easter: { type, offset: 0 },
      dates: { type, dates: {} }, once: { type, start: addDays(today, 30) },
    }[type];
    onChange(fresh);
    if (type === "dates") onDatesText("");
  };
  return <div>
    <label>Rule type<select value={rule.type} onChange={(e) => switchType(e.target.value)}>
      <option value="fixed">Same date every year</option><option value="nth">A weekday of a month (third Monday…)</option>
      <option value="easter">From Easter</option><option value="dates">A table of dates</option><option value="once">Once</option>
    </select></label>
    {rule.type === "fixed" || rule.type === "nth" ? <div className="admin-events-row2">
      <label>Month<select value={rule.month} onChange={(e) => set({ month: Number(e.target.value) })}>{MONTH_NAMES.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}</select></label>
      {rule.type === "fixed"
        ? <label>Day<input type="number" min="1" max="31" value={rule.day ?? ""} onChange={(e) => set({ day: asInt(e.target.value) })} /></label>
        : <>
          <label>Which<select value={rule.n} onChange={(e) => set({ n: Number(e.target.value) })}>{[1, 2, 3, 4, -1].map((n) => <option key={n} value={n}>{ORDINALS[n]}</option>)}</select></label>
          <label>Weekday<select value={rule.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>{WEEKDAY_NAMES.map((name, i) => <option key={name} value={i}>{name}</option>)}</select></label>
        </>}
    </div> : null}
    {rule.type === "easter" ? <div className="admin-events-row2">
      <label>Days from Easter<input type="number" min={-LIMITS.easterOffset} max={LIMITS.easterOffset} value={rule.offset ?? 0} onChange={(e) => set({ offset: asInt(e.target.value) ?? 0 })} /></label>
      <label className="admin-events-check"><input type="checkbox" checked={!!rule.orthodox} onChange={(e) => onChange(e.target.checked ? { type: "easter", offset: rule.offset ?? 0, orthodox: true } : { type: "easter", offset: rule.offset ?? 0 })} />Orthodox Easter</label>
    </div> : null}
    {rule.type === "dates" ? <label>Dates, one per line (YYYY-MM-DD, one per year, up to {LIMITS.datesYears})
      <textarea rows={4} value={draft._datesText || ""} onChange={(e) => onDatesText(e.target.value)} /></label> : null}
    {rule.type === "once" ? <label>Start date<input type="date" value={rule.start || ""} onChange={(e) => set({ start: e.target.value })} /></label> : null}
  </div>;
}

// Section 5: planned events people reported (/api/admin/plans). The second distinct
// reporter holds a plan; a moderator removes it or restores it here.
function ReportedPlans({ token }) {
  const [list, setList] = useState(null);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    fetch("/api/admin/plans?filter=reported", { cache: "no-store", headers: { "x-admin-key": token } })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!active) return;
        if (!response.ok || !Array.isArray(data?.plans)) { setError(`Reported plans could not load (${response.status}).`); return; }
        setList(data.plans); setInfo({ total: data.total, cap: data.cap, enabled: data.enabled }); setError("");
      })
      .catch(() => { if (active) setError("Reported plans could not load."); });
    return () => { active = false; };
  }, [token, attempt]);
  const act = async (id, action) => {
    setBusyId(id);
    try {
      const response = await fetch(`/api/admin/plans/${encodeURIComponent(id)}/${action}`, { method: "POST", cache: "no-store", headers: { "x-admin-key": token } });
      if (!response.ok) throw new Error(String(response.status));
      setAttempt((n) => n + 1);
    } catch (err) {
      setError(`That didn’t work (${err.message}). Try again.`);
    } finally {
      setBusyId("");
    }
  };
  const when = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  return <section aria-labelledby="admin-events-plans"><h2 id="admin-events-plans">Reported plans</h2>
    <p className="admin-events-hint">Events people planned for their own rooms, link-only. {info ? `${info.total} of at most ${info.cap} plans on the server; planning is ${info.enabled ? "on" : "off"}.` : ""}</p>
    {error ? <p role="alert" className="admin-events-error">{error}</p> : null}
    {!list ? <p role="status">Loading reported plans…</p> : !list.length ? <p>No reported plans.</p> : <div className="admin-events-scroll"><table>
      <thead><tr><th scope="col">Starts</th><th scope="col">Title</th><th scope="col">Idea</th><th scope="col">Room</th><th scope="col">Reports</th><th scope="col">Status</th><th scope="col"><span className="events-sr">Actions</span></th></tr></thead>
      <tbody>{list.map((plan) => <tr key={plan.id}>
        <td>{when(plan.startsAt)}</td>
        <td>{plan.title}</td>
        <td>{plan.theme}</td>
        <td><a href={`/watch/${encodeURIComponent(plan.room)}`}>{plan.room}</a></td>
        <td>{plan.reports}</td>
        <td>{plan.status}{plan.statusReason ? ` (${plan.statusReason})` : ""}{plan.ownerBlocked ? " · owner blocked" : ""}</td>
        <td><div className="admin-events-actions">
          {plan.status !== "removed" ? <button type="button" disabled={busyId === plan.id} onClick={() => act(plan.id, "remove")}>Remove</button> : null}
          {plan.status === "held" || plan.status === "removed" ? <button type="button" disabled={busyId === plan.id} onClick={() => act(plan.id, "restore")}>Restore</button> : null}
        </div></td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

export default function AdminEvents({ onNavigate }) {
  const [token, setToken] = useState(getAdminToken);
  const [doc, setDoc] = useState(null);
  const [edits, setEdits] = useState({}); // id -> draft; memory only, kept on errors
  const [added, setAdded] = useState([]); // ids of new events not saved yet
  const [selectedId, setSelectedId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [addForm, setAddForm] = useState({ id: "", title: "", kind: "fan", start: "", days: 7, repeats: "once" });
  const today = useMemo(() => localToday(), []);

  const request = useCallback(async (path, options = {}) => {
    const response = await fetch(path, { ...options, cache: "no-store", headers: { "Content-Type": "application/json", "x-admin-key": token } });
    if (response.status === 401) {
      clearAdminToken(); setToken(""); setDoc(null);
      throw new Error("Session expired. Sign in again. Your edits are kept in this tab.");
    }
    const data = await response.json().catch(() => null);
    if (response.status === 409) {
      setBlocked(true);
      throw new Error("Someone else changed the schedule. Your edits are kept. Reload server content before saving again.");
    }
    if (!response.ok) {
      const detail = ERROR_TEXT[data?.error] || (data?.field ? `Check “${FIELD_LABELS[data.field] || data.field}”.` : `Request failed (${response.status}).`);
      throw new Error(`${detail} Your edits are kept.`);
    }
    if (!data || !Number.isSafeInteger(data.revision) || !Array.isArray(data.series) || !Array.isArray(data.occurrences)) throw new Error("Invalid server response. Your edits are kept.");
    return data;
  }, [token]);

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    request("/api/admin/event-calendar").then((data) => { if (active) { setDoc(data); setError(""); } }).catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [token, request]);

  const seriesById = useMemo(() => new Map((doc?.series || []).map((s) => [s.id, s])), [doc]);
  const stored = selectedId ? seriesById.get(selectedId) : null;
  const isNew = added.includes(selectedId) && !stored;
  const draft = selectedId ? edits[selectedId] || (stored ? toDraft(stored) : null) : null;
  const source = stored?.source || (isNew ? "custom" : "");
  const candidate = draft ? candidateOf(draft) : null;
  const checked = candidate ? validateSeries(candidate, { custom: source === "custom" }) : null;
  const dirty = !!draft && (isNew || !sameJson(candidateOf(draft), candidateOf(toDraft(stored))));
  const anyDirty = added.length > 0 || Object.entries(edits).some(([id, d]) => seriesById.has(id) && !sameJson(candidateOf(d), candidateOf(toDraft(seriesById.get(id)))));
  const ruleLocked = source === "seed" && !["dates", "once"].includes(stored?.rule?.type);

  useEffect(() => {
    const warn = (event) => { if (anyDirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [anyDirty]);

  const status = (series) => !series?.published ? "Draft" : series.kind === "faith" && doc && !doc.settings.faith ? "Hidden" : "Published";
  const update = (patch) => setEdits((current) => ({ ...current, [selectedId]: { ...draft, ...patch } }));
  const select = (id) => {
    setSelectedId(id); setMessage(""); setError("");
    requestAnimationFrame(() => document.getElementById("admin-events-panel")?.scrollIntoView({ block: "start", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  };
  const dropEdit = (id) => {
    setEdits((current) => { const next = { ...current }; delete next[id]; return next; });
    setAdded((current) => current.filter((x) => x !== id));
  };

  const reload = async () => {
    if ((anyDirty || blocked) && !window.confirm("Reload server content and discard your local edits?")) return;
    setBusy(true); setError(""); setMessage("");
    try { setDoc(await request("/api/admin/event-calendar")); setEdits({}); setAdded([]); setBlocked(false); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const save = async () => {
    if (busy || blocked || !checked?.ok) return;
    const id = selectedId;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await request(`/api/admin/event-calendar/series/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ revision: doc.revision, series: checked.series }) });
      const saved = result.series.find((s) => s.id === id);
      if (!saved) throw new Error("The server did not return the saved event. Reload server content.");
      setDoc(result); dropEdit(id);
      setMessage(`Saved “${saved.title}”. ${saved.published ? "Public pages show it within five minutes." : "It is a draft: nothing public shows it."}`);
    } catch (err) { setError(err.message || "Network error. Your edits are kept."); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (busy || blocked || !stored) return;
    const seed = source === "seed";
    if (!window.confirm(seed ? `Reset “${stored.title}” to the original words? Every saved change to it is dropped.` : `Delete “${stored.title}” from the calendar?`)) return;
    const id = selectedId;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await request(`/api/admin/event-calendar/series/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ revision: doc.revision }) });
      setDoc(result); dropEdit(id);
      if (!seed) setSelectedId("");
      setMessage(seed ? "Back to the original words." : "Deleted.");
    } catch (err) { setError(err.message || "Network error."); }
    finally { setBusy(false); }
  };

  const setFaith = async (faith) => {
    if (busy || blocked || !doc) return;
    setBusy(true); setError(""); setMessage("");
    try {
      setDoc(await request("/api/admin/event-calendar/settings", { method: "PUT", body: JSON.stringify({ revision: doc.revision, settings: { faith } }) }));
      setMessage(faith ? "Faith festivals are shown." : "Faith festivals are hidden everywhere public.");
    } catch (err) { setError(err.message || "Network error."); }
    finally { setBusy(false); }
  };

  const addError = (() => {
    const id = addForm.id.trim();
    if (!id) return "";
    if (seriesById.has(id) || edits[id]) return "An event with that id exists already.";
    return "";
  })();
  const startAdd = (event) => {
    event.preventDefault();
    const id = addForm.id.trim();
    if (!id || addError || !/^\d{4}-\d{2}-\d{2}$/.test(addForm.start)) return;
    const [, month, day] = addForm.start.split("-").map(Number);
    const fresh = {
      id, title: addForm.title.trim(), emoji: addForm.kind === "fan" ? "⭐" : "🎨", kind: addForm.kind, region: "world",
      rule: addForm.repeats === "yearly" ? { type: "fixed", month, day } : { type: "once", start: addForm.start },
      days: asInt(addForm.days) || 1, blurb: "", prompt: "", more: ["", "", ""], note: "", room: null, path: null,
      sourceUrl: "", sourceLabel: "", priority: 1, published: false, verifyBy: "", verifySource: "",
    };
    setEdits((current) => ({ ...current, [id]: fresh }));
    setAdded((current) => [...current, id]);
    setAddForm({ id: "", title: "", kind: "fan", start: "", days: 7, repeats: "once" });
    select(id);
  };

  // An in-page rendering of the public page's header (drafts are not public).
  const preview = (() => {
    if (!checked?.ok) return null;
    const series = checked.series;
    const occurrences = occurrencesBetween([series], addDays(today, -400), addDays(today, 800));
    const next = occurrences.find((o) => o.end >= today) || null;
    const roomTitle = series.room ? doc?.occurrences.find((o) => o.room?.code === series.room)?.room?.title || series.room : "";
    const room = series.room ? { code: series.room, title: roomTitle } : null;
    return {
      series: { ...series, room },
      current: null, next: next ? { ...next, room } : null, previous: null,
      sharing: { open: false, opens: null, until: null },
      disclaimer: series.kind === "fan" ? FAN_DISCLAIMER : null,
    };
  })();

  if (!token) return <AdminLogin title="Events calendar sign-in" intro={error || undefined} onNavigate={onNavigate} backTo="/admin" backLabel="← Admin" onAuthed={(next) => { setToken(next); setBlocked(false); }} />;

  const quiet = doc ? doc.series.filter((s) => !doc.occurrences.some((o) => o.id === s.id)) : [];
  const fieldError = (field) => checked && !checked.ok && checked.field === field ? <span className="admin-events-field-error" role="alert">{errorText(checked)}</span> : null;
  const text = (field, { area = false, max } = {}) => <label>{FIELD_LABELS[field]}{max ? <small>{String(draft[field] || "").length}/{max}</small> : null}
    {area
      ? <textarea rows={3} maxLength={max} value={draft[field] || ""} onChange={(e) => update({ [field]: e.target.value })} />
      : <input maxLength={max} value={draft[field] || ""} onChange={(e) => update({ [field]: e.target.value })} />}
    {fieldError(field)}</label>;
  const filmWeek = draft?.kind === "fan" && !candidate?.sourceUrl;

  return <main className="admin-events">
    <div className="admin-events-toolbar"><button type="button" onClick={() => { if (!anyDirty || window.confirm("Leave and discard unsaved edits?")) onNavigate("/admin"); }}>← Admin overview</button><h1>Events calendar</h1><button type="button" disabled={busy} onClick={reload}>Reload server content</button></div>
    <p>Drawesome&apos;s public drawing days. Only events saved here or in the seed appear on /events. Public pages are cached for up to five minutes.</p>
    {error ? <p role="alert" className="admin-events-error">{error}</p> : null}
    {message ? <p role="status" className="admin-events-ok">{message}</p> : null}
    {!doc ? <p role="status">{error ? "Server content unavailable. Retry with Reload server content." : "Loading the schedule…"}</p> : <>
      <section aria-labelledby="admin-events-settings"><h2 id="admin-events-settings">Settings</h2>
        <label className="admin-events-check"><input type="checkbox" checked={doc.settings.faith} disabled={busy || blocked} onChange={(e) => setFaith(e.target.checked)} />Show faith festivals</label>
        <p className="admin-events-hint">Revision {doc.revision}{doc.updatedAt ? ` · last saved ${doc.updatedAt}` : " · the seed, unedited"}</p>
      </section>
      <div className={`admin-events-layout${draft ? " has-panel" : ""}`}>
        <div>
          <section aria-labelledby="admin-events-next"><h2 id="admin-events-next">Next 13 months</h2>
            <div className="admin-events-scroll"><table>
              <thead><tr><th scope="col">Date</th><th scope="col">Event</th><th scope="col">Kind</th><th scope="col">Room</th><th scope="col">Status</th><th scope="col"><span className="events-sr">Edit</span></th></tr></thead>
              <tbody>{doc.occurrences.map((o) => {
                const series = seriesById.get(o.id);
                const reasons = series ? needsCheck(series, today) : [];
                return <tr key={o.key} className={selectedId === o.id ? "is-selected" : undefined}>
                  <td>{o.start === o.end ? o.start : `${o.start} to ${o.end}`}</td>
                  <td>{o.emoji} {o.title}{reasons.length ? <span className="admin-events-flag" title={reasons.join(". ")}>Check: {reasons.join(". ")}</span> : null}</td>
                  <td>{KIND_LABELS[o.kind]}</td>
                  <td>{o.room ? o.room.code : series?.room ? `${series.room} (off)` : "–"}</td>
                  <td><span className="admin-events-status" data-status={status(series)}>{status(series)}</span></td>
                  <td><button type="button" aria-label={`Edit ${o.title}`} onClick={() => select(o.id)}>Edit</button></td>
                </tr>;
              })}</tbody>
            </table></div>
            {quiet.length ? <><h3>Nothing in the next 13 months</h3><ul>{quiet.map((s) => {
              const reasons = needsCheck(s, today);
              return <li key={s.id}>{s.emoji} {s.title} · {status(s)} · {ruleText(s.rule)}{reasons.length ? <span className="admin-events-flag">Check: {reasons.join(". ")}</span> : null} <button type="button" aria-label={`Edit ${s.title}`} onClick={() => select(s.id)}>Edit</button></li>;
            })}</ul></> : null}
          </section>
          <section aria-labelledby="admin-events-add"><h2 id="admin-events-add">Add a fan week or Drawesome day</h2>
            <form className="admin-events-add" onSubmit={startAdd}>
              <div className="admin-events-row2">
                <label>Id<small>lowercase-with-dashes, used in /events/&lt;id&gt;</small><input value={addForm.id} maxLength={LIMITS.idMax} onChange={(e) => setAddForm({ ...addForm, id: e.target.value.toLowerCase() })} /></label>
                <label>Title<small>generic for a film week</small><input value={addForm.title} maxLength={LIMITS.title} onChange={(e) => setAddForm({ ...addForm, title: e.target.value })} /></label>
                <label>Kind<select value={addForm.kind} onChange={(e) => setAddForm({ ...addForm, kind: e.target.value })}><option value="fan">Fan week</option><option value="drawesome">Drawesome day</option></select></label>
                <label>Start date<input type="date" value={addForm.start} onChange={(e) => setAddForm({ ...addForm, start: e.target.value })} /></label>
                <label>Days<input type="number" min="1" max={LIMITS.days} value={addForm.days} onChange={(e) => setAddForm({ ...addForm, days: e.target.value })} /></label>
                <label>Repeats<select value={addForm.repeats} onChange={(e) => setAddForm({ ...addForm, repeats: e.target.value })}><option value="once">Once</option><option value="yearly">Every year</option></select></label>
              </div>
              {addError ? <p role="alert" className="admin-events-field-error">{addError}</p> : null}
              <button type="submit" disabled={busy || !addForm.id.trim() || !addForm.start || !!addError}>Start editing it</button>
              <p className="admin-events-hint">It starts as a draft. Fill in its words, then save.</p>
            </form>
          </section>
          <ReportedPlans token={token} />
        </div>
        {draft ? <section id="admin-events-panel" className="admin-events-panel" aria-labelledby="admin-events-edit-title">
          <h2 id="admin-events-edit-title">Edit {draft.emoji} {candidate.title || draft.id}</h2>
          <p className="admin-events-hint">{isNew ? "New event, not saved yet" : source === "seed" ? `Seeded event${stored.overridden.length ? ` · changed: ${stored.overridden.join(", ")}` : " · original words"}` : "Added event"} · {dirty ? "Unsaved edits" : "Saved"} · <code>/events/{draft.id}</code></p>
          {draft.kind === "fan" ? <div className="admin-events-fan" role="note"><strong>Fan week rules</strong><ul>
            <li>Keep the title generic (“Superhero Week”). Name the film or book only in “What the day is”, factually, with its date.</li>
            <li>Never “official”, “presents”, “sponsored” or “partner”. No logos, posters, stills or character art anywhere.</li>
            <li>The drawing idea invites the child&apos;s own take. Never ask for a specific character or for traced official art.</li>
            <li>No link to a studio&apos;s site. Only a public-domain book day may link to the free original text.</li>
            <li>Film weeks stay drafts until the copyright notice naming Drawesome&apos;s designated agent is on the Safety page.</li>
          </ul></div> : null}
          <form onSubmit={(e) => { e.preventDefault(); save(); }}>
            <fieldset disabled={busy}>
              {text("title", { max: LIMITS.title })}
              <div className="admin-events-row2">
                <label>Emoji<input value={draft.emoji || ""} maxLength={LIMITS.emojiUnits} onChange={(e) => update({ emoji: e.target.value })} />{fieldError("emoji")}</label>
                <label>Kind{source === "seed"
                  ? <input value={KIND_LABELS[draft.kind]} readOnly />
                  : <select value={draft.kind} onChange={(e) => update({ kind: e.target.value })}>{EVENT_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}</select>}</label>
                <label>Region<small>world, or a country code (US)</small><input value={draft.region || ""} maxLength={5} onChange={(e) => { const v = e.target.value.trim(); update({ region: /^[a-z]{2}$/i.test(v) ? v.toUpperCase() : v.toLowerCase() }); }} />{fieldError("region")}</label>
              </div>
              <fieldset><legend>{FIELD_LABELS.rule}</legend>
                <RuleEditor draft={draft} locked={ruleLocked} onChange={(rule) => update({ rule })} onDatesText={(value) => update({ _datesText: value })} />
                {fieldError("rule")}
                <div className="admin-events-row2">
                  <label>{FIELD_LABELS.days}<input type="number" min="1" max={LIMITS.days} value={draft.days ?? ""} onChange={(e) => update({ days: asInt(e.target.value) })} />{fieldError("days")}</label>
                  <label>{FIELD_LABELS.priority}<small>0 to 9; higher wins a shared room</small><input type="number" min="0" max={LIMITS.priority} value={draft.priority ?? ""} onChange={(e) => update({ priority: asInt(e.target.value) })} />{fieldError("priority")}</label>
                </div>
              </fieldset>
              {text("blurb", { area: true, max: LIMITS.blurb })}
              {text("prompt", { max: LIMITS.prompt })}
              <fieldset><legend>{FIELD_LABELS.more}</legend>{(draft.more || []).map((idea, i) => <input key={i} aria-label={`More idea ${i + 1}`} maxLength={LIMITS.prompt} value={idea} onChange={(e) => update({ more: draft.more.map((m, j) => (j === i ? e.target.value : m)) })} />)}{fieldError("more")}</fieldset>
              {text("note", { max: LIMITS.note })}
              <div className="admin-events-row2">
                <label>{FIELD_LABELS.room}<select value={draft.room || ""} onChange={(e) => update({ room: e.target.value || null })}><option value="">No shared room</option>{CALENDAR_ROOMS.map((code) => <option key={code} value={code}>{code}</option>)}</select>{fieldError("room")}</label>
                {source === "seed" && (stored?.path || draft.path) ? <label>{FIELD_LABELS.path}<select value={draft.path || ""} onChange={(e) => update({ path: e.target.value || null })}><option value="">An /events page</option>{LINK_PATHS.map((p) => <option key={p} value={p}>{p}</option>)}</select>{fieldError("path")}</label> : null}
              </div>
              {draft.kind === "faith" || ["mlk-day", "juneteenth", "womens-day"].includes(draft.id) ? <p className="admin-events-hint">Faith festivals and civic days of remembrance get no shared public room.</p> : null}
              {text("sourceUrl", { max: LIMITS.url })}
              {text("sourceLabel", { max: LIMITS.sourceLabel })}
              <fieldset><legend>Only you see these</legend>
                {text("verifySource", { max: LIMITS.url })}
                <label>{FIELD_LABELS.verifyBy}<input type="date" value={draft.verifyBy || ""} onChange={(e) => update({ verifyBy: e.target.value })} />{fieldError("verifyBy")}</label>
              </fieldset>
              <label className="admin-events-check"><input type="checkbox" checked={!!draft.published} disabled={filmWeek && !draft.published && !candidate.verifySource} onChange={(e) => update({ published: e.target.checked })} />Published</label>
              {filmWeek && !candidate.verifySource ? <p className="admin-events-hint">Add where you checked the date before publishing a film week.</p> : null}
              {fieldError("published")}
              {checked && !checked.ok && !["title", "emoji", "region", "rule", "days", "priority", "blurb", "prompt", "more", "note", "room", "path", "sourceUrl", "sourceLabel", "verifySource", "verifyBy", "published"].includes(checked.field)
                ? <p role="alert" className="admin-events-field-error">{errorText(checked)}</p> : null}
            </fieldset>
            <div className="admin-events-actions">
              <button type="submit" disabled={busy || blocked || !checked?.ok || !dirty}>Save</button>
              {dirty ? <button type="button" disabled={busy} onClick={() => { dropEdit(selectedId); if (isNew) setSelectedId(""); }}>Discard edits</button> : null}
              {!isNew && source === "seed" && stored.overridden.length ? <button type="button" disabled={busy || blocked} onClick={remove}>Reset to the original words</button> : null}
              {!isNew && source === "custom" ? <button type="button" disabled={busy || blocked} onClick={remove}>Delete this event</button> : null}
              {!isNew && stored?.published && !stored.path ? <a href={`/events/${encodeURIComponent(draft.id)}`} target="_blank" rel="noopener noreferrer">Open the public page ↗</a> : null}
              <button type="button" onClick={() => setSelectedId("")}>Close</button>
            </div>
          </form>
          <section className="admin-events-preview" aria-label="Preview, not public"><h3>Preview · not public</h3>
            {preview ? <div className="site-page discovery-page event-page"><div className="discovery-main"><CalendarEventHero view={preview} today={today} preview /></div></div>
              : <p>{errorText(checked) || "Fill in the event to see the preview."}</p>}
            {preview?.next ? <p className="admin-events-hint">Next date: {dateLine(preview.next.start, preview.next.end)}</p> : null}
          </section>
        </section> : null}
      </div>
    </>}
  </main>;
}
