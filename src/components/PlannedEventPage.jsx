import { useEffect, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { DiscoveryLink } from "./DiscoveryPage";
import PlanEventSheet from "./PlanEventSheet";
import PlanInviteFriends from "./PlanInviteFriends";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { browserTimeZone, formatPlanTime } from "../utils/zonedTime";
import { planErrorText, planFetch, relativeLine } from "../utils/planApi";
import "./discovery.css";
import "./events.css";

// /plan/<id>: an event a Drawesome member planned for one of their rooms (spec 5.7.5).
// Reachable only by its link: never listed, indexed or unfurled with its words, and
// this page never loads the analytics tag (index.html). Every viewer sees the time in
// their own time zone; only the planner sees the zone they picked.

const ID_RE = /^[A-Za-z0-9_-]{22}$/;

// A signed-in reporter is counted by account, a guest by address (spec 4.11).
function ReportForm({ planId, token }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [state, setState] = useState("idle"); // idle | sending | sent | failed
  if (state === "sent") return <p role="status" className="plan-page-report-done">Thanks. Drawesome will check it.</p>;
  if (!open) return <button type="button" className="plan-page-report-open" onClick={() => setOpen(true)}>Report this event</button>;
  const send = async (event) => {
    event.preventDefault();
    setState("sending");
    try {
      const { ok } = await planFetch(`/api/plans/${encodeURIComponent(planId)}/report`, { token, method: "POST", body: { reason: reason.trim().slice(0, 300) } });
      setState(ok ? "sent" : "failed");
    } catch {
      setState("failed");
    }
  };
  return <form className="plan-page-report" onSubmit={send}>
    <label className="plan-sheet-field">What’s wrong? (optional)
      <textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
    </label>
    {state === "failed" ? <p role="alert">That didn’t go through. Try again in a moment.</p> : null}
    <div className="plan-sheet-actions">
      <button type="submit" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Send report"}</button>
      <button type="button" onClick={() => setOpen(false)}>Never mind</button>
    </div>
  </form>;
}

export default function PlannedEventPage({ planId, onNavigate }) {
  const valid = ID_RE.test(planId || "");
  const [session, setSession] = useState(isCloudConfigured ? undefined : null);
  const [plan, setPlan] = useState(null);
  const [status, setStatus] = useState(valid ? "loading" : "missing"); // loading | ready | missing | off | error
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const token = session?.access_token || null;

  useEffect(() => {
    if (!isCloudConfigured) return undefined;
    let active = true;
    let changed = false;
    const unsubscribe = onAuthStateChange((value) => { changed = true; if (active) setSession(value || null); });
    getSession().then((value) => { if (active && !changed) setSession(value || null); }).catch(() => { if (active) setSession(null); });
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!valid || session === undefined) return undefined;
    let active = true;
    setStatus((s) => (s === "ready" ? s : "loading"));
    planFetch(`/api/plans/${encodeURIComponent(planId)}`, { token })
      .then(({ ok, status: code, data }) => {
        if (!active) return;
        if (ok && data?.plan) { setPlan(data.plan); setStatus("ready"); return; }
        if (code === 503 && (data?.error === "planning_disabled" || data?.error === "accounts_unconfigured")) { setStatus("off"); return; }
        if (code === 404) { setStatus("missing"); return; }
        setStatus("error");
      })
      .catch(() => { if (active) setStatus("error"); });
    return () => { active = false; };
  }, [planId, valid, session, token, attempt]);

  async function setSaved(wanted) {
    setBusy(true);
    setNotice("");
    try {
      const { ok, data } = await planFetch(`/api/plans/${encodeURIComponent(planId)}/save`, { token, method: wanted ? "PUT" : "DELETE" });
      if (ok) {
        setPlan((p) => ({ ...p, saved: !!data?.saved }));
        setNotice(data?.saved ? "Saved to your Drawesome calendar." : "Removed from your Drawesome calendar.");
      } else setNotice(planErrorText(data));
    } catch {
      setNotice(planErrorText(null));
    } finally {
      setBusy(false);
    }
  }
  async function cancelPlan() {
    setBusy(true);
    try {
      const { ok, data } = await planFetch(`/api/plans/${encodeURIComponent(planId)}`, { token, method: "DELETE" });
      if (ok && data?.plan) { setPlan(data.plan); setConfirmCancel(false); } else setNotice(planErrorText(data));
    } catch {
      setNotice(planErrorText(null));
    } finally {
      setBusy(false);
    }
  }

  let body;
  if (status === "loading") body = <p role="status">Opening this event…</p>;
  else if (status === "off") body = <p className="plan-page-off">Event planning isn’t switched on for this site.</p>;
  else if (status === "missing") body = <p className="plan-page-missing">This event isn’t available.</p>;
  else if (status === "error") body = <div role="alert"><p>We couldn’t load this event just now.</p><button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button></div>;
  else if (plan.status === "held") {
    body = <>
      <p className="plan-page-held">Drawesome is checking this event. Try again later.</p>
      {plan.mine && plan.reports ? <p>{plan.reports === 2 ? "Two people" : `${plan.reports} people`} reported it.</p> : null}
    </>;
  } else {
    const viewerTz = browserTimeZone();
    const time = formatPlanTime(plan, viewerTz);
    const now = Date.now();
    const cancelled = plan.status === "cancelled";
    const ended = now >= plan.endsAt;
    const signInHref = `/signup?mode=login&return=${encodeURIComponent(`/plan/${planId}`)}`;
    body = <article className="plan-page-card">
      <h1>{plan.title}</h1>
      <p className="plan-page-theme">What to draw: {plan.themeRef
        ? <DiscoveryLink href={plan.themeRef.href} onNavigate={onNavigate}>{plan.theme}</DiscoveryLink>
        : plan.theme}</p>
      {cancelled ? <p className="plan-page-cancelled" role="status">{plan.statusReason === "room_closed" ? "The room for this event was closed." : "This event was cancelled."}</p> : null}
      <p className="plan-page-when">{time.when}</p>
      {plan.mine && time.hostNote ? <p className="plan-page-host-note">{time.hostNote}</p> : null}
      {!cancelled ? <p className="plan-page-relative">{relativeLine(plan, now)}</p> : null}
      {plan.room ? <p className="plan-page-room">{plan.room.kind === "studio"
        ? "An artist studio: anyone can watch; the artist chooses who draws."
        : "A private room. You’ll need to sign in to draw."}</p> : null}
      <div className="plan-page-actions">
        {!cancelled && !ended && plan.room ? <DiscoveryLink className="primary-action" href={`/join/${encodeURIComponent(plan.room.code)}`} onNavigate={onNavigate}>Go to the room</DiscoveryLink> : null}
        {!ended ? <a className="plan-page-button" href={`/api/plans/${encodeURIComponent(planId)}/event.ics`} download="drawesome-event.ics">Add to my calendar</a> : null}
        {!plan.mine && token && !cancelled ? <button type="button" className="plan-page-button" disabled={busy} onClick={() => setSaved(!plan.saved)}>
          {plan.saved ? "Remove from my Drawesome calendar" : "Save to my Drawesome calendar"}</button> : null}
        {!plan.mine && !token && isCloudConfigured && !cancelled ? <DiscoveryLink className="plan-page-button" href={signInHref} onNavigate={onNavigate}>Sign in to save it</DiscoveryLink> : null}
      </div>
      {plan.sequence > 0 && !ended ? <p className="plan-page-changed">Changed? Add it to your calendar again.</p> : null}
      {plan.mine && !cancelled && !ended ? <div className="plan-page-owner">
        <button type="button" onClick={() => setEditing(true)}>Change</button>
        {confirmCancel ? <>
          <span className="plan-page-confirm">Cancel this event for everyone?</span>
          <button type="button" className="plan-page-danger" disabled={busy} onClick={cancelPlan}>Yes, cancel it</button>
          <button type="button" onClick={() => setConfirmCancel(false)}>Keep it</button>
        </> : <button type="button" onClick={() => setConfirmCancel(true)}>Cancel this event</button>}
      </div> : null}
      {plan.mine && !cancelled && !ended ? <PlanInviteFriends plan={plan} token={token} onInvited={setPlan} /> : null}
      {notice ? <p role="status" className="plan-page-notice">{notice}</p> : null}
    </article>;
  }

  return <div className="site-page discovery-page plan-page"><SiteNav onNavigate={onNavigate} current="/events" />
    <main className="discovery-main">
      <p className="plan-page-byline">Planned by a Drawesome member, not by Drawesome. Only join if you know who sent you this link.</p>
      {body}
      {status === "ready" && plan && !plan.mine ? <footer className="plan-page-footer"><ReportForm planId={planId} token={token} /></footer> : null}
      <p className="plan-page-more"><DiscoveryLink href="/events" onNavigate={onNavigate}>Drawesome’s own drawing days →</DiscoveryLink></p>
    </main>
    {editing && plan ? <PlanEventSheet plan={plan} token={token} onClose={() => setEditing(false)} onSaved={(next) => { setPlan(next); setNotice("Your changes are saved."); }} /> : null}
    <SiteFooter onNavigate={onNavigate} /></div>;
}
