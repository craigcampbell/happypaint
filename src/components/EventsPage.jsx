import { useEffect, useMemo, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import CuratedHeader from "./CuratedHeader";
import PlanEventSheet from "./PlanEventSheet";
import useCuratorContent from "../hooks/useCuratorContent";
import { ArtworkCards, DiscoveryLink, DiscoveryTabs, EventInvitations } from "./DiscoveryPage";
import { KIND_LABELS, byPrecedence, regionLabel } from "../data/eventCalendar";
import {
  addDays, addMonths, dateLine, dayOfMonth, happeningLine, localToday, monthDay, monthName, monthTitle,
  nextUpLine, shortMonth, shortWeekday,
} from "../utils/eventDates";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { browserTimeZone } from "../utils/zonedTime";
import { clockLabel, planFetch, planHref, wallOf } from "../utils/planApi";
import "./discovery.css";
import "./events.css";

// /events: Drawesome's own drawing days (spec 5.7.1). Only Drawesome lists events here;
// the page reads the public calendar API and works signed out on any site. The view
// (list or month) and the month shown live in the URL and change with replaceState, so
// switching never remounts the page or refetches (the Router remounts on navigate).

const MONTHS_SHOWN = 13; // the viewer's current month and the next twelve
const WEEKDAYS = [["S", "Sunday"], ["M", "Monday"], ["T", "Tuesday"], ["W", "Wednesday"], ["T", "Thursday"], ["F", "Friday"], ["S", "Saturday"]];

function readUrl() {
  const params = new URLSearchParams(window.location.search);
  const month = params.get("m") || "";
  return { view: params.get("view") === "month" ? "month" : "list", month: /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : "" };
}
function writeUrl(view, month) {
  const params = new URLSearchParams(window.location.search);
  params.delete("view");
  params.delete("m");
  if (view === "month") {
    params.set("view", "month");
    if (month) params.set("m", month);
  }
  const query = params.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
}

function covers(occurrence, iso) {
  return occurrence.start <= iso && iso <= occurrence.end;
}

// The big and small lines of a row's date block: "14 / SUN", "14–20 / DEC",
// "26–1 / DEC–JAN".
function dateBlock(o) {
  if (o.start === o.end) return [String(dayOfMonth(o.start)), shortWeekday(o.start)];
  const sameMonth = o.start.slice(0, 7) === o.end.slice(0, 7);
  return [`${dayOfMonth(o.start)}–${dayOfMonth(o.end)}`, sameMonth ? shortMonth(o.start) : `${shortMonth(o.start)}–${shortMonth(o.end)}`];
}

function EventRow({ occurrence: o, onNavigate }) {
  const [big, small] = dateBlock(o);
  return <li><DiscoveryLink className="events-row" href={o.href} onNavigate={onNavigate}>
    <span className="events-date" aria-hidden="true"><b>{big}</b>{small}</span>
    <span className="events-row-text">
      <span className="events-sr">{dateLine(o.start, o.end)}: </span>
      <span className="events-row-title">{o.emoji} {o.title}</span>
      <span className="events-tag">{KIND_LABELS[o.kind] || "Drawing day"} · {regionLabel(o.region)}</span>
      <span className="events-row-prompt">{o.prompt}</span>
    </span>
  </DiscoveryLink></li>;
}

// A signed-in person's own plans and the ones they saved, as calendar rows on the
// viewer's own date. Plan links are plain <a href>: a full page load, so the analytics
// tag never sees the plan's id (spec D18).
function planItems(mine) {
  if (!mine) return [];
  const tz = browserTimeZone();
  const rows = [
    ...mine.created.map((plan) => ({ plan, label: "Your event" })),
    ...mine.saved.map((plan) => ({ plan, label: "Invited" })),
    ...mine.invited.map((plan) => ({ plan, label: "Invited" })),
  ];
  const seen = new Set();
  return rows
    .filter(({ plan }) => plan && typeof plan.id === "string" && !seen.has(plan.id) && seen.add(plan.id))
    .map(({ plan, label }) => ({
      key: `plan:${plan.id}`, plan, label,
      date: wallOf(plan.startsAt, tz).date,
      time: clockLabel(plan.startsAt, tz),
      title: plan.status === "held" ? "Drawesome is checking this event" : plan.title,
      note: plan.status === "cancelled" ? "Cancelled" : plan.status === "held" ? "Being checked" : "",
    }))
    .sort((a, b) => a.plan.startsAt - b.plan.startsAt);
}

function PlanRow({ item }) {
  const iso = item.date;
  return <li><a className="events-row events-plan-row" href={planHref(item.plan.id)}>
    <span className="events-date" aria-hidden="true"><b>{dayOfMonth(iso)}</b>{shortWeekday(iso)}</span>
    <span className="events-row-text">
      <span className="events-sr">{dateLine(iso)}: </span>
      <span className="events-row-title">🎉 {item.title}</span>
      <span className="events-tag">{item.label} · {item.time}{item.note ? ` · ${item.note}` : ""}</span>
    </span>
  </a></li>;
}

function HappeningNow({ occurrences, today, onNavigate }) {
  // Overlapping events lead with the one that holds the shared room (priority, then the
  // shorter event, then the later start), so New Year's Eve is not crowded out by two
  // long festivals.
  const now = occurrences.filter((o) => covers(o, today)).sort(byPrecedence).slice(0, 2);
  const shown = now.length ? now : occurrences.filter((o) => o.start > today).slice(0, 1);
  if (!shown.length) return null;
  return <section className="events-now" aria-label={now.length ? "Happening now" : "Next up"}>
    {shown.map((o) => <article key={o.key} className="events-now-item">
      <p className="events-now-kicker">{now.length ? happeningLine(o, today) : nextUpLine(o)}</p>
      <h2>{o.emoji} {o.title}</h2>
      <p>{o.prompt}</p>
      <div className="events-now-actions">
        {o.href.startsWith("/events/") ? <>
          <DiscoveryLink className="primary-action" href={`/draw?event=${encodeURIComponent(o.id)}`} onNavigate={onNavigate}>Draw my own →</DiscoveryLink>
          {o.room ? <DiscoveryLink className="events-now-button" href={`/join/${encodeURIComponent(o.room.code)}`} onNavigate={onNavigate}>Join the room</DiscoveryLink> : null}
          <DiscoveryLink className="events-now-button" href={o.href} onNavigate={onNavigate}>See the drawings</DiscoveryLink>
        </> : <DiscoveryLink className="primary-action" href={o.href} onNavigate={onNavigate}>Open {o.title} →</DiscoveryLink>}
      </div>
    </article>)}
  </section>;
}

// Drawings shared to the current (or most recent) event; nothing at all when there are none.
function FreshFrom({ occurrence, onNavigate }) {
  const [posts, setPosts] = useState([]);
  const id = occurrence?.id || "";
  useEffect(() => {
    setPosts([]);
    if (!id) return undefined;
    const controller = new AbortController();
    fetch(`/api/wall?calendar=${encodeURIComponent(id)}&sort=new&limit=6`, { signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { posts: [] }))
      .then((data) => setPosts(Array.isArray(data.posts) ? data.posts.slice(0, 6) : []))
      .catch(() => {});
    return () => controller.abort();
  }, [id]);
  if (!occurrence || !posts.length) return null;
  return <section aria-labelledby="events-fresh-title"><h2 id="events-fresh-title">Fresh from {occurrence.title}</h2>
    <ArtworkCards posts={posts} onNavigate={onNavigate} />
    <DiscoveryLink className="discovery-text-link" href={occurrence.href} onNavigate={onNavigate}>See every drawing →</DiscoveryLink>
  </section>;
}

function MonthGrid({ occurrences, plans = [], month, months, today, onMonth, onNavigate }) {
  const [selected, setSelected] = useState("");
  const index = months.indexOf(month);
  const first = `${month}-01`;
  const lead = new Date(`${first}T12:00:00Z`).getUTCDay();
  const length = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length }, (_, i) => addDays(first, i))];
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const on = (iso) => occurrences.filter((o) => covers(o, iso));
  const plansOn = (iso) => plans.filter((p) => p.date === iso && p.plan.status === "scheduled");
  const picked = selected && selected.startsWith(month) ? selected : "";
  const pickedEvents = picked ? on(picked) : [];
  const pickedPlans = picked ? plansOn(picked) : [];
  return <div className="events-month">
    <div className="events-month-nav">
      <button type="button" disabled={index <= 0} onClick={() => onMonth(months[index - 1])}>‹ {monthName(addMonths(month, -1))}</button>
      <button type="button" disabled={index >= months.length - 1} onClick={() => onMonth(months[index + 1])}>{monthName(addMonths(month, 1))} ›</button>
    </div>
    <table className="events-grid">
      <caption>{monthTitle(month)}</caption>
      <thead><tr>{WEEKDAYS.map(([letter, name]) => <th key={name} scope="col"><abbr title={name}>{letter}</abbr></th>)}</tr></thead>
      <tbody>{weeks.map((week) => <tr key={week.find(Boolean)}>{week.map((iso, i) => {
        if (!iso) return <td key={`blank-${i}`} className="events-blank" />;
        const events = on(iso);
        const dayPlans = plansOn(iso);
        // An event shows its emoji on its first day (and on the 1st when it carries over
        // from last month); the days after carry a thin bar.
        const marked = events.filter((o) => o.start === iso || (o.start < iso && iso === first));
        const carried = events.filter((o) => !marked.includes(o));
        const titles = [...events.map((o) => o.title), ...dayPlans.map((p) => p.title)];
        const name = `${monthDay(iso)}${titles.length ? `: ${titles.join(", ")}` : ""}`;
        const emoji = [...marked.map((o) => o.emoji), ...dayPlans.map(() => "🎉")].slice(0, 3).join("");
        return <td key={iso}><button type="button" aria-label={name} aria-pressed={picked === iso}
          className={`${iso === today ? "is-today" : ""}${picked === iso ? " is-picked" : ""}`.trim() || undefined}
          onClick={() => setSelected(picked === iso ? "" : iso)}>
          <span className="events-day-number">{dayOfMonth(iso)}</span>
          {emoji ? <span className="events-day-emoji" aria-hidden="true">{emoji}</span> : null}
          {carried.length ? <span className="events-day-bar" aria-hidden="true" /> : null}
        </button></td>;
      })}</tr>)}</tbody>
    </table>
    <div className="events-day-list" aria-live="polite">
      {picked ? <>
        <h3>{dateLine(picked)}</h3>
        {pickedEvents.length || pickedPlans.length
          ? <ul className="events-list">
            {pickedEvents.map((o) => <EventRow key={o.key} occurrence={o} onNavigate={onNavigate} />)}
            {pickedPlans.map((item) => <PlanRow key={item.key} item={item} />)}
          </ul>
          : <p>Nothing on the calendar that day. Every day is a good day to draw.</p>}
      </> : null}
    </div>
  </div>;
}

