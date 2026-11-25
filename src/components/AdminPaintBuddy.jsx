import { useCallback, useEffect, useRef, useState } from "react";

// The "Paint buddy" card of /admin: what the Jam Pass paint buddy ("Buddy the
// bot") has cost and done this UTC month, and whether it is on
// (GET /api/admin/ai-buddy). Read-only. Dollars appear only here.
const ENDPOINT = "/api/admin/ai-buddy";
const POLL_MS = 15_000;

// The first missing requirement says why the buddy is off (in this order).
const MISSING = [
  ["flag", "Switched off (AI_BUDDY_ENABLED)."],
  ["accounts", "Needs accounts (PB_URL)."],
  ["billing", "Needs Jam Pass billing (STRIPE_PRODUCT_FAMILY)."],
  ["key", "Needs OPENROUTER_API_KEY."],
  ["bots", "Needs the bot engine (ROOM_BOTS)."],
];

const count = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.round(Number(n))).toLocaleString() : "0");

// Two decimals for whole cents; four for the fractions of a cent one drawing costs.
function dollars(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "$0.00";
  const places = digits ?? (n < 0.01 ? 4 : 2);
  return `$${n.toFixed(places)}`;
}

function badgeText(report) {
  if (!report.enabled) return "off";
  if (report.breaker?.open) return `resting: ${report.breaker.reason || "paused"}`;
  if (report.broken) return "resting: ledger unreadable";
  return "on";
}

export default function AdminPaintBuddy({ adminKey, onUnauthorized }) {
  const [report, setReport] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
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
      if (!data || typeof data.enabled !== "boolean" || typeof data.totals !== "object" || !data.totals) {
        throw new Error("unexpected answer");
      }
      if (mounted.current && mine === newest.current) {
        setReport(data);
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

  if (!report) {
    return (
      <section className="admin-section" aria-labelledby="admin-paint-buddy-title">
        <h2 id="admin-paint-buddy-title">Paint buddy</h2>
        <p className="admin-empty" role="status">
          {loadFailed ? "Could not load the paint buddy numbers." : "Checking the paint buddy..."}
        </p>
      </section>
    );
  }

  const totals = report.totals;
  const caps = report.caps || {};
  const requires = report.requires || {};
  const missing = report.enabled ? null : (MISSING.find(([key]) => requires[key] !== true) || MISSING[0])[1];
  const reasoning = report.reasoningEffort ? `reasoning ${report.reasoningEffort}` : "reasoning not set";
  const fallback = report.fallbackModel ? `fallback ${report.fallbackModel}` : "no fallback";
  return (
    <section className="admin-section" aria-labelledby="admin-paint-buddy-title">
      <h2 id="admin-paint-buddy-title">
        Paint buddy <span className="admin-badge">{badgeText(report)}</span>
      </h2>
      {missing ? <p className="admin-muted">{missing}</p> : null}
      {loadFailed ? <p className="admin-muted" role="status">Could not load the paint buddy numbers.</p> : null}
      <div className="metric-grid">
        <div className="metric">
          <span className="metric-num">{count(totals.drawings)}</span>
          <span className="metric-label">Drawings</span>
          <span className="metric-sub">this UTC month ({report.month || "-"})</span>
        </div>
        <div className="metric">
          <span className="metric-num">{count(totals.requests)}</span>
          <span className="metric-label">Requests</span>
        </div>
        <div className="metric">
          <span className="metric-num">{count(totals.refused)}</span>
          <span className="metric-label">Turned down</span>
        </div>
        <div className="metric">
          <span className={`metric-num ${Number(totals.failed) ? "is-warn" : ""}`}>{count(totals.failed)}</span>
          <span className="metric-label">Failed</span>
        </div>
        <div className="metric">
          <span className="metric-num">{dollars(totals.usd)}</span>
          <span className="metric-label">Model cost</span>
          <span className="metric-sub">
            of {dollars(caps.globalUsd, 2)}
            {Number(totals.reservedUsd) > 0 ? `, ${dollars(totals.reservedUsd)} reserved` : ""}
          </span>
        </div>
        <div className="metric">
          <span className="metric-num">{dollars(totals.averageDrawingUsd, 4)}</span>
          <span className="metric-label">Average drawing</span>
        </div>
        <div className="metric">
          <span className="metric-num">{count(totals.subscribers)}</span>
          <span className="metric-label">Subscribers</span>
          <span className="metric-sub">who used it this month</span>
        </div>
        <div className="metric">
          <span className="metric-num">{count(report.inFlight)}</span>
          <span className="metric-label">In flight</span>
        </div>
      </div>
      <p className="admin-muted">
        Model: {report.model || "-"} ({reasoning}), {fallback}. Caps: {dollars(caps.monthlyPlanUsd, 2)} monthly plans,{" "}
        {dollars(caps.yearlyPlanUsd, 2)} yearly plans.
      </p>
    </section>
  );
}
