import { useCallback, useEffect, useRef, useState } from "react";

import AdminLogin from "./AdminLogin";
import AdminColoringModeration from "./AdminColoringModeration";
import AdminColoringCredits from "./AdminColoringCredits";
import AdminContactInbox from "./AdminContactInbox";
import AdminEmail from "./AdminEmail";
import AdminPaintBots from "./AdminPaintBots";
import AdminSeason from "./AdminSeason";
import AdminAdvent from "./AdminAdvent";
import AdminPaintBuddy from "./AdminPaintBuddy";
import { DmReportActions, DmReportHeader, DmSnapshotNote } from "./AdminDmReport";
import AdminChatCheck from "./AdminChatCheck";
import AdminGifts from "./AdminGifts";
import { ChatLineMark, ChatReportActions, ChatReportHeader, ChatSnapshotNote } from "./AdminChatReport";
import { SketchbookCheckCard, SketchbookEvidenceNote, SketchbookReportPanel } from "./AdminSketchbook";
import { adminLogout, clearAdminToken, getAdminToken, onAdminAuthChange } from "../utils/adminAuth";

function currentTab() {
  const tab = window.location.hash.slice(1);
  return ["users", "content", "chat", "ai-coloring", "advent", "contact", "email"].includes(tab) ? tab : "overview";
}