function ListView({ occurrences, plans = [], firstDay = "", onNavigate }) {
  const rows = [
    ...occurrences.map((o) => ({ key: o.key, date: o.start, occurrence: o })),
    ...plans.filter((p) => p.plan.status === "scheduled" && p.date >= firstDay).map((p) => ({ key: p.key, date: p.date, plan: p })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const groups = [];
  for (const row of rows) {
    const month = row.date.slice(0, 7);
    if (!groups.length || groups[groups.length - 1].month !== month) groups.push({ month, items: [] });
    groups[groups.length - 1].items.push(row);
  }
  return <div className="events-list-view">{groups.map((group) => <section key={group.month} aria-labelledby={`events-month-${group.month}`}>
    <h2 className="events-month-heading" id={`events-month-${group.month}`}>{monthTitle(group.month)}</h2>
    <ul className="events-list">{group.items.map((row) => (row.plan
      ? <PlanRow key={row.key} item={row.plan} />
      : <EventRow key={row.key} occurrence={row.occurrence} onNavigate={onNavigate} />))}</ul>
  </section>)}</div>;
}

// "Plan your own" (only where planning is switched on): a sign-in link, or the plan
// sheet with a room picker and the person's own events.
function PlanYourOwn({ session, items, status, onPlan }) {
  return <section className="events-plan" aria-labelledby="events-plan-title">
    <h2 id="events-plan-title">Plan your own</h2>
    <p>Pick one of your rooms, a day and a time. Share the link with the people you’re inviting: it shows the time where each of them lives.</p>
    {session?.access_token ? <>
      <button type="button" className="primary-action" onClick={onPlan}>Plan an event →</button>
      <h3>My events</h3>
      {status === "loading" ? <p role="status">Finding your events…</p>
        : status === "error" ? <p role="alert">We couldn’t load your events just now.</p>
        : items.length ? <ul className="events-list">{items.map((item) => <PlanRow key={item.key} item={item} />)}</ul>
        : <p>No events yet. Plan one, or open a link someone sent you and save it.</p>}
    </> : <a className="primary-action" href="/signup?mode=login&return=/events">Sign in to plan an event</a>}
  </section>;
}

export default function EventsPage({ onNavigate }) {
  const content = useCuratorContent("events");
  const today = useMemo(() => localToday(), []);
  const thisMonth = today.slice(0, 7);
  const months = useMemo(() => Array.from({ length: MONTHS_SHOWN }, (_, i) => addMonths(thisMonth, i)), [thisMonth]);
  const [{ view, month: urlMonth }, setLocation] = useState(readUrl);
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("loading");
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState(null);
  const [mine, setMine] = useState(null);
  const [mineStatus, setMineStatus] = useState("idle");
  const [mineAttempt, setMineAttempt] = useState(0);
  const [planning, setPlanning] = useState(false);
  // An `m` outside the browsable range shows the nearest month in range.
  const month = !urlMonth || urlMonth < months[0] ? months[0] : urlMonth > months[months.length - 1] ? months[months.length - 1] : urlMonth;

  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    // Always from the first day of the VIEWER's month (spec 4.6), so a viewer whose
    // month differs from UTC's at a month boundary still gets their month.
    fetch(`/api/calendar?from=${thisMonth}-01`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("load_failed");
        const body = await response.json();
        if (!Array.isArray(body?.occurrences)) throw new Error("bad_shape");
        setData(body);
        setStatus("ready");
      })
      .catch((error) => { if (error.name !== "AbortError") setStatus("error"); });
    return () => controller.abort();
  }, [thisMonth, attempt]);

  // Planning (where it is switched on): the account and its own events. Nothing is
  // fetched signed out or on a site without accounts.
  const planningOn = isCloudConfigured && data?.planning === true;
  useEffect(() => {
    if (!planningOn) return undefined;
    let active = true;
    let changed = false;
    const unsubscribe = onAuthStateChange((value) => { changed = true; if (active) setSession(value || null); });
    getSession().then((value) => { if (active && !changed) setSession(value || null); }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [planningOn]);
  const token = planningOn ? session?.access_token || null : null;
  useEffect(() => {
    if (!token) { setMine(null); setMineStatus("idle"); return undefined; }
    let active = true;
    setMineStatus("loading");
    planFetch("/api/me/plans", { token })
      .then(({ ok, data: body }) => {
        if (!active) return;
        if (ok && Array.isArray(body?.created) && Array.isArray(body?.saved) && Array.isArray(body?.invited)) { setMine(body); setMineStatus("ready"); }
        else setMineStatus("error");
      })
      .catch(() => { if (active) setMineStatus("error"); });
    return () => { active = false; };
  }, [token, mineAttempt]);
  const plans = useMemo(() => planItems(mine), [mine]);

  const show = (nextView, nextMonth = "") => {
    writeUrl(nextView, nextMonth);
    setLocation({ view: nextView, month: nextMonth });
  };
  const occurrences = data?.occurrences || [];
  const featured = occurrences.filter((o) => covers(o, today) && o.href.startsWith("/events/")).sort(byPrecedence)[0]
    || [...occurrences].reverse().find((o) => o.end < today && o.href.startsWith("/events/"))
    || null;
  const feedHost = typeof window !== "undefined" ? window.location.host : "drawesome.art";

  return <div className="site-page discovery-page discovery-index events-page"><SiteNav onNavigate={onNavigate} current="/events" />
    <main className="discovery-main">
      <CuratedHeader page="events" content={content} onNavigate={onNavigate} />
      <DiscoveryTabs onNavigate={onNavigate} active="events" />
      {status === "loading" ? <p role="status">Finding this month’s drawing days…</p> : null}
      {status === "error" ? <div role="alert"><p>We couldn’t load the calendar just now.</p><button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button></div> : null}
      {status === "ready" ? <>
        <HappeningNow occurrences={occurrences} today={today} onNavigate={onNavigate} />
        <FreshFrom occurrence={featured} onNavigate={onNavigate} />
        <section className="events-calendar" aria-labelledby="events-calendar-title">
          <h2 id="events-calendar-title" className="events-sr">The calendar</h2>
          <nav className="events-switch" aria-label="Calendar view">
            <a href="/events" aria-current={view === "list" ? "page" : undefined} onClick={(e) => { e.preventDefault(); show("list"); }}>List</a>
            <a href={`/events?view=month${urlMonth ? `&m=${urlMonth}` : ""}`} aria-current={view === "month" ? "page" : undefined} onClick={(e) => { e.preventDefault(); show("month", urlMonth); }}>Month</a>
          </nav>
          {view === "month"
            ? <MonthGrid occurrences={occurrences} plans={plans} month={month} months={months} today={today} onMonth={(m) => show("month", m)} onNavigate={onNavigate} />
            : <ListView occurrences={occurrences} plans={plans} firstDay={`${thisMonth}-01`} onNavigate={onNavigate} />}
        </section>
      </> : null}
      <section aria-labelledby="events-anytime-title"><h2 id="events-anytime-title">Anytime invitations</h2><EventInvitations onNavigate={onNavigate} /></section>
      {status === "ready" && planningOn ? <PlanYourOwn session={session} items={plans} status={mineStatus} onPlan={() => setPlanning(true)} /> : null}
      <p className="events-subscribe">Put Drawesome’s drawing days in your calendar: <a href={`webcal://${feedHost}/api/calendar/feed.ics`}>Subscribe</a> · <a href="/api/calendar/feed.ics" download="drawesome-drawing-days.ics">Download</a></p>
    </main>
    {planning && token ? <PlanEventSheet token={token} onClose={() => { setPlanning(false); setMineAttempt((n) => n + 1); }} /> : null}
    <SiteFooter onNavigate={onNavigate} /></div>;
}
