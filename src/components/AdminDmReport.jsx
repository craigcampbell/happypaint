// Friend-message reports (Connect) in the moderator console's Reports list.
//
// A report with kind "dm" carries { dm: { reporter, about, parties: [{ key, name }] } }
// and a snapshot of the conversation in chatContext (see server/messages.js). It
// has no room, so the row shows who it is between and offers a site-wide Block
// for each person instead of Watch and Clear room. A party whose account was
// deleted has key null and the name "[deleted account]", and gets no button.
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

const partyName = (report, index) => {
  const party = Array.isArray(report?.dm?.parties) ? report.dm.parties[index] : null;
  return party && typeof party.name === "string" && party.name ? party.name : "someone";
};

// "Between A and B · reported by NAME · 5m ago", or "· flagged automatically, about NAME ·".
export function DmReportHeader({ report }) {
  const dm = report?.dm || {};
  const byPerson = Number.isInteger(dm.reporter);
  const who = byPerson
    ? `reported by ${partyName(report, dm.reporter)}`
    : `flagged automatically, about ${partyName(report, Number.isInteger(dm.about) ? dm.about : 0)}`;
  return <span className="admin-muted"> · Between {partyName(report, 0)} and {partyName(report, 1)} · {who} · {ago(report?.ts)}</span>;
}

// Shown under the snapshot: what the moderator is (and is not) looking at.
export function DmSnapshotNote({ report }) {
  return <p className="admin-muted" style={{ fontSize: 12, margin: "6px 0 0" }}>
    {report?.snapshotExpired
      ? "The message snapshot was removed 90 days after the report."
      : "Snapshot from the time of the report. The live conversation is not shown."}
  </p>;
}

// One "Block NAME" per party that still has an account key, then the caller's own buttons.
export function DmReportActions({ report, adminKey, onUnauthorized, onDone }) {
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const parties = (Array.isArray(report?.dm?.parties) ? report.dm.parties : [])
    .map((party, index) => ({ index, key: typeof party?.key === "string" ? party.key : "", name: partyName(report, index) }))
    .filter((party) => party.key);
  // Two friends can share a nickname: say which side each button is then.
  const sameName = parties.length === 2 && parties[0].name === parties[1].name;
  const role = (index) => {
    const dm = report.dm || {};
    if (Number.isInteger(dm.reporter)) return index === dm.reporter ? " (reporter)" : " (reported)";
    return index === dm.about ? " (flagged)" : " (other)";
  };

  const block = async (party) => {
    if (busy) return;
    if (!window.confirm(`Block ${party.name} on the whole site?`)) return;
    setBusy(party.key);
    setNotice("");
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(party.key)}/block`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
        body: JSON.stringify({ reason: "friend messages report " + report.id }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setNotice(`Blocked ${party.name}.`);
        onDone?.();
      } else {
        setNotice("Block failed, try again.");
      }
    } catch {
      setNotice("Block failed, network error.");
    } finally {
      setBusy("");
    }
  };

  return <>
    {parties.map((party) => (
      <button key={party.key} type="button" className="admin-danger" disabled={Boolean(busy)} onClick={() => block(party)}>
        Block {party.name}{sameName ? role(party.index) : ""}
      </button>
    ))}
    {notice ? <span className="admin-muted" role="status" style={{ fontSize: 12 }}>{notice}</span> : null}
  </>;
}
