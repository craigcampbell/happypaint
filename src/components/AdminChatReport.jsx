// Room chat reports (chat spec 2.8, kind "chat") in the moderator console's Reports list.
//
// A report with kind "chat" carries { room, chat: { mode, verdict, category, model, sender: { key, name } } } and
// the conversation around the line in chatContext (server.js roomChatFileArgs). Its row offers Watch (invisible),
// a site-wide Block for the sender (the account, or the guest's device key; never an address) and a way to lift
// the sender's automatic chat pause. It never offers Clear room: the canvas was not what was reported. Preserve
// (legal holds) arrives with its own step. A sender whose account was deleted has key null and the name
// "[deleted account]", and gets no buttons.
import { useState } from "react";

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

// Watch, Block {sender}, Lift chat pause. The caller adds Resolve.
export function ChatReportActions({ report, adminKey, onUnauthorized, onWatch, onDone }) {
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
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

  return (
    <>
      {report?.room ? <button type="button" onClick={() => onWatch?.(report.room)}>🕵️ Watch (invisible)</button> : null}
      {sender.key ? (
        <>
          <button type="button" className="admin-danger" disabled={Boolean(busy)} onClick={block}>Block {sender.name}</button>
          <button type="button" disabled={Boolean(busy)} onClick={lift}>Lift chat pause</button>
        </>
      ) : null}
      {notice ? <span className="admin-muted" role="status" style={{ fontSize: 12 }}>{notice}</span> : null}
    </>
  );
}
