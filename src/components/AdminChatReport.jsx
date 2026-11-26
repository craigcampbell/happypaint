// Room chat reports (chat spec 2.8, kind "chat") in the moderator console's Reports list.
//
// A report with kind "chat" carries { room, chat: { mode, verdict, category, model, sender: { key, name } } } and
// the conversation around the line in chatContext (server.js roomChatFileArgs). Its row offers Watch (invisible),
// a site-wide Block for the sender (the account, or the guest's device key; never an address) and a way to lift
// the sender's automatic chat pause, and Preserve (a legal hold, chat spec D19: POST /api/admin/reports/:id/preserve).
// It never offers Clear room: the canvas was not what was reported. A sender whose account was deleted has key null
// and the name "[deleted account]", and gets no Block or Lift buttons (Preserve stays).
//
// LegalHolds is the list of holds shown under the Chat checks card: report id, reason, held date, expiry, and the
// CyberTipline number field (GET and PATCH /api/admin/legal-holds).
import { useCallback, useEffect, useRef, useState } from "react";

// Told to the holds list when a report was just preserved (an in-page event; nothing is stored).
const HOLDS_CHANGED = "admin-legal-holds-changed";
const LEGAL_HOLD_REASONS = [
  ["cybertipline", "CyberTipline report (kept a year once the number is recorded)"],
  ["law_enforcement", "Law enforcement request (90 days, renewable)"],
  ["legal_claim", "Legal claim (90 days, renewable)"],
];
const reasonName = (reason) => ({ cybertipline: "CyberTipline report", law_enforcement: "Law enforcement request", legal_claim: "Legal claim" })[reason] || reason || "-";
const dateOf = (ts) => (Number.isFinite(Number(ts)) && ts ? new Date(Number(ts)).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "-");

