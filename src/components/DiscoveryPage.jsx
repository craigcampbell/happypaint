import FeaturedRooms from './FeaturedRooms';
import CuratedHeader from './CuratedHeader';
import useCuratorContent from '../hooks/useCuratorContent';
import { lazy, Suspense, useEffect, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { COMMUNITY_EVENTS, getCommunityEvent } from "../data/communityEvents";
import "./discovery.css";
import "./discovery-graffiti.css";
import { DiscoverySearch } from "./DiscoveryBrowse";

const RoomGallery = lazy(() => import("./RoomGallery"));
export function DiscoveryLink({ onNavigate, href, children, ...props }) {
  return <a {...props} href={href} onClick={(e) => {
    if (!onNavigate || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); onNavigate(href);
  }}>{children}</a>;
}
export function DiscoveryTabs({ onNavigate, active }) {
  return <nav className="discovery-tabs" aria-label="Discover">
    {[["artwork", "/gallery", "Artwork"], ["studios", "/studios", "Studios"], ["events", "/events", "Events"], ["rooms", "/gallery?mode=rooms", "Room shuffle"]].map(([id, href, label]) =>
      <DiscoveryLink key={id} href={href} onNavigate={onNavigate} aria-current={active === id ? "page" : undefined}>{label}</DiscoveryLink>)}
  </nav>;
}
export function EventInvitations({ onNavigate }) {
  return <div className="discovery-events">{COMMUNITY_EVENTS.map((event) => <article key={event.id} className="discovery-event" data-accent={event.accent} data-sensitive={event.sensitive ? "true" : undefined}>
    <span className="discovery-eyebrow">{event.eyebrow}</span>
    <svg className="discovery-poster-mark" viewBox="0 0 240 130" aria-hidden="true" focusable="false">
      {event.accent === "joy" ? <g fill="none" stroke="currentColor" strokeWidth="7"><circle cx="120" cy="65" r="34" /><path d="M120 8v14m0 86v14M63 65H49m142 0h-14M79 24l10 10m62 62 10 10M79 106l10-10m62-62 10-10" /></g> : <g fill="none" stroke="currentColor" strokeWidth="2"><path d="M46 101c24-56 47-56 74 0 28-56 51-56 74 0M35 113h170" /><circle cx="120" cy="34" r="13" /></g>}
    </svg>
    <h3><DiscoveryLink href={event.path} onNavigate={onNavigate}>{event.title}</DiscoveryLink></h3>
    <p>{event.description}</p><DiscoveryLink className="discovery-text-link" href={event.path} onNavigate={onNavigate}>{event.sensitive ? "Read the invitation" : "Explore this invitation"} <span aria-hidden="true">→</span></DiscoveryLink>
  </article>)}</div>;
}
export function ArtworkCards({ posts, onNavigate }) {
  return <div className="discovery-artwork">{posts.map((post) => <figure key={post.id} className="discovery-art-card">
    <DiscoveryLink href={`/wall/${encodeURIComponent(post.id)}`} onNavigate={onNavigate}>
      <img src={`/api/wall/${encodeURIComponent(post.id)}/frame/0`} alt={post.title || "Community drawing"} loading="lazy" decoding="async" />
    </DiscoveryLink><figcaption><strong>{post.title || "Untitled drawing"}</strong><span>by {post.artist || "a community artist"}</span>
      {getCommunityEvent(post.event) ? <DiscoveryLink href={getCommunityEvent(post.event).path} onNavigate={onNavigate}>{getCommunityEvent(post.event).title}</DiscoveryLink> : null}
      {!getCommunityEvent(post.event) && post.calendarEvent?.href ? <DiscoveryLink href={post.calendarEvent.href} onNavigate={onNavigate}>{post.calendarEvent.title}</DiscoveryLink> : null}
      {post.frames > 1 ? <small>Animation · open to view</small> : null}
    </figcaption></figure>)}</div>;
}
export default function DiscoveryPage({ onNavigate, initialTab = "artwork" }) {
  const content = useCuratorContent(initialTab === "events" ? "events" : "gallery");
  const query = new URLSearchParams(window.location.search).get("q")?.trim().slice(0, 80) || "";
  const roomMode = initialTab === "artwork" && new URLSearchParams(window.location.search).get("mode") === "rooms";
  const [data, setData] = useState({ posts: [] });
  const [status, setStatus] = useState("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (initialTab === "events" || roomMode) return undefined;
    const controller = new AbortController();
    setStatus("loading");
    fetch(`/api/wall?sort=new&limit=36&q=${encodeURIComponent(query)}`, { signal: controller.signal, cache: "no-store" }).then((response) => {
      if (!response.ok) throw new Error("Could not load artwork");
      return response.json();
    }).then((wall) => { setData({ posts: wall.posts || [] }); setStatus("ready"); })
      .catch((error) => { if (error.name !== "AbortError") setStatus("error"); });
    return () => controller.abort();
  }, [initialTab, attempt, query, roomMode]);
  return <div className="site-page discovery-page discovery-index"><SiteNav onNavigate={onNavigate} current={initialTab === "events" ? "/events" : "/gallery"} />
    <main className="discovery-main">{roomMode || query ? <header className="discovery-heading"><span className="discovery-eyebrow">Made here. Shared by choice.</span><h1>{roomMode ? "Room shuffle" : `Artwork: ${query}`}</h1><p>{roomMode ? "A different room. A different point of view." : "Search the community’s shared artwork."}</p></header> : <CuratedHeader page={initialTab === "events" ? "events" : "gallery"} content={content} onNavigate={onNavigate} />}
      <DiscoveryTabs onNavigate={onNavigate} active={roomMode ? "rooms" : initialTab} />
      {!roomMode && initialTab !== "events" ? <DiscoverySearch key={query} initialQuery={query} onNavigate={onNavigate} /> : null}
      {roomMode ? <Suspense fallback={<p role="status">Loading room gallery…</p>}><RoomGallery onNavigate={onNavigate} /></Suspense> : initialTab === "events" ? <EventInvitations onNavigate={onNavigate} /> : <>
        {!query ? <FeaturedRooms /> : null}
        {status === "loading" ? <p role="status">Finding community artwork…</p> : null}
        {status === "error" ? <div role="alert"><p>We couldn’t load the artwork just now.</p><button type="button" onClick={() => { setStatus("loading"); setAttempt((n) => n + 1); }}>Try again</button></div> : null}
        {status === "ready" ? <><section aria-labelledby="discovery-art-title"><h2 id="discovery-art-title">On the community wall</h2>{data.posts.length ? <ArtworkCards posts={data.posts} onNavigate={onNavigate} /> : <p>{query ? `No shared artwork matches “${query}” yet. Try another search or draw your own.` : "No artwork has been shared here yet. You can draw without publishing anything."}</p>}<DiscoveryLink className="discovery-text-link" href="/wall" onNavigate={onNavigate}>Explore the Fridge Wall →</DiscoveryLink></section></> : null}
        <section aria-labelledby="discovery-invite-title"><h2 id="discovery-invite-title">An idea to begin with</h2><EventInvitations onNavigate={onNavigate} /></section>
      </>}
      <aside className="discovery-start"><h2>Make something of your own</h2><DiscoveryLink className="primary-action" href="/draw" onNavigate={onNavigate}>Draw my own →</DiscoveryLink><p>No account needed. Sharing is always your choice.</p></aside>
    </main><SiteFooter onNavigate={onNavigate} /></div>;
}