function formatUptime(s) {
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

function timeAgo(ts) {
  if (!ts) return "-";
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

function formatCount(value) {
  return Math.round(Number(value) || 0).toLocaleString();
}

// Green / amber / red cue for "is the server straining?" numbers.
function health(value, warn, bad) {
  if (value >= bad) return "is-bad";
  if (value >= warn) return "is-warn";
  return "is-ok";
}

function clock(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// ---- Trend graphs -----------------------------------------------------------
// The server keeps sparse hourly buckets per room and site-wide:
// [hour, joins, strokes, chats, peakUsers, pageViews]. TrendBars draws the last
// `hours` hours of one field as bars (quiet hours are zero-height).
const SERIES_FIELD = { joins: 1, strokes: 2, chats: 3, peak: 4, views: 5 };
function seriesWindow(rows, nowHour, hours, field) {
  const index = SERIES_FIELD[field];
  const out = new Array(hours).fill(0);
  for (const row of rows || []) {
    const i = row[0] - (nowHour - hours + 1);
    if (i >= 0 && i < hours) out[i] = Number(row[index]) || 0;
  }
  return out;
}
function seriesDayTotals(rows, field, days = 14) {
  const index = SERIES_FIELD[field];
  const totals = {};
  for (const row of rows || []) {
    const day = new Date(row[0] * 3600000).toISOString().slice(0, 10);
    totals[day] = (totals[day] || 0) + (Number(row[index]) || 0);
  }
  return Object.entries(totals).sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, days);
}
function TrendBars({ rows, nowHour, hours = 48, field = "joins", label, height = 30 }) {
  const values = seriesWindow(rows, nowHour, hours, field);
  const max = Math.max(1, ...values);
  const total = values.reduce((a, b) => a + b, 0);
  const span = hours >= 48 ? `${Math.round(hours / 24)}d` : `${hours}h`;
  return (
    <div className="admin-trend" title={`${label || field}: ${total.toLocaleString()} in the last ${span}, busiest hour ${max.toLocaleString()}`}>
      <svg viewBox={`0 0 ${hours * 3} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        {values.map((v, i) => (
          <rect key={i} x={i * 3} y={height - (v / max) * height} width={2.2} height={(v / max) * height} />
        ))}
      </svg>
      <span className="admin-trend-label">
        {label || field} · {total.toLocaleString()} / {span}
      </span>
    </div>
  );
}

// ---- Presence windows -------------------------------------------------------
// /api/admin/presence returns live state plus four windows (server/presence.js):
// distinct devices / painters / watchers and minute-bucketed event totals, each
// with a re-binned series [views, arrivals, joins, strokes, chats, peakOnline].
const WINDOWS = [
  { id: "live", label: "Right now" },
  { id: "m30", label: "Last 30 min" },
  { id: "h4", label: "Last 4 hours" },
  { id: "today", label: "Today so far" },
];
const P_FIELD = { views: 0, arrivals: 1, joins: 2, strokes: 3, chats: 4, peak: 5 };
function PresenceBars({ win, field, label, height = 30, tone }) {
  const rows = win?.series?.rows || [];
  const values = rows.map((r) => Number(r[P_FIELD[field]]) || 0);
  const max = Math.max(1, ...values);
  const isPeak = field === "peak";
  const total = isPeak ? Math.max(0, ...values) : values.reduce((a, b) => a + b, 0);
  const stepMin = Math.max(1, Math.round((win?.series?.stepMs || 60000) / 60000));
  return (
    <div
      className={`admin-trend${tone ? ` is-${tone}` : ""}`}
      title={`${label}: ${isPeak ? `high-water mark ${total}` : `${total.toLocaleString()} in this window`} · one bar = ${stepMin} min`}
    >
      <svg viewBox={`0 0 ${Math.max(1, values.length) * 3} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        {values.map((v, i) => (
          <rect key={i} x={i * 3} y={height - (v / max) * height} width={2.2} height={(v / max) * height} />
        ))}
      </svg>
      <span className="admin-trend-label">
        {label} · {isPeak ? `peak ${total}` : total.toLocaleString()} · {stepMin}m bars
      </span>
    </div>
  );
}
// Midnight in the admin's own timezone, so "today so far" means their day,
// not the server's UTC day (the daily table below is UTC, and says so).
function localMidnight() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// The room's latest baked thumbnail (see sweepRoomThumbs in server.js). It is
// fetched with the admin header (an <img src> can't carry one) and re-fetched
// only when the server reports a newer bake.
function RoomThumb({ id, thumbAt, adminKey }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    if (!thumbAt) {
      setSrc(null);
      return undefined;
    }
    let cancelled = false;
    let url = null;
    fetch(`/api/admin/rooms/${encodeURIComponent(id)}/thumb?_=${thumbAt}`, { headers: { "x-admin-key": adminKey }, cache: "no-store" })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, thumbAt, adminKey]);
  if (!src) {
    return <div className="admin-room-thumb is-empty">{thumbAt ? "loading…" : "no snapshot yet"}</div>;
  }
  return <img className="admin-room-thumb" src={src} alt={`Room ${id} right now`} title={`baked ${timeAgo(thumbAt)}`} />;
}

// The frozen classifier snapshot bound to a report (server.js: case 'flag' +
// GET /api/admin/evidence/:reportId). Fetched with the admin header, an
// <img src> can't carry one, exactly like RoomThumb. Unlike the room thumb
// this NEVER goes stale: these are the pixels at flag time, not the live room.
function EvidenceThumb({ reportId, adminKey }) {
  const [src, setSrc] = useState(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let url = null;
    setSrc(null);
    setMissing(false);
    fetch(`/api/admin/evidence/${encodeURIComponent(reportId)}`, { headers: { "x-admin-key": adminKey }, cache: "no-store" })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (cancelled) return;
        if (!blob) {
          setMissing(true);
          return;
        }
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setMissing(true);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [reportId, adminKey]);
  if (missing) {
    return <div className="admin-room-thumb is-empty">evidence unavailable</div>;
  }
  if (!src) {
    return <div className="admin-room-thumb is-empty">loading…</div>;
  }
  return (
    <img
      className="admin-room-thumb"
      src={src}
      alt="Watcher-captured canvas snapshot from flag time"
      style={{ imageRendering: "pixelated" }}
    />
  );
}

// The exact trust framing required for watcher evidence: it is client-supplied
// corroboration, never proof, and must never be read as an identity accusation.
function EvidenceNote({ ev }) {
  return (
    <p className="admin-muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
      <strong>Watcher-captured snapshot, client-supplied corroboration, NOT proof.</strong>{" "}
      A modified client can forge pixels; verify against the op-history replay. It shows the room
      canvas between ops {ev.sinceOpId}–{ev.toOpId}, attributed to no one, authorship stays
      “suspected, review required”. Score {typeof ev.score === "number" ? ev.score.toFixed(2) : "?"} ·{" "}
      {ev.model || "unknown model"} · {ev.w}×{ev.h} {ev.mime === "image/png" ? "PNG" : "JPEG"} ·
      captured {ev.capturedAt ? timeAgo(ev.capturedAt) : "?"} · watcher {ev.watcher || "(scrubbed)"}
    </p>
  );
}

export default function LiveAdmin({ onNavigate }) {
  const [adminKey, setAdminKey] = useState(() => getAdminToken());
  const activeKey = useRef(adminKey);
  const [authed, setAuthed] = useState(false);
  const [rooms, setRooms] = useState([]);
  const [reports, setReports] = useState([]);
  const [sheets, setSheets] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [billing, setBilling] = useState(null);
  const [presence, setPresence] = useState(null);
  const [windowId, setWindowId] = useState("live");
  const [page, setPage] = useState(currentTab);
  const [uploading, setUploading] = useState(false);
  // Cross-room chat feed (policing): newest lines of every room's audit log.
  const [chatFeed, setChatFeed] = useState({ chat: [], rooms: [], blocked24h: 0, total: 0 });
  const [chatRoom, setChatRoom] = useState("");
  const [chatQuery, setChatQuery] = useState("");
  const [chatBlockedOnly, setChatBlockedOnly] = useState(false);

  useEffect(() => {
    const selectTab = () => setPage(currentTab());
    window.addEventListener("hashchange", selectTab);
    return () => window.removeEventListener("hashchange", selectTab);
  }, []);
  const openTab = (name) => { window.location.hash = name; };

  const endSession = useCallback(() => {
    activeKey.current = "";
    clearAdminToken();
    setAdminKey("");
    setAuthed(false);
  }, []);
  useEffect(() => onAdminAuthChange((kind) => {
    if (kind === "logout") endSession();
  }), [endSession]);

  // A unique query string per request defeats any stale service-worker / proxy
  // cache (a cached 401 would otherwise lock you out no matter the key).
  const bust = (path) => `${path}${path.includes("?") ? "&" : "?"}_=${Date.now()}`;

  const checkKey = useCallback(async (key) => {
    try {
      const res = await fetch(bust("/api/admin/check"), { headers: { "x-admin-key": key }, cache: "no-store" });
      return res.ok;
    } catch {
      return false;
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!adminKey) return;
    try {
      const chatUrl = `/api/admin/chat?limit=300&room=${encodeURIComponent(chatRoom)}&q=${encodeURIComponent(chatQuery)}&blocked=${chatBlockedOnly ? 1 : 0}`;
      const [r1, r2, r3, r4, r5, r6, r7] = await Promise.all([
        fetch(bust("/api/admin/rooms"), { headers: { "x-admin-key": adminKey }, cache: "no-store" }),
        fetch(bust("/api/admin/reports"), { headers: { "x-admin-key": adminKey }, cache: "no-store" }),
        fetch(bust("/api/admin/analytics"), { headers: { "x-admin-key": adminKey }, cache: "no-store" }),
        fetch(bust("/api/admin/metrics"), { headers: { "x-admin-key": adminKey }, cache: "no-store" }),
        fetch(bust("/api/admin/billing"), { headers: { "x-admin-key": adminKey }, cache: "no-store" }),
        fetch(bust(chatUrl), { headers: { "x-admin-key": adminKey }, cache: "no-store" }),
        fetch(bust(`/api/admin/presence?todayStart=${localMidnight()}`), { headers: { "x-admin-key": adminKey }, cache: "no-store" }),
      ]);
      if (activeKey.current !== adminKey) return;
      if ([r1, r2, r3, r4, r5, r6, r7].some((response) => response.status === 401)) {
        endSession();
        return;
      }
      const d1 = await r1.json();
      const d2 = await r2.json();
      const d3 = r3.ok ? await r3.json() : null;
      const d4 = r4.ok ? await r4.json() : null;
      const d5 = r5.ok ? await r5.json() : null;
      const d6 = r6.ok ? await r6.json() : null;
      const d7 = r7.ok ? await r7.json() : null;
      setRooms(Array.isArray(d1.rooms) ? d1.rooms : []);
      setReports(Array.isArray(d2.reports) ? d2.reports : []);
      if (d3) setAnalytics(d3);
      if (d4) setMetrics(d4);
      if (d5) setBilling(d5);
      if (d6) setChatFeed({ chat: Array.isArray(d6.chat) ? d6.chat : [], rooms: Array.isArray(d6.rooms) ? d6.rooms : [], blocked24h: Number(d6.blocked24h) || 0, total: Number(d6.total) || 0 });
      if (d7 && d7.now && d7.windows) setPresence(d7);
      // The admin header keeps this console's own polling out of the visitor
      // counts (server-side presence skips requests that carry the key).
      const s = await fetch(bust("/api/sheets"), { headers: { "x-admin-key": adminKey }, cache: "no-store" }).then((r) => r.json()).catch(() => null);
      if (s) setSheets(Array.isArray(s.sheets) ? s.sheets : []);
    } catch {
      // leave as-is on a transient error
    }
  }, [adminKey, chatRoom, chatQuery, chatBlockedOnly, endSession]);

  const uploadSheet = (file) => {
    if (!file) return;
    setUploading(true);
    const reader = new FileReader();
    reader.onload = () => {
      const image = String(reader.result || "");
      const img = new Image();
      img.onload = async () => {
        const tw = 240;
        const th = Math.max(1, Math.round((240 * img.height) / img.width));
        const tc = document.createElement("canvas");
        tc.width = tw;
        tc.height = th;
        const ctx = tc.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, tw, th);
        ctx.drawImage(img, 0, 0, tw, th);
        const thumb = tc.toDataURL("image/png");
        await fetch("/api/admin/sheets", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
          body: JSON.stringify({ name: file.name.replace(/\.[^.]+$/, ""), image, thumb }),
        }).catch(() => {});
        setUploading(false);
        refresh();
      };
      img.onerror = () => setUploading(false);
      img.src = image;
    };
    reader.onerror = () => setUploading(false);
    reader.readAsDataURL(file);
  };

  const deleteSheet = async (id) => {
    await fetch(`/api/admin/sheets/${id}`, { method: "DELETE", headers: { "x-admin-key": adminKey } });
    refresh();
  };

  useEffect(() => {
    let current = true;
    if (adminKey) {
      checkKey(adminKey).then((ok) => { if (current && activeKey.current === adminKey) setAuthed(ok); });
    }
    return () => { current = false; };
  }, [adminKey, checkKey]);

  useEffect(() => {
    if (!authed) return undefined;
    refresh();
    const timer = window.setInterval(refresh, 4000);
    return () => window.clearInterval(timer);
  }, [authed, refresh]);

  // Sign-in lives in <AdminLogin> (key + authenticator code -> session token).
  const onAuthed = (token) => {
    activeKey.current = token;
    setAdminKey(token);
    setAuthed(true);
  };

  const signOut = () => {
    adminLogout(adminKey);
    endSession();
  };

  const clearRoom = async (id) => {
    if (!window.confirm(`Reset room "${id}"? The drawing AND the chat are wiped for everyone in it, as if brand new. (The chat log here in /admin is kept.)`)) return;
    await fetch(`/api/admin/rooms/${id}/clear`, { method: "POST", headers: { "x-admin-key": adminKey } });
    refresh();
  };

  const deleteRoom = async (id) => {
    if (!window.confirm(`Permanently delete room "${id}"? Everyone in it is disconnected and the drawing is erased.`)) return;
    await fetch(`/api/admin/rooms/${id}/delete`, { method: "POST", headers: { "x-admin-key": adminKey } });
    refresh();
  };

  // ms -> a short "2d", "5h", "12m", "<1m" for the auto-close countdown.
  const formatLeft = (ms) => {
    if (ms == null) return null;
    const m = Math.round(ms / 60000);
    if (m < 1) return "<1m";
    if (m < 60) return `${m}m`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h}h`;
    return `${Math.round(h / 24)}d`;
  };

  const resolveReport = async (id) => {
    await fetch(`/api/admin/reports/${id}/resolve`, { method: "POST", headers: { "x-admin-key": adminKey } });
    refresh();
  };

  // Take down a reported chat doodle: deletes the image server-side and pushes
  // a removal to every screen currently showing it.
  const removeDoodle = async (id) => {
    await fetch(`/api/admin/doodle/${id}/remove`, { method: "POST", headers: { "x-admin-key": adminKey } });
    refresh();
  };

  // Watching is the incognito path: /watch/<code> opens the glass room, where
  // the admin sees the canvas, roster and chat but is never listed, counted or
  // announced, and cannot draw. (Opening /join/<code> would join for real,
  // visible and with a brush in hand, which is not what moderation wants.)
  const watchRoom = (id) => window.open(`/watch/${id}`, "_blank", "noopener");

  if (!authed) {
    return <AdminLogin onNavigate={onNavigate} onAuthed={onAuthed} />;
  }

  const openReports = reports.filter((r) => r.status === "open");
  const doneReports = reports.filter((r) => r.status !== "open");
  const totals = analytics?.totals || {};
  const recentUsers = analytics?.users || [];
  const recentSessions = analytics?.sessions || [];
  const roomStats = analytics?.rooms || [];
  const brushStats = analytics?.brushes || [];
  const countryStats = analytics?.countries || [];
  const timezoneStats = analytics?.timezones || [];
  const gallerySaves = analytics?.gallerySaves || [];
  const series = analytics?.series || { hour: Math.floor(Date.now() / 3600000), site: [], rooms: {} };
  const traffic = analytics?.traffic || [];
  // Daily room joins from the site series, keyed by day, for the traffic table.
  const joinsByDay = Object.fromEntries(seriesDayTotals(series.site, "joins", 30));
  const strokesByDay = Object.fromEntries(seriesDayTotals(series.site, "strokes", 30));
  const chatRoomOptions = Array.from(new Set([...(chatFeed.rooms || []), ...rooms.map((r) => r.id)])).sort();
  // Presence: live headcount + the window the admin picked (falls back to 30m
  // if the server ever omits one, so the tiles never render undefined).
  const live = presence?.now || {};
  const win = presence?.windows?.[windowId] || presence?.windows?.m30 || {};

  return (
    <main className="admin-portal">
      <header className="admin-top">
        <h1>🛡️ Drawesome Admin</h1>
        <div className="admin-top-actions">
          {/* The consoles that had to become their own pages: a room estate of
              300+ needs sorting/filtering room (Radar) and the cross-room
              person view (Users) that this single page can't hold. */}
          <button type="button" onClick={() => onNavigate("/admin/rooms")}>
            Room radar
          </button>
          <button type="button" onClick={() => onNavigate("/admin/users")}>
            People
          </button>
          <button type="button" onClick={() => onNavigate("/admin/curator")}>Curator · Page headers</button>
          <button type="button" onClick={() => onNavigate("/admin/events")}>Events calendar</button>
          <button type="button" onClick={() => onNavigate("/admin/gallery")}>
            Gallery saves
          </button>
          <button type="button" onClick={() => onNavigate("/studio")}>
            Open studio
          </button>
          <button type="button" onClick={refresh}>
            Refresh
          </button>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>

      <nav className="admin-tabs" aria-label="Admin pages">
        <button type="button" className={page === "overview" ? "is-active" : ""} onClick={() => openTab("overview")}>
          Overview
        </button>
        <button type="button" className={page === "users" ? "is-active" : ""} onClick={() => openTab("users")}>
          Users
        </button>
        <button type="button" className={page === "content" ? "is-active" : ""} onClick={() => openTab("content")}>
          Content
        </button>
        <button type="button" className={page === "ai-coloring" ? "is-active" : ""} aria-current={page === "ai-coloring" ? "page" : undefined} onClick={() => openTab("ai-coloring")}>
          AI coloring
        </button>
        <button type="button" className={page === "advent" ? "is-active" : ""} aria-current={page === "advent" ? "page" : undefined} onClick={() => openTab("advent")}>
          Advent
        </button>
        <button type="button" className={page === "chat" ? "is-active" : ""} onClick={() => openTab("chat")}>
          Chat log {chatFeed.blocked24h ? <span className="admin-badge">{chatFeed.blocked24h} blocked</span> : null}
        </button>
        <button type="button" className={page === "contact" ? "is-active" : ""} aria-current={page === "contact" ? "page" : undefined} onClick={() => openTab("contact")}>
          Contact inbox {metrics?.contactOpen > 0 && <span className="admin-badge">{metrics.contactOpen} open</span>}
        </button>
        <button type="button" className={page === "email" ? "is-active" : ""} aria-current={page === "email" ? "page" : undefined} onClick={() => openTab("email")}>
          Email
        </button>
      </nav>

      {page === "ai-coloring" && <AdminColoringCredits adminKey={adminKey} onUnauthorized={endSession} />}
      {page === "ai-coloring" && <AdminColoringModeration adminKey={adminKey} onUnauthorized={endSession} />}
      {page === "advent" && <AdminAdvent adminKey={adminKey} onUnauthorized={endSession} />}
      {page === "contact" && <AdminContactInbox key={adminKey} adminKey={adminKey} openCount={metrics?.contactOpen} onUnauthorized={endSession} />}
      {page === "email" && <AdminEmail key={adminKey} adminKey={adminKey} onUnauthorized={endSession} />}

      {page === "overview" ? (
        <>
      <section className="admin-section admin-presence">
        <h2>
          Who&apos;s on{" "}
          <span className="admin-muted" style={{ fontSize: "0.8rem" }}>
            {presence ? `live · updated ${clock(presence.now.at)}` : "loading…"}
          </span>
        </h2>
        <div className="admin-window-tabs" role="tablist" aria-label="Time window">
          {WINDOWS.map((w) => (
            <button
              key={w.id}
              type="button"
              role="tab"
              aria-selected={windowId === w.id}
              className={windowId === w.id ? "is-active" : ""}
              onClick={() => setWindowId(w.id)}
            >
              {w.label}
            </button>
          ))}
        </div>
        {!presence ? (
          <p className="admin-empty">Waiting for the first presence snapshot.</p>
        ) : windowId === "live" ? (
          <>
            <div className="metric-grid">
              <div className="metric is-primary">
                <span className="metric-num">{formatCount(live.painters)}</span>
                <span className="metric-label">Painting now</span>
                <span className="metric-sub">
                  {formatCount(live.active)} active · {formatCount(live.idle)} idle (no stroke or chat in 60s)
                </span>
              </div>
              <div className="metric is-primary">
                <span className="metric-num">{formatCount(live.spectators)}</span>
                <span className="metric-label">Watching now</span>
                <span className="metric-sub">read-only mural viewers</span>
              </div>
              <div className="metric is-primary">
                <span className="metric-num">{formatCount(live.visitors)}</span>
                <span className="metric-label">On the site</span>
                <span className="metric-sub">devices seen in the last 5 min</span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(live.sockets)}</span>
                <span className="metric-label">Open sockets</span>
                <span className="metric-sub">
                  {formatCount(live.notifiers)} mention watchers · {formatCount(live.modWatchers)} staff
                </span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(presence.peakUsers)}</span>
                <span className="metric-label">Record painters</span>
                <span className="metric-sub">{presence.peakAt ? `all-time, set ${timeAgo(presence.peakAt)}` : "no traffic yet"}</span>
              </div>
            </div>
            <div className="admin-trend-grid">
              <PresenceBars win={presence.windows.h4} field="peak" label="Online, last 4h" tone="online" />
              <PresenceBars win={presence.windows.h4} field="arrivals" label="Visits, last 4h" />
              <PresenceBars win={presence.windows.h4} field="strokes" label="Strokes, last 4h" />
            </div>
          </>
        ) : (
          <>
            <div className="metric-grid">
              <div className="metric is-primary">
                <span className="metric-num">{formatCount(win.visitors)}</span>
                <span className="metric-label">Visitors</span>
                <span className="metric-sub">distinct devices, any page</span>
              </div>
              <div className="metric is-primary">
                <span className="metric-num">{formatCount(win.arrivals)}</span>
                <span className="metric-label">Visits</span>
                <span className="metric-sub">arrivals, a return after 30 quiet min counts again</span>
              </div>
              <div className="metric is-primary">
                <span className="metric-num">{formatCount(win.painters)}</span>
                <span className="metric-label">Painted</span>
                <span className="metric-sub">devices that were in a room</span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(win.watchers)}</span>
                <span className="metric-label">Watched</span>
                <span className="metric-sub">devices that spectated a mural</span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(win.peak)}</span>
                <span className="metric-label">Peak online</span>
                <span className="metric-sub">most painters + watchers at once</span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(win.views)}</span>
                <span className="metric-label">Page loads</span>
                <span className="metric-sub">HTML pages served, bots excluded</span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(win.joins)}</span>
                <span className="metric-label">Room joins</span>
                <span className="metric-sub">one per room entered</span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(win.strokes)}</span>
                <span className="metric-label">Strokes</span>
                <span className="metric-sub">{formatCount(win.chats)} chats</span>
              </div>
            </div>
            <div className="admin-trend-grid">
              <PresenceBars win={win} field="peak" label="Online" tone="online" />
              <PresenceBars win={win} field="arrivals" label="Visits" />
              <PresenceBars win={win} field="views" label="Page loads" />
              <PresenceBars win={win} field="strokes" label="Strokes" />
            </div>
            {windowId === "today" ? (
              <p className="admin-muted admin-note">
                Today = since {clock(win.since)} ({presence.windows.today.label === "UTC day" ? "UTC midnight" : "your local midnight"}).
                The daily table further down uses UTC days, so its &quot;today&quot; row can differ.
              </p>
            ) : null}
          </>
        )}
        <p className="admin-muted admin-note">
          <strong>Painting</strong> is a member socket inside a room. <strong>Watching</strong> is a read-only mural viewer
          (homepage, /live). <strong>Visitors</strong> counts distinct devices (one per browser + network) that made any request
          at all, so people reading the Wall or the coloring library are included even though they never open a socket. A
          tab left open in the background keeps polling, so &quot;on the site&quot; can run a little high; painting and
          watching never do.
        </p>
      </section>

      {metrics ? (
        <section className="admin-section">
          <h2>Server health</h2>
          <div className="metric-grid is-compact">
            <div className="metric">
              <span className="metric-num">
                {metrics.memory.rssMB}
                <small> MB</small>
              </span>
              <span className="metric-label">RAM (RSS)</span>
              <span className="metric-sub">
                heap {metrics.memory.heapUsedMB}/{metrics.memory.heapTotalMB} MB
              </span>
            </div>
            {typeof metrics.cpuPct === "number" ? (
              <div className="metric">
                <span className={`metric-num ${health(metrics.cpuPct, 70, 90)}`}>
                  {metrics.cpuPct}
                  <small> %</small>
                </span>
                <span className="metric-label">CPU</span>
                <span className="metric-sub">single Node thread</span>
              </div>
            ) : null}
            {metrics.loopLag ? (
              <div className="metric">
                <span className={`metric-num ${health(metrics.loopLag.meanMs, 30, 80)}`}>
                  {metrics.loopLag.meanMs}
                  <small> ms</small>
                </span>
                <span className="metric-label">Event-loop lag</span>
                <span className="metric-sub">
                  p99 {metrics.loopLag.p99Ms} · max {metrics.loopLag.maxMs} ms
                </span>
              </div>
            ) : null}
            <div className="metric">
              <span className="metric-num">{formatUptime(metrics.uptimeSec)}</span>
              <span className="metric-label">Uptime</span>
              <span className="metric-sub">Node {metrics.node}</span>
            </div>
            <div className="metric">
              <span className="metric-num">{formatCount(metrics.rooms)}</span>
              <span className="metric-label">Rooms in memory</span>
              <span className="metric-sub">{formatCount(metrics.strokes)} strokes held</span>
            </div>
            <div className="metric">
              <span className={`metric-num ${metrics.reports.open ? "is-warn" : ""}`}>{formatCount(metrics.reports.open)}</span>
              <span className="metric-label">Open reports</span>
              <span className="metric-sub">{formatCount(metrics.reports.total)} total</span>
            </div>
            <div className="metric">
              <span className="metric-num">{formatCount(metrics.sheets)}</span>
              <span className="metric-label">Uploaded sheets</span>
              <span className="metric-sub">admin coloring sheets</span>
            </div>
            <SketchbookCheckCard adminKey={adminKey} />
          </div>
        </section>
      ) : null}

      <AdminPaintBots adminKey={adminKey} onUnauthorized={endSession} />
      <AdminSeason adminKey={adminKey} onUnauthorized={endSession} />

      <section className="admin-section">
        <h2>Reports {openReports.length ? <span className="admin-badge">{openReports.length} open</span> : null}</h2>
        {openReports.length === 0 ? (
          <p className="admin-empty">No open reports. 🎉</p>
        ) : (
          <div className="admin-list">
            {openReports.map((r) => (
              <div key={r.id} className="admin-report">
                <div className="admin-report-main">
                  <strong>{r.kind === "dm" ? "Friend messages" : r.kind === "chat" ? `Room ${r.room} · chat` : r.room === "@SKETCHBOOK" ? "My sketchbook" : `Room ${r.room}`}</strong>
                  {r.kind === "dm" ? <DmReportHeader report={r} />
                    : r.kind === "chat" ? <ChatReportHeader report={r} />
                    : <span className="admin-muted">· by {r.reporterName} · {timeAgo(r.ts)}</span>}
                  <p className="admin-reason">{r.reason || "(no reason given)"}</p>
                  {r.opIds?.length ? (
                    <span className="admin-muted" style={{ fontSize: 12 }}>
                      implicated ops: {r.opIds.join(", ")}
                    </span>
                  ) : null}
                  {r.evidence?.file ? (
                    <div className="admin-evidence" aria-label="Frozen watcher evidence from flag time">
                      <EvidenceThumb reportId={r.id} adminKey={adminKey} />
                      {r.evidence.trust === "server-copy" ? <SketchbookEvidenceNote ev={r.evidence} /> : <EvidenceNote ev={r.evidence} />}
                    </div>
                  ) : r.evidence?.refused ? (
                    <span className="admin-muted" style={{ fontSize: 12 }}>
                      evidence refused ({r.evidence.refused})
                    </span>
                  ) : r.evidence?.dropped || r.evidence?.expired ? (
                    <span className="admin-muted" style={{ fontSize: 12 }}>
                      evidence {r.evidence.expired ? "expired (TTL)" : `dropped (${r.evidence.dropped})`}, text record only
                    </span>
                  ) : null}
                  {r.chatContext?.length ? (
                    <div className="admin-report-chat" aria-label={r.kind === "dm" ? "Friend messages snapshot" : "Recent chat around this report"}
                      {...(r.kind === "dm" ? { tabIndex: 0, style: { maxHeight: 320, overflowY: "auto" } } : {})}>
                      {r.chatContext.slice(r.kind === "dm" ? -100 : r.kind === "chat" ? -20 : -8).map((c, i) => (
                        <p key={i}>
                          <strong>{c.name}:</strong> {c.message}
                          {r.kind === "chat" ? <ChatLineMark line={c} /> : null}
                          {r.kind === "dm" && Array.isArray(c.flags) && c.flags.length ? <em className="admin-muted"> (flagged: {c.flags.join(", ")})</em> : null}
                          {r.kind === "dm" && c.refused === true ? <em className="admin-muted"> (refused by the filter, never delivered)</em> : null}
                          {c.doodle ? (
                            <span className="admin-doodle">
                              {/* Snapshot rides IN the report so it's reviewable even
                                  after the live store evicts. */}
                              {c.doodleImage ? (
                                <img src={c.doodleImage} alt="reported doodle" style={{ display: "block", maxWidth: 170, borderRadius: 8, margin: "4px 0" }} />
                              ) : (
                                <em> (doodle {c.doodle}, image expired)</em>
                              )}
                              <button type="button" className="admin-danger" onClick={() => removeDoodle(c.doodle)}>
                                Remove doodle
                              </button>
                            </span>
                          ) : null}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  {r.kind === "dm" ? <DmSnapshotNote report={r} /> : r.kind === "chat" ? <ChatSnapshotNote report={r} /> : null}
                  {r.room === "@SKETCHBOOK" ? <SketchbookReportPanel report={r} adminKey={adminKey} /> : null}
                </div>
                <div className="admin-actions">
                  {r.kind === "dm" ? <DmReportActions report={r} adminKey={adminKey} onUnauthorized={endSession} onDone={refresh} />
                    : r.kind === "chat" ? <ChatReportActions report={r} adminKey={adminKey} onUnauthorized={endSession} onWatch={watchRoom} onDone={refresh} />
                    : r.room === "@SKETCHBOOK" ? null : <>
                    <button type="button" onClick={() => watchRoom(r.room)}>🕵️ Watch (invisible)</button>
                    <button type="button" className="admin-danger" onClick={() => clearRoom(r.room)}>Clear room</button>
                  </>}
                  <button type="button" className="primary-action" onClick={() => resolveReport(r.id)}>Resolve</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="admin-section">
        <h2>Active rooms <span className="admin-badge">{rooms.length}</span></h2>
        {rooms.length === 0 ? (
          <p className="admin-empty">No active rooms right now.</p>
        ) : (
          <div className="admin-list">
            {rooms.map((room) => (
              <div key={room.id} className="admin-room">
                <button type="button" className="admin-room-thumb-btn" onClick={() => watchRoom(room.id)} title="Open the glass room">
                  <RoomThumb id={room.id} thumbAt={room.thumbAt} adminKey={adminKey} />
                </button>
                <div className="admin-report-main admin-room-main">
                  <strong>Room {room.id}</strong>
                  <span className="admin-muted">
                    · {room.users} painting · {room.strokes} strokes · {room.chats || 0} chats · active {timeAgo(room.lastActivity)}
                    {room.expiresInMs != null ? ` · auto-closes in ${formatLeft(room.expiresInMs)}` : ""}
                  </span>
                  <div className="admin-trend-grid is-compact">
                    <TrendBars rows={series.rooms[room.id]} nowHour={series.hour} hours={48} field="joins" label="Joins" height={22} />
                    <TrendBars rows={series.rooms[room.id]} nowHour={series.hour} hours={48} field="strokes" label="Strokes" height={22} />
                    <TrendBars rows={series.rooms[room.id]} nowHour={series.hour} hours={48} field="chats" label="Chats" height={22} />
                  </div>
                </div>
                <div className="admin-actions">
                  <button type="button" onClick={() => watchRoom(room.id)}>🕵️ Watch</button>
                  <button type="button" onClick={() => { setChatRoom(room.id); openTab("chat"); }}>💬 Chat log</button>
                  <button type="button" className="admin-danger" onClick={() => clearRoom(room.id)}>Clear</button>
                  <button type="button" className="admin-danger" onClick={() => deleteRoom(room.id)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="admin-section">
        <h2>Daily history <span className="admin-muted" style={{ fontSize: "0.8rem" }}>server-side, UTC days, last 14 days</span></h2>
        {traffic.length === 0 ? (
          <p className="admin-empty">No page loads counted yet (this counter started with this deploy).</p>
        ) : (
          <div className="admin-traffic">
            <div className="admin-traffic-row admin-traffic-head">
              <span>Day</span>
              <span>Page loads</span>
              <span>Visitors</span>
              <span>Room joins</span>
              <span>Strokes</span>
              <span>Where they landed</span>
            </div>
            {traffic.slice(0, 14).map((day) => (
              <div key={day.day} className="admin-traffic-row">
                <span>{day.day}</span>
                <span>{formatCount(day.views)}</span>
                <span>{formatCount(day.uniques)}</span>
                <span>{formatCount(joinsByDay[day.day] || 0)}</span>
                <span>{formatCount(strokesByDay[day.day] || 0)}</span>
                <span className="admin-muted">
                  {Object.entries(day.routes || {})
                    .sort((a, b) => b[1] - a[1])
                    .map(([route, n]) => `${route} ${n}`)
                    .join(" · ") || "-"}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="admin-trend-grid">
          <TrendBars rows={series.site} nowHour={series.hour} hours={168} field="views" label="Page loads" />
          <TrendBars rows={series.site} nowHour={series.hour} hours={168} field="joins" label="Room joins" />
          <TrendBars rows={series.site} nowHour={series.hour} hours={168} field="peak" label="Peak online" />
        </div>
        <p className="admin-muted admin-note">
          Why this won&apos;t match Google Analytics: GA counts only visitors whose browser ran its script (content blockers,
          Safari and consent settings drop a large share), while these page loads are every HTML page this server sent to a
          non-bot browser. &quot;Visitors&quot; here is one per device per day, GA&apos;s &quot;users&quot; is per cookie. And the
          Users tab counts <em>room joins</em>, one per room entered, so one visitor hopping through three rooms is three
          sessions there, and someone who only reads the homepage or the Wall is none.
        </p>
      </section>

      {billing ? (
        <section className="admin-section">
          <h2>Jam Pass billing <span className="admin-badge">{billing.mode === "ready" ? "ready" : billing.mode === "disabled" ? "free mode" : billing.mode === "paused" ? "checkout paused" : "check setup"}</span></h2>
          <div className="metric-grid">
            <div className="metric">
              <span className={`metric-num ${billing.mode === "misconfigured" ? "is-bad" : "is-ok"}`}>{billing.mode === "ready" ? "On" : billing.mode === "paused" ? "Paused" : "Off"}</span>
              <span className="metric-label">Checkout</span>
              <span className="metric-sub">{billing.mode === "misconfigured" ? billing.validationError || "configuration failed" : billing.mode === "disabled" ? "anonymous features unaffected" : billing.mode === "paused" ? "existing billing still works" : "catalog verified"}</span>
            </div>
            <div className="metric">
              <span className="metric-num">{formatCount(billing.activeFamilies)}</span>
              <span className="metric-label">Active passes</span>
              <span className="metric-sub">{formatCount(billing.cancelAtPeriodEnd)} ending at period close</span>
            </div>
            <div className="metric">
              <span className={`metric-num ${billing.needsAttention ? "is-warn" : "is-ok"}`}>{formatCount(billing.needsAttention)}</span>
              <span className="metric-label">Need attention</span>
              <span className="metric-sub">past due or otherwise inactive</span>
            </div>
            <div className="metric">
              <span className={`metric-num ${billing.pendingCancellations ? "is-warn" : "is-ok"}`}>{formatCount(billing.pendingCancellations)}</span>
              <span className="metric-label">Deletion retries</span>
              <span className="metric-sub">{formatCount(billing.pendingCheckouts)} checkouts in progress</span>
            </div>
            <div className="metric">
              <span className="metric-num">{formatCount(billing.processedEvents)}</span>
              <span className="metric-label">Webhook events</span>
              <span className="metric-sub">last {timeAgo(billing.lastStripeEventAt)}</span>
            </div>
            {billing.credits ? (
              <div className="metric">
                <span className={`metric-num ${billing.credits.mode === "misconfigured" || billing.credits.erasedAccountPayments || billing.credits.unmatchedPayments ? "is-bad" : "is-ok"}`}>
                  {billing.credits.mode === "ready" ? "Ready" : billing.credits.mode === "paused" ? "Paused" : billing.credits.mode === "misconfigured" ? "Check setup" : "Off"}
                </span>
                <span className="metric-label">Credit packs</span>
                <span className="metric-sub">
                  {billing.credits.reason ? `${billing.credits.reason.replace(/_/g, " ")} · ` : ""}Payments for erased accounts: {formatCount(billing.credits.erasedAccountPayments)}
                  {billing.credits.unmatchedPayments ? ` · unmatched: ${formatCount(billing.credits.unmatchedPayments)}` : ""}
                  {billing.credits.erasedAccountPayments || billing.credits.unmatchedPayments ? " (refund those in Stripe)" : ""}
                </span>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {billing?.gifts ? <AdminGifts status={billing.gifts} adminKey={adminKey} onUnauthorized={endSession} /> : null}
      <AdminPaintBuddy adminKey={adminKey} onUnauthorized={endSession} />
      <AdminChatCheck adminKey={adminKey} onUnauthorized={endSession} />

        </>
      ) : null}

      {page === "chat" ? (
        <section className="admin-section">
          <h2>
            Chat log <span className="admin-muted" style={{ fontSize: "0.8rem" }}>every room, newest first · {formatCount(chatFeed.total)} lines on file</span>
          </h2>
          <div className="admin-chat-filters">
            <label>
              Room
              <select value={chatRoom} onChange={(e) => setChatRoom(e.target.value)}>
                <option value="">All rooms</option>
                {chatRoomOptions.map((id) => (
                  <option key={id} value={id}>{id}</option>
                ))}
              </select>
            </label>
            <label>
              Search
              <input type="search" value={chatQuery} placeholder="word, phrase or name" onChange={(e) => setChatQuery(e.target.value)} />
            </label>
            <label className="admin-check">
              <input type="checkbox" checked={chatBlockedOnly} onChange={(e) => setChatBlockedOnly(e.target.checked)} />
              Blocked by the safety filter only
            </label>
          </div>
          <p className="admin-muted admin-note">
            Every accepted message from every room lands here as it is sent, plus the messages the safety filter refused
            (red, they were never shown to anyone, and the sender was auto-moderated). Private rooms included. Use Watch
            on a room to see its canvas alongside the conversation.
          </p>
          {chatFeed.chat.length === 0 ? (
            <p className="admin-empty">Nothing matches, or no one has chatted yet.</p>
          ) : (
            <div className="admin-chat-log">
              {chatFeed.chat.map((line, i) => (
                <div key={`${line.ts}-${line.room}-${i}`} className={line.blocked ? "admin-chat-row is-blocked" : "admin-chat-row"}>
                  <span className="admin-chat-when">{clock(line.ts)}</span>
                  <button type="button" className="admin-chat-room" onClick={() => watchRoom(line.room)} title="Watch this room">
                    {line.room}
                  </button>
                  <span className="admin-chat-who">
                    <strong>{line.name}</strong>
                    <small>{line.account ? `account ${line.account}` : "guest"}</small>
                  </span>
                  <span className="admin-chat-text">
                    {line.refused ? (
                      <span className="admin-chat-chip is-refused">{line.refused.by === "check" ? `refused (check: ${line.refused.c})` : "refused (gate)"}</span>
                    ) : line.blocked ? <em className="admin-chat-flag">BLOCKED{line.terms?.length ? ` (${line.terms.join(", ")})` : ""} · </em> : null}
                    {line.unchecked ? <span className="admin-chat-chip">filters only</span> : null}
                    {line.message || (line.refused ? "(not kept: personal or contact details)" : line.doodle ? "" : "(empty)")}
                    {line.doodle ? (
                      <span className="admin-doodle">
                        <em> (doodle {line.doodle})</em>
                        <button type="button" className="admin-danger" onClick={() => removeDoodle(line.doodle)}>Remove doodle</button>
                      </span>
                    ) : null}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {page === "users" ? (
        <>
          <section className="admin-section">
            <h2>User analytics</h2>
            {!analytics ? (
              <p className="admin-empty">Waiting for traffic to build the analytics view.</p>
            ) : (
              <div className="metric-grid">
                <div className="metric">
                  <span className="metric-num">{formatCount(totals.activeSessions)}</span>
                  <span className="metric-label">Active sessions</span>
                  <span className="metric-sub">{formatCount(totals.sessions)} recorded</span>
                </div>
                <div className="metric">
                  <span className="metric-num">{formatCount(totals.signedInUsers)}</span>
                  <span className="metric-label">Signed-in users</span>
                  <span className="metric-sub">{formatCount(totals.signedInSessions)} sessions</span>
                </div>
                <div className="metric">
                  <span className="metric-num">{formatCount(totals.anonymousUsers)}</span>
                  <span className="metric-label">Anonymous guests</span>
                  <span className="metric-sub">{formatCount(totals.anonymousSessions)} sessions</span>
                </div>
                <div className="metric">
                  <span className="metric-num">{formatDuration(totals.avgSessionSec)}</span>
                  <span className="metric-label">Avg session</span>
                  <span className="metric-sub">completed recent sessions</span>
                </div>
                <div className="metric">
                  <span className="metric-num">{formatCount(totals.strokes)}</span>
                  <span className="metric-label">Brush uses</span>
                  <span className="metric-sub">{formatCount(totals.drawOps)} draw packets</span>
                </div>
                <div className="metric">
                  <span className="metric-num">{formatCount(totals.points)}</span>
                  <span className="metric-label">Paint points</span>
                  <span className="metric-sub">networked dab samples</span>
                </div>
              </div>
            )}
          </section>

          <section className="admin-section">
            <h2>Users <span className="admin-badge">{recentUsers.length}</span></h2>
            {recentUsers.length === 0 ? (
              <p className="admin-empty">No user sessions have been recorded yet.</p>
            ) : (
              <div className="admin-table">
                <div className="admin-table-row admin-table-head">
                  <span>User</span>
                  <span>Where</span>
                  <span>Time</span>
                  <span>Paint</span>
                </div>
                {recentUsers.map((user, i) => (
                  <div key={`${user.label}-${user.lastSeen}-${i}`} className="admin-table-row">
                    <span>
                      <strong>{user.label}</strong>
                      <small>{user.active ? "active now" : `last ${timeAgo(user.lastSeen)}`} · {user.signedIn ? "signed in" : "anonymous"}</small>
                    </span>
                    <span>
                      {user.country || user.timezone || "unknown"}
                      <small>{user.locale || user.deviceType || "unknown device"}</small>
                    </span>
                    <span>
                      {formatDuration(user.totalDurationSec)}
                      <small>{formatCount(user.sessions)} sessions · room {user.lastRoom || "?"}</small>
                    </span>
                    <span>
                      {user.topBrush || "none"}
                      <small>{formatCount(user.strokes)} uses · {formatCount(user.gallerySaves)} saves</small>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="admin-section">
            <h2>Recent sessions <span className="admin-badge">{recentSessions.length}</span></h2>
            {recentSessions.length === 0 ? (
              <p className="admin-empty">No session history yet.</p>
            ) : (
              <div className="admin-table">
                <div className="admin-table-row admin-table-head">
                  <span>Session</span>
                  <span>Room</span>
                  <span>Duration</span>
                  <span>Activity</span>
                </div>
                {recentSessions.map((session) => (
                  <div key={session.id} className="admin-table-row">
                    <span>
                      <strong>{session.displayName || session.account || "Anonymous"}</strong>
                      <small>{session.active ? "active now" : timeAgo(session.leftAt || session.joinedAt)} · {session.deviceType}</small>
                    </span>
                    <span>
                      {session.room}
                      <small>{session.country || session.timezone || "location unknown"}</small>
                    </span>
                    <span>
                      {formatDuration(session.durationSec)}
                      <small>joined {timeAgo(session.joinedAt)}</small>
                    </span>
                    <span>
                      {session.topBrush || "none"}
                      <small>{formatCount(session.strokes)} uses · {formatCount(session.chats)} chats</small>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="admin-section">
            <h2>Rooms and brushes</h2>
            <div className="admin-split">
              <div className="admin-panel-lite">
                <h3>Rooms</h3>
                {roomStats.length === 0 ? (
                  <p className="admin-empty">No room analytics yet.</p>
                ) : (
                  <div className="admin-mini-list">
                    {roomStats.slice(0, 12).map((room) => (
                      <div key={room.id} className="admin-room-stat">
                        <strong>{room.id}</strong>
                        <span>{formatCount(room.sessions)} sessions · {formatDuration(room.totalDurationSec)} · {formatCount(room.clears)} wipes</span>
                        <TrendBars rows={series.rooms[room.id]} nowHour={series.hour} hours={168} field="joins" label="Joins" height={22} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="admin-panel-lite">
                <h3>Brushes</h3>
                {brushStats.length === 0 ? (
                  <p className="admin-empty">No brush usage yet.</p>
                ) : (
                  <div className="admin-mini-list">
                    {brushStats.slice(0, 12).map((brush) => (
                      <div key={brush.id}>
                        <strong>{brush.id}</strong>
                        <span>{formatCount(brush.count)} uses</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="admin-panel-lite">
                <h3>Rough location</h3>
                <div className="admin-mini-list">
                  {[...countryStats.slice(0, 6), ...timezoneStats.slice(0, 6)].map((item) => (
                    <div key={item.id}>
                      <strong>{item.id}</strong>
                      <span>{formatCount(item.count)} sessions</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </>
      ) : null}

      {page === "content" ? (
        <>
          <section className="admin-section">
            <h2>Content metrics</h2>
            <div className="metric-grid">
              <div className="metric">
                <span className="metric-num">{formatCount(totals.gallerySaves)}</span>
                <span className="metric-label">Gallery saves</span>
                <span className="metric-sub">
                  {formatCount(totals.signedInGallerySaves)} signed-in · {formatCount(totals.anonymousGallerySaves)} anon
                </span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(totals.roomClears)}</span>
                <span className="metric-label">Room wipes</span>
                <span className="metric-sub">{formatCount(totals.adminRoomClears)} by admin</span>
              </div>
              <div className="metric">
                <span className="metric-num">{formatCount(totals.chats)}</span>
                <span className="metric-label">Chats</span>
                <span className="metric-sub">accepted messages</span>
              </div>
            </div>
          </section>

          <section className="admin-section">
            <h2>Recent gallery saves <span className="admin-badge">{gallerySaves.length}</span></h2>
            {gallerySaves.length === 0 ? (
              <p className="admin-empty">No gallery saves recorded yet.</p>
            ) : (
              <div className="admin-mini-list">
                {gallerySaves.slice(0, 30).map((save, i) => (
                  <div key={`${save.ts}-${i}`}>
                    <strong>{save.signedIn ? `Account ${save.account || ""}` : "Anonymous gallery"}</strong>
                    <span>{timeAgo(save.ts)} · {save.country || "country unknown"}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

      <section className="admin-section">
        <h2>
          Coloring sheets <span className="admin-badge">{sheets.length}</span>
        </h2>
        <label className="admin-upload">
          <input
            type="file"
            accept="image/*"
            onChange={(e) => {
              uploadSheet(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <span>{uploading ? "Uploading…" : "⬆️ Upload a coloring sheet (PNG line art works best)"}</span>
        </label>
        <p className="admin-muted" style={{ margin: "6px 0 12px" }}>
          Tip: use transparent-background black-line PNGs so kids can color underneath. Generate them with any
          coloring-page maker or AI image tool, then upload here.
        </p>
        {sheets.length === 0 ? (
          <p className="admin-empty">No sheets yet.</p>
        ) : (
          <div className="admin-sheet-grid">
            {sheets.map((sheet) => (
              <div key={sheet.id} className="admin-sheet">
                {sheet.thumb ? <img src={sheet.thumb} alt={sheet.name} /> : <span className="sheet-noimg">🎨</span>}
                <span className="admin-sheet-name">{sheet.name}</span>
                <button type="button" className="admin-danger" onClick={() => deleteSheet(sheet.id)}>
                  Delete
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {doneReports.length > 0 ? (
        <section className="admin-section">
          <h2>Resolved</h2>
          <div className="admin-list admin-resolved">
            {doneReports.slice(0, 20).map((r) => (
              <div key={r.id} className="admin-report is-done">
                <span><strong>Room {r.room}</strong> · {r.reason || "(no reason)"} · {timeAgo(r.ts)}</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
        </>
      ) : null}
    </main>
  );
}
