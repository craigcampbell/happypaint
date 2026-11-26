import { useCallback, useEffect, useRef, useState } from "react";
import { LegalHolds } from "./AdminChatReport";
import "./chat-check.css";

// The "Chat checks" card of /admin (chat spec 2.8): whether every typed chat message is being checked by the AI
// check or by the strict filters, this month's spend against the budget, the alerts, the counts, the latency, the
// breaker, the busiest rooms and the gate (GET /api/admin/chat-check), plus one test check. There is deliberately no
// pause switch: the only switch is the operator's CHAT_CHECK_ENABLED server setting.
const ENDPOINT = "/api/admin/chat-check";
const POLL_MS = 15_000;

const count = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.round(Number(n))).toLocaleString("en-US") : "0");
function dollars(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "$0.00";
  return `$${n.toFixed(n < 0.01 ? 4 : 2)}`;
}
const seconds = (ms) => (Number.isFinite(Number(ms)) && ms !== null ? `${(Number(ms) / 1000).toFixed(2)} s` : "-");
const dayName = (date) => {
  const at = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(at) ? new Date(at).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }) : date;
};
// The 1st of the month after "YYYY-MM".
function firstOfNextMonth(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ""));
  if (!m) return "the 1st";
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 1)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

function stateBadge(state) {
  if (!state) return "";
  if (state.mode === "checked") return "Checking every message";
  if (state.mode === "legacy") return "Old word filter (gate off)";
  return `Strict filters: ${state.text || state.reason || "on"}`;
}

function gateLine(gate) {
  if (!gate) return "Chat gate: off (the old word filter runs)";
  if (gate.mode === "worker") return `Chat gate: worker running · queue ${count(gate.queue)} · ${count(gate.restarts)} restarts`;
  if (gate.mode === "inline") return gate.inlineReason === "worker_failed" ? "Chat gate: inline (worker failed to start)" : "Chat gate: inline";
  return `Chat gate: ${gate.mode}`;
}

// The month's budget alert (D25): the highest threshold crossed this month.
function budgetAlert(status) {
  const alerts = status.alerts || {};
  if (alerts[100]) return { level: 100, text: `AI checks are paused until ${firstOfNextMonth(status.month?.month)}: chat uses the strict filters.` };
  if (alerts[80]) return { level: 80, text: "Chat checks have used 80% of this month's budget." };
  if (alerts[50]) return { level: 50, text: "Chat checks have used 50% of this month's budget." };
  return null;
}

const COUNTS = [
  ["checks", "Checked"], ["ok", "OK"], ["reported", "Reported"], ["refused", "Refused"], ["givenBack", "Handed back"],
  ["unclear", "Unclear"], ["declined", "Declined"], ["truncated", "Truncated"], ["hedged", "Hedged"],
  ["unchecked", "Delivered under the strict filters"],
];

// The card, then the legal holds list under it (chat spec 2.8).
export default function AdminChatCheck({ adminKey, onUnauthorized }) {
  return (
    <>
      <ChatCheckCard adminKey={adminKey} onUnauthorized={onUnauthorized} />
      <LegalHolds adminKey={adminKey} onUnauthorized={onUnauthorized} />
    </>
  );
}

