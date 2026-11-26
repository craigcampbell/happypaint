import { useEffect, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { ArtworkCards, DiscoveryLink, DiscoveryTabs } from "./DiscoveryPage";
import EventSharingReceipt from "./EventSharingReceipt";
import { KIND_LABELS, regionLabel } from "../data/eventCalendar";
import { dateLine, happeningLine, localMonthDay, localToday } from "../utils/eventDates";
import "./discovery.css";
import "./events.css";

// /events/<calendar id>: one of Drawesome's own drawing days (spec 5.7.2). Everything
// here works signed out: the idea, "Draw my own" (a private canvas), the shared room
// when the day has one, an .ics reminder, and the drawings people chose to share.

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// The date line for the viewer's own date (spec D3): happening now, the next date,
// or when it was last held.
function eventDateLine(view, today) {
  const occurrences = [view.current, view.next, view.previous].filter(Boolean);
  const holding = occurrences.find((o) => o.start <= today && today <= o.end);
  if (holding) return happeningLine(holding, today);
  const upcoming = occurrences.filter((o) => o.start > today).sort((a, b) => (a.start < b.start ? -1 : 1))[0];
  if (upcoming) {
    const repeats = view.series.rule?.type !== "once" && occurrences.some((o) => o.end < today);
    return `${repeats ? "Next: " : ""}${dateLine(upcoming.start, upcoming.end)}`;
  }
  const past = occurrences.filter((o) => o.end < today).sort((a, b) => (a.start < b.start ? 1 : -1))[0];
  return past ? `Last held ${dateLine(past.start, past.end)}` : "";
}

function sourceText(label) {
  const text = label || "Learn more";
  return /↗\s*$/.test(text) ? text : `${text} ↗`;
}

// The page header. `preview` renders the same header inside /admin/events (drafts are
// not public), with the actions shown but inert.
export function CalendarEventHero({ view, today = localToday(), onNavigate, preview = false }) {
  const { series } = view;
  const room = series.room || view.current?.room || view.next?.room || null;
  const hasDate = !!(view.current || view.next);
  const action = (href, className, children) => preview
    ? <span className={`event-page-inert${className ? ` ${className}` : ""}`}>{children}</span>
    : <DiscoveryLink className={className} href={href} onNavigate={onNavigate}>{children}</DiscoveryLink>;
  const opens = view.sharing?.open ? "" : localMonthDay(view.sharing?.opens || "");
  return <header className="discovery-event-hero event-page-hero">
    <p className="discovery-eyebrow">{KIND_LABELS[series.kind] || "Drawing day"} · {regionLabel(series.region)}</p>
    <h1>{series.emoji} {series.title}</h1>
    <p className="event-page-date">{eventDateLine(view, today)}</p>
    <p className="discovery-lead">{series.blurb}</p>
    <blockquote>{series.prompt}</blockquote>
    {series.note ? <p className="discovery-note">{series.note}</p> : null}
    <div className="discovery-actions">
      {action(`/draw?event=${encodeURIComponent(series.id)}`, "primary-action", "Draw my own →")}
      {room ? action(`/join/${encodeURIComponent(room.code)}`, "", "Join the room") : null}
      {hasDate ? (preview
        ? <span className="event-page-inert">Add to my calendar</span>
        : <a href={`/api/calendar/${encodeURIComponent(series.id)}/event.ics`}>Add to my calendar</a>) : null}
    </div>
    <p className="discovery-note">{view.sharing?.open
      ? "Your drawing starts on this device. To publish it here and on the Fridge Wall, choose “Share to event” from the canvas and confirm."
      : opens ? `You can share drawings to ${series.title} from ${opens}.` : "You can still draw this idea and keep the picture for yourself."}</p>
    {view.disclaimer ? <p className="event-page-disclaimer" role="note">{view.disclaimer}</p> : null}
    {series.sourceUrl ? <p>{preview
      ? <span className="event-page-inert">{sourceText(series.sourceLabel)}</span>
      : <a href={series.sourceUrl} target="_blank" rel="noopener noreferrer">{sourceText(series.sourceLabel)}</a>}</p> : null}
  </header>;
}

export default function CalendarEventPage({ onNavigate, eventId }) {
  const valid = typeof eventId === "string" && eventId.length >= 3 && eventId.length <= 40 && ID_RE.test(eventId);
  const [view, setView] = useState(null);
  const [posts, setPosts] = useState([]);
  const [status, setStatus] = useState(valid ? "loading" : "missing");
  const [gallery, setGallery] = useState("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!valid) return undefined;
    const controller = new AbortController();
    setStatus("loading");
    setGallery("loading");
    fetch(`/api/calendar/${encodeURIComponent(eventId)}`, { signal: controller.signal })
      .then(async (response) => {
        if (response.status === 404) { setStatus("missing"); return; }
        if (!response.ok) throw new Error("load_failed");
        const data = await response.json();
        if (!data?.series?.id || !data.series.title) throw new Error("bad_shape");
        setView(data);
        setStatus("ready");
        document.title = `${data.series.title}: Drawing Ideas and Community Art | Drawesome`;
      })
      .catch((error) => { if (error.name !== "AbortError") setStatus("error"); });
    fetch(`/api/wall?calendar=${encodeURIComponent(eventId)}&sort=new&limit=60`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("load_failed");
        const data = await response.json();
        setPosts(Array.isArray(data.posts) ? data.posts : []);
        setGallery("ready");
      })
      .catch((error) => { if (error.name !== "AbortError") setGallery("error"); });
    return () => controller.abort();
  }, [valid, eventId, attempt]);

  const title = view?.series?.title || "";
  return <div className="site-page discovery-page discovery-event-page event-page"><SiteNav onNavigate={onNavigate} current="/events" /><main className="discovery-main">
    <DiscoveryTabs active="events" onNavigate={onNavigate} />
    {status === "missing" ? <div className="event-page-missing"><h1>{"This event isn't on the calendar."}</h1><DiscoveryLink className="discovery-text-link" href="/events" onNavigate={onNavigate}>Browse the events calendar →</DiscoveryLink></div> : null}
    {status === "loading" ? <p role="status">Opening this drawing day…</p> : null}
    {status === "error" ? <div role="alert"><p>We couldn’t load this event just now.</p><button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button></div> : null}
    {status === "ready" && view ? <>
      <CalendarEventHero view={view} onNavigate={onNavigate} />
      <EventSharingReceipt onRemoved={(id) => setPosts((items) => items.filter((post) => post.id !== id))} />
      {view.series.more?.length ? <section aria-labelledby="event-more-title"><h2 id="event-more-title">More ideas</h2><ul className="event-page-more">{view.series.more.map((idea) => <li key={idea}>{idea}</li>)}</ul></section> : null}
      <section aria-labelledby="event-artwork-title"><h2 id="event-artwork-title">Drawings shared for {title}</h2>
        {gallery === "loading" ? <p role="status">Finding shared drawings…</p> : null}
        {gallery === "error" ? <div role="alert"><p>We couldn’t load the drawings just now.</p><button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button></div> : null}
        {gallery === "ready" ? posts.length ? <ArtworkCards posts={posts} onNavigate={onNavigate} /> : <p>No drawings have been shared here yet. You can still draw this idea and keep the picture for yourself.</p> : null}
      </section>
    </> : null}
  </main><SiteFooter onNavigate={onNavigate} /></div>;
}