function ago(ts) {
  if (!ts) return "-";
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

const senderOf = (report) => {
  const sender = report?.chat?.sender || {};
  return {
    key: typeof sender.key === "string" && /^(pb|dev):/.test(sender.key) ? sender.key : "",
    name: typeof sender.name === "string" && sender.name ? sender.name : "someone",
  };
};

// "· flagged automatically (hate) · 5m ago", or "· reported by NAME · 5m ago"; urgent ones say so.
export function ChatReportHeader({ report }) {
  const chat = report?.chat || {};
  const category = typeof chat.category === "string" && chat.category ? chat.category : "chat";
  const how = report?.source === "auto"
    ? `flagged automatically (${category})`
    : `reported by ${report?.reporterName || "someone"}`;
  const filters = chat.mode === "filters" ? " · strict filters" : "";
  return (
    <span className="admin-muted">
      {" · "}{how}{filters} · {ago(report?.ts)}
      {report?.urgent ? <span className="admin-badge admin-chat-urgent">urgent</span> : null}
    </span>
  );
}

// After one context line: whether the room saw it.
export function ChatLineMark({ line }) {
  if (line?.refused === true) return <em className="admin-muted"> (refused)</em>;
  if (line?.held === true) return <em className="admin-muted"> (held, not shown to the room)</em>;
  return null;
}

// Under the context: what the moderator is (and is not) looking at.
export function ChatSnapshotNote({ report }) {
  const sender = senderOf(report);
  return (
    <p className="admin-muted" style={{ fontSize: 12, margin: "6px 0 0" }}>
      {report?.snapshotExpired
        ? "The chat snapshot was removed 90 days after the report."
        : `Chat around the line at the time of the report, sent by ${sender.name}. Personal information is never kept.`}
    </p>
  );
}

// Watch, Block {sender}, Lift chat pause, Preserve. The caller adds Resolve.
export function ChatReportActions({ report, adminKey, onUnauthorized, onWatch, onDone }) {
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [preserving, setPreserving] = useState(false);
  const [reason, setReason] = useState("cybertipline");
  const sender = senderOf(report);

  const post = async (url, body) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
      body: JSON.stringify(body),
    });
    if (res.status === 401) {
      onUnauthorized?.();
      return null;
    }
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  };

  const block = async () => {
    if (busy || !sender.key) return;
    if (!window.confirm(`Block ${sender.name} on the whole site?`)) return;
    setBusy("block");
    setNotice("");
    try {
      const out = await post(`/api/admin/users/${encodeURIComponent(sender.key)}/block`, { reason: `room chat report ${report.id}` });
      if (!out) return;
      if (out.ok && out.data.ok) {
        setNotice(`Blocked ${sender.name}.`);
        onDone?.();
      } else setNotice("Block failed, try again.");
    } catch {
      setNotice("Block failed, network error.");
    } finally {
      setBusy("");
    }
  };

  const lift = async () => {
    if (busy || !sender.key) return;
    setBusy("lift");
    setNotice("");
    try {
      const out = await post("/api/admin/chat-check/cooloff/lift", { key: sender.key });
      if (!out) return;
      if (out.ok) setNotice(out.data.lifted ? `${sender.name} can chat again.` : `${sender.name} has no chat pause.`);
      else setNotice("Could not lift the pause, try again.");
    } catch {
      setNotice("Could not lift the pause, network error.");
    } finally {
      setBusy("");
    }
  };

  // A legal hold: a copy of this report kept outside account erasure (chat spec D19).
  const preserve = async () => {
    if (busy || !report?.id) return;
    setBusy("preserve");
    setNotice("");
    try {
      const out = await post(`/api/admin/reports/${encodeURIComponent(report.id)}/preserve`, { reason });
      if (!out) return;
      if (out.ok && out.data.hold) {
        setNotice(`Preserved until ${dateOf(out.data.hold.expiresAt)}.`);
        setPreserving(false);
        window.dispatchEvent(new Event(HOLDS_CHANGED));
      } else if (out.data.error === "already_held") {
        setNotice("This report is already preserved.");
        setPreserving(false);
      } else setNotice("Could not preserve the report, try again.");
    } catch {
      setNotice("Could not preserve the report, network error.");
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      {report?.room ? <button type="button" onClick={() => onWatch?.(report.room)}>🕵️ Watch (invisible)</button> : null}
      {sender.key ? (
        <>
          <button type="button" className="admin-danger" disabled={Boolean(busy)} onClick={block}>Block {sender.name}</button>
          <button type="button" disabled={Boolean(busy)} onClick={lift}>Lift chat pause</button>
        </>
      ) : null}
      {preserving ? (
        <span className="admin-hold-form">
          <label>
            <span className="admin-muted">Why</span>
            <select value={reason} onChange={(event) => setReason(event.target.value)} disabled={Boolean(busy)}>
              {LEGAL_HOLD_REASONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button type="button" className="admin-danger" disabled={Boolean(busy)} onClick={preserve}>Preserve this report</button>
          <button type="button" disabled={Boolean(busy)} onClick={() => setPreserving(false)}>Cancel</button>
        </span>
      ) : (
        <button type="button" disabled={Boolean(busy)} onClick={() => { setNotice(""); setPreserving(true); }}>Preserve</button>
      )}
      {notice ? <span className="admin-muted" role="status" style={{ fontSize: 12 }}>{notice}</span> : null}
    </>
  );
}

// One hold row: the CyberTipline number field, Renew (90-day holds) and a download of the preserved copy.
function HoldRow({ hold, adminKey, onUnauthorized, onChanged }) {
  const [number, setNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const patch = async (body, done) => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch(`/api/admin/legal-holds/${encodeURIComponent(hold.id)}`, {
        method: "PATCH", cache: "no-store", headers: { "Content-Type": "application/json", "x-admin-key": adminKey }, body: JSON.stringify(body),
      });
      if (res.status === 401) { onUnauthorized?.(); return; }
      const data = await res.json().catch(() => ({}));
      if (res.ok) { setNotice(done); setNumber(""); onChanged(); }
      else setNotice(data.error === "bad_number" ? "The number is digits only, up to 20." : "Could not save, try again.");
    } catch {
      setNotice("Could not save, network error.");
    } finally {
      setBusy(false);
    }
  };

  // The whole preserved copy as a JSON file, for the person filing the report. Nothing is stored in the browser.
  const download = async () => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch(`/api/admin/legal-holds/${encodeURIComponent(hold.id)}`, { cache: "no-store", headers: { "x-admin-key": adminKey } });
      if (res.status === 401) { onUnauthorized?.(); return; }
      if (!res.ok) { setNotice("Could not open the copy."); return; }
      const data = await res.json();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data.hold, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `legal-hold-${hold.id}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setNotice("Could not open the copy, network error.");
    } finally {
      setBusy(false);
    }
  };

  if (hold.unreadable) return <li className="admin-hold"><strong>{hold.id}</strong> <span className="admin-chat-warn">could not be read; it is kept</span></li>;
  return (
    <li className="admin-hold">
      <p className="admin-hold-main">
        <strong>{hold.id}</strong>
        <span className="admin-muted"> · {hold.kind === "dm" ? "Friend messages" : hold.room ? `Room ${hold.room}` : "Report"} · {reasonName(hold.reason)}</span>
      </p>
      <p className="admin-muted admin-hold-dates">Held {dateOf(hold.heldAt)} · expires {dateOf(hold.expiresAt)}{hold.renewedAt ? ` · renewed ${dateOf(hold.renewedAt)}` : ""}</p>
      {hold.cybertipline ? <p className="admin-hold-number">CyberTipline report {hold.cybertipline}{hold.recordedAt ? `, recorded ${dateOf(hold.recordedAt)}` : ""}</p> : null}
      {hold.awaitingNumber ? <p className="admin-chat-warn">Record the CyberTipline number by {dateOf(hold.expiresAt)}, or the hold lapses.</p> : null}
      <form className="admin-hold-actions" onSubmit={(event) => { event.preventDefault(); if (number.trim()) patch({ cybertipline: number.trim() }, "Number saved."); }}>
        <label>
          <span className="admin-muted">CyberTipline number</span>
          <input type="text" inputMode="numeric" pattern="[0-9]{1,20}" maxLength={20} value={number} onChange={(event) => setNumber(event.target.value.replace(/[^0-9]/g, ""))}
            placeholder={hold.cybertipline || "digits"} disabled={busy} />
        </label>
        <button type="submit" disabled={busy || !number.trim()}>Save number</button>
        {hold.renewable ? <button type="button" disabled={busy} onClick={() => patch({ renew: true }, "Renewed for 90 days.")}>Renew</button> : null}
        <button type="button" disabled={busy} onClick={download}>Download copy</button>
        {notice ? <span className="admin-muted" role="status">{notice}</span> : null}
      </form>
    </li>
  );
}

// The legal holds list (chat spec 2.8), under the Chat checks card.
export function LegalHolds({ adminKey, onUnauthorized }) {
  const [holds, setHolds] = useState(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/legal-holds", { cache: "no-store", headers: { "x-admin-key": adminKey } });
      if (res.status === 401) { onUnauthorized?.(); return; }
      if (!res.ok) throw new Error(`status ${res.status}`);
      const data = await res.json();
      if (mounted.current) { setHolds(Array.isArray(data.holds) ? data.holds : []); setFailed(false); }
    } catch {
      if (mounted.current) setFailed(true);
    }
  }, [adminKey, onUnauthorized]);

  useEffect(() => {
    mounted.current = true;
    load();
    const timer = setInterval(load, 60_000);
    window.addEventListener(HOLDS_CHANGED, load);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      window.removeEventListener(HOLDS_CHANGED, load);
    };
  }, [load]);

  return (
    <section className="admin-section admin-holds" aria-labelledby="admin-holds-title">
      <h2 id="admin-holds-title">Legal holds {holds?.length ? <span className="admin-badge">{holds.length}</span> : null}</h2>
      <p className="admin-muted">A preserved report is kept outside account deletion: a year once its CyberTipline number is recorded, otherwise 90 days (renewable). Only this console can read it.</p>
      {failed ? <p className="admin-muted" role="status">Could not load the legal holds.</p> : null}
      {!holds ? (failed ? null : <p className="admin-empty" role="status">Loading the legal holds...</p>)
        : !holds.length ? <p className="admin-empty">No legal holds.</p>
        : <ul className="admin-hold-list">{holds.map((hold) => <HoldRow key={hold.id} hold={hold} adminKey={adminKey} onUnauthorized={onUnauthorized} onChanged={load} />)}</ul>}
    </section>
  );
}