function ChatCheckCard({ adminKey, onUnauthorized }) {
  const [status, setStatus] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [trying, setTrying] = useState(false);
  const [tried, setTried] = useState(null);
  const mounted = useRef(true);
  const newest = useRef(0);

  const load = useCallback(async () => {
    newest.current += 1;
    const mine = newest.current;
    try {
      const response = await fetch(ENDPOINT, { cache: "no-store", redirect: "error", headers: { "x-admin-key": adminKey } });
      if (response.status === 401) {
        onUnauthorized();
        return;
      }
      if (!response.ok) throw new Error(`status ${response.status}`);
      const data = await response.json();
      if (!data || typeof data.state !== "object" || !data.state || typeof data.month !== "object" || !data.month) throw new Error("unexpected answer");
      if (mounted.current && mine === newest.current) {
        setStatus(data);
        setLoadFailed(false);
      }
    } catch {
      if (mounted.current && mine === newest.current) setLoadFailed(true);
    }
  }, [adminKey, onUnauthorized]);

  useEffect(() => {
    mounted.current = true;
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [load]);

  // One real, charged check of a fixed harmless sentence (6 an hour).
  const tryOne = async () => {
    if (trying) return;
    setTrying(true);
    setTried(null);
    try {
      const response = await fetch(`${ENDPOINT}/try`, { method: "POST", cache: "no-store", redirect: "error", headers: { "x-admin-key": adminKey } });
      if (response.status === 401) {
        onUnauthorized();
        return;
      }
      const data = await response.json().catch(() => ({}));
      setTried(response.ok ? { ok: true, ...data } : { ok: false, error: data.error || `status ${response.status}`, ...data });
      load();
    } catch {
      setTried({ ok: false, error: "network error" });
    } finally {
      if (mounted.current) setTrying(false);
    }
  };

  if (!status) {
    return (
      <section className="admin-section" aria-labelledby="admin-chat-check-title">
        <h2 id="admin-chat-check-title">Chat checks</h2>
        <p className="admin-empty" role="status">{loadFailed ? "Could not load the chat check numbers." : "Checking the chat checks..."}</p>
      </section>
    );
  }

  const { state, config = {}, month = {}, today = {}, day = {}, projected = {}, latency = {}, breaker = {}, limits = {} } = status;
  const cap = Number(month.cap) || 0;
  const spentShare = cap > 0 ? Math.min(1, (Number(month.spent) || 0) / cap) : 0;
  const alert = budgetAlert(status);
  // "Runs out around" warns ahead of time; once the 100% alert fired the banner says it all.
  // (The projection shown is capped at the budget; the server sets runsOutOn only when the rate would pass it.)
  const overCap = cap > 0 && Boolean(projected.runsOutOn) && !status.alerts?.[100];
  const providers = Object.entries(latency.byProvider || {});
  const recent = Object.entries(status.recentProviders || {});
  const rooms = Array.isArray(status.rooms) ? status.rooms : [];
  return (
    <section className="admin-section admin-chat-check" aria-labelledby="admin-chat-check-title">
      <h2 id="admin-chat-check-title">
        Chat checks <span className={`admin-badge admin-chat-state is-${state.mode}`}>{stateBadge(state)}</span>
      </h2>
      {loadFailed ? <p className="admin-muted" role="status">Could not refresh the chat check numbers.</p> : null}
      {alert ? <p className={`admin-chat-banner is-${alert.level}`} role="status">{alert.text}</p> : null}
      {status.fallbackAlert ? (
        <p className="admin-chat-banner is-fallback" role="alert">
          AI checks are not running: {status.fallbackAlert.text}. Chat uses the strict filters.
        </p>
      ) : null}
      {status.unclearWarning ? <p className="admin-chat-banner is-50">More than 2% of the recent checks came back unclear.</p> : null}

      <div className="admin-chat-spend">
        <p>
          <strong>{dollars(month.spent)} of {dollars(cap)} this month</strong>
          <span className="admin-muted"> · about {count(month.checksLeft)} checks left this month · at this rate: {dollars(projected.usd)} by month end</span>
          {overCap ? <span className="admin-chat-warn"> · budget runs out around {dayName(projected.runsOutOn)}</span> : null}
        </p>
        <div className="admin-chat-bar" role="img" aria-label={`${Math.round(spentShare * 100)}% of this month's budget used`}>
          <span className="admin-chat-bar-fill" style={{ width: `${spentShare * 100}%` }} />
          <span className="admin-chat-bar-mark" style={{ left: "50%" }} />
          <span className="admin-chat-bar-mark" style={{ left: "80%" }} />
        </div>
        <p className="admin-muted">
          Today ({day.date || "-"}): {dollars(day.spent)} of today&apos;s {dollars(day.share)} share{day.tripped ? " (used up)" : ""}.
          {status.previous ? ` Last month (${status.previous.month}): ${dollars(status.previous.spent)}.` : ""}
        </p>
      </div>

      <div className="admin-chat-table-wrap">
        <table className="admin-chat-table">
          <thead><tr><th scope="col">Messages</th><th scope="col">Today</th><th scope="col">This month</th></tr></thead>
          <tbody>
            {COUNTS.map(([key, label]) => (
              <tr key={key}><th scope="row">{label}</th><td>{count(today[key])}</td><td>{count(month[key])}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="admin-muted">
        Latency of the last {count(latency.n)} checks: p50 {seconds(latency.p50)}, p95 {seconds(latency.p95)}, p99 {seconds(latency.p99)}.
        {providers.length ? ` ${providers.map(([name, l]) => `${name}: p50 ${seconds(l.p50)}, p95 ${seconds(l.p95)} (${count(l.n)})`).join("; ")}.` : ""}
      </p>
      <p className="admin-muted">
        Model {config.models?.primary || "-"}, fallback {config.models?.fallback || "none"}, providers {(config.providerOrder || []).join(", ") || "-"}.
        {" "}Served the last checks: {recent.length ? recent.map(([name, n]) => `${name} (${count(n)})`).join(", ") : "none yet"}.
        {status.reasoningTokens?.mean !== null && status.reasoningTokens?.mean !== undefined ? ` Mean reasoning tokens: ${count(status.reasoningTokens.mean)}.` : ""}
      </p>
      <p className="admin-muted">
        Breaker: {breaker.open ? `open (${breaker.reason}) until ${new Date(breaker.until).toLocaleTimeString()}` : "closed"}
        {breaker.costGuard ? " · cost guard latched until a restart" : ""}.
        {" "}Limits today: {count((limits.dailyAccount || 0) + (limits.dailyGuest || 0))} daily_limit, {count(limits.networkLimited)} network_limit, {count(limits.busy)} busy.
      </p>
      <p className="admin-muted">{gateLine(status.gate)}{config.key ? "" : " · no dedicated OpenRouter key"}</p>

      {rooms.length ? (
        <div className="admin-chat-table-wrap">
          <table className="admin-chat-table">
            <caption>Busiest rooms in the last hour</caption>
            <thead><tr><th scope="col">Room</th><th scope="col">Kind</th><th scope="col">People now</th><th scope="col">Checks</th></tr></thead>
            <tbody>
              {rooms.map((room) => (
                <tr key={room.code}><th scope="row">{room.code}</th><td>{room.kind}</td><td>{count(room.people)}</td><td>{count(room.lastHour)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="admin-chat-try">
        <button type="button" onClick={tryOne} disabled={trying || !config.key}>
          {trying ? "Checking..." : "Try one check"}
        </button>
        {tried ? (
          <span className="admin-muted" role="status">
            {tried.ok
              ? `${tried.verdict} (${tried.category}) in ${seconds(tried.ms)}, ${dollars(tried.costUsd)}, served by ${tried.provider || "unknown"}`
              : `Failed: ${tried.error}${tried.status ? ` (status ${tried.status})` : ""}${tried.timeout ? " (timed out)" : ""}`}
          </span>
        ) : null}
      </div>
    </section>
  );
}
