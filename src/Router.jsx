import { Component, Suspense, lazy, useCallback, useEffect, useState } from "react";
import HomePage from "./components/HomePage";
import Loader from "./components/Loader";
import PageInkWorkspace from "./components/PageInkWorkspace";
import SeasonEffects from "./components/SeasonEffects";
import { adminRoomCode } from "./utils/adminRoomCode";
import { getCommunityEvent } from "./data/communityEvents";
import { getPageSeo } from "./data/discoverySeo";
import { posterSheetId } from "./data/posterPictures";
import { adventSheetId, parseAdventDay } from "./data/advent";
import { GA_DISABLE_KEY, GIFT_PATH } from "./data/giftRoute";
import { isClosedRoom } from "./utils/closedRooms";
import { useGiftConfig } from "./utils/giftConfig";

// Visiting a guide or the homepage should not download the drawing studio,
// its tools, billing UI, or the admin console. Each route loads when needed.
const StudioApp = lazy(() => import("./App"));
const PrivatePromptStudio = lazy(() => import("./components/PrivatePromptStudio"));
const CalendarPromptStudio = lazy(() => import("./components/CalendarPromptStudio"));
const AboutPage = lazy(() => import("./components/AboutPage"));
const PrivacyPage = lazy(() => import("./components/PrivacyPage"));
const ContactPage = lazy(() => import("./components/ContactPage"));
const SignupPage = lazy(() => import("./components/SignupPage"));
const MyStudioPage = lazy(() => import("./components/MyStudioPage"));
const MessagesPage = lazy(() => import("./components/MessagesPage"));
const InboxPage = lazy(() => import("./components/InboxPage"));
const FriendsPage = lazy(() => import("./components/FriendsPage"));
const RoomFinderPage = lazy(() => import("./components/RoomFinderPage"));
const SafetyPage = lazy(() => import("./components/SafetyPage"));
const ParentsPage = lazy(() => import("./components/ParentsPage"));
const FamilyPage = lazy(() => import("./components/FamilyPage"));
const ColoringBookPage = lazy(() => import("./components/ColoringBookPage"));
const CreditsPage = lazy(() => import("./components/CreditsPage"));
const GiftPages = lazy(() => import("./components/GiftPages"));
const FaqPage = lazy(() => import("./components/FaqPage"));
const LiveAdmin = lazy(() => import("./components/LiveAdmin"));
const RoomRadar = lazy(() => import("./components/RoomRadar"));
const AdminUsers = lazy(() => import("./components/AdminUsers"));
const AdminCurator = lazy(() => import("./components/AdminCurator"));
const AdminEvents = lazy(() => import("./components/AdminEvents"));
const AdminGallery = lazy(() => import("./components/AdminGallery"));
const RoomWatch = lazy(() => import("./components/RoomWatch"));
const PublicWatch = lazy(() => import("./components/PublicWatch"));
const WallPage = lazy(() => import("./components/WallPage"));
const SketchbookPage = lazy(() => import("./components/SketchbookPage"));
const SketchbookInvitePage = lazy(() => import("./components/SketchbookInvitePage"));
const PlanetPage = lazy(() => import("./components/PlanetPage"));
const ArtistGalleryRoute = lazy(() => import("./components/ArtistGalleryRoute"));
const DiscoveryPage = lazy(() => import("./components/DiscoveryPage"));
const CommunityEventPage = lazy(() => import("./components/CommunityEventPage"));
const EventsPage = lazy(() => import("./components/EventsPage"));
const CalendarEventPage = lazy(() => import("./components/CalendarEventPage"));
const PlannedEventPage = lazy(() => import("./components/PlannedEventPage"));
const MessyBotsStartPage = lazy(() => import("./components/MessyBotsStartPage"));
const NewsPage = lazy(() => import("./components/NewsPage"));
const AdventPage = lazy(() => import("./components/AdventPage"));
const PrintSheetPage = lazy(() => import("./components/PrintSheetPage"));

// The seasonal snow must never take a page down with it: on any error it just goes away.
class QuietBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// My sketchbook (docs/specs/sketchbook.md): the viewer at /ist?=<handle> and the owner page.
const MySketchbookViewer = lazy(() => import("./components/MySketchbookViewer"));
const MySketchbookPage = lazy(() => import("./components/MySketchbookPage"));
const SKETCHBOOK_PAGE_ID = /^pg_[A-Za-z0-9_-]{16}$/;

// Old addresses that moved for good (the October event's pages, retired 2026-11-29).
// The server answers a direct load with a 301; this covers an in-app hop from a page
// that was already open before the change.
function MovedTo({ to }) {
  useEffect(() => { window.location.replace(to); }, [to]);
  return <main className="route-status" role="status" aria-live="polite"><h1>Opening Drawesome…</h1><p>One moment while this page loads.</p></main>;
}

class RouteErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="route-status">
        <h1>This page couldn’t load</h1>
        <p>Check your connection, then try again.</p>
        <button type="button" className="primary-action" onClick={() => window.location.reload()}>Try again</button>
        <a href="/">Back to Drawesome</a>
      </main>
    );
  }
}

export default function Router() {
  const [path, setPath] = useState(() => window.location.pathname);
  // Pages key on path+search so a query-only navigation (e.g. /gallery?q=
  // birthday → plain /gallery from the nav) remounts with fresh state
  // instead of silently keeping the previous page's filters.
  const [locKey, setLocKey] = useState(() => window.location.pathname + window.location.search);
  const navigate = useCallback((nextPath, state = {}) => {
    // Jam Pass gift pages never send analytics, from before the address changes (gift spec D12).
    if (GIFT_PATH.test(new URL(nextPath, window.location.origin).pathname)) window[GA_DISABLE_KEY] = true;
    window.history.pushState(state, "", nextPath);
    setPath(window.location.pathname);
    setLocKey(window.location.pathname + window.location.search);
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setPath(window.location.pathname);
      setLocKey(window.location.pathname + window.location.search);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    // The sketchbook viewer sets its own title, canonical and og:url once the book loads
    // (a direct load already has the server's), so the router leaves /ist alone.
    if (path === "/ist" || path === "/ist/") return;
    const meta = getPageSeo(path);
    // Dynamic artwork pages keep their server-provided share metadata on a
    // direct load. On SPA navigation they still get their own canonical URL.
    if (!meta) {
      const privatePath = /^\/(?:admin|watch|join|sketchbook|me|plan|credits|print|gifts?)(?:\/|$)/.test(path);
      const canonical = document.querySelector('[data-seo="canonical"]');
      canonical?.setAttribute("href", `https://drawesome.art${privatePath ? "/" : path}`);
      return;
    }
    document.title = meta.title;
    const set = (marker, attr, value) => document.querySelector(`[data-seo="${marker}"]`)?.setAttribute(attr, value);
    set("desc", "content", meta.description);
    set("og:title", "content", meta.title);
    set("tw:title", "content", meta.title);
    set("og:desc", "content", meta.description);
    set("tw:desc", "content", meta.description);
    set("canonical", "href", `https://drawesome.art${meta.path === "/" ? "/" : meta.path}`);
    set("og:url", "content", `https://drawesome.art${meta.path === "/" ? "/" : meta.path}`);
  }, [path]);

  let page;
  // Gift paths are matched only while the server says gifts are live; otherwise they
  // fall through to the homepage like any unknown path, and the gift chunk is never fetched.
  const giftPath = GIFT_PATH.test(path);
  const giftConfig = useGiftConfig(giftPath);
  if (giftPath) window[GA_DISABLE_KEY] = true; // sticky for this page load
  const drawing = path === "/draw" || (path.startsWith("/studio") && !path.startsWith("/studios")) || path.startsWith("/join");
  const pageInk = !drawing && !["/admin", "/watch", "/live", "/planet", "/paintjar", "/coloring-book", "/credits", "/gift", "/contact", "/me", "/messages", "/inbox", "/print/", "/ist"].some(prefix => path.startsWith(prefix));
  if (path === "/ist" || path === "/ist/") {
    page = <MySketchbookViewer onNavigate={navigate} />;
  } else if (path === "/me/sketchbook") {
    page = <MySketchbookPage onNavigate={navigate} />;
  } else if (path === "/draw") {
    const params = new URLSearchParams(window.location.search);
    const event = getCommunityEvent(params.get("event"));
    const prompt = params.get("prompt") || "";
    // "Draw my own" for a calendar event (/draw?event=valentines-day): a private canvas
    // with the day's idea. Community invitations keep their own ids (never a series id).
    const rawEvent = params.get("event") || "";
    const calendarId = !event && rawEvent.length <= 40 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(rawEvent) ? rawEvent : "";
    if (calendarId) {
      page = <CalendarPromptStudio Studio={StudioApp} eventId={calendarId} />;
    } else if (params.has("idea") || (!event && prompt.trim())) {
      page = <PrivatePromptStudio Studio={StudioApp} idea={params.get("idea")} prompt={prompt} />;
    } else {
      // /draw?advent=7: a private canvas with that advent page (the server serves it only once released).
      const adventDay = parseAdventDay(params.get("advent") || "");
      page = <StudioApp initialLocal initialEvent={event?.id || ""} initialPrompt={event?.prompt || ""}
        initialSheet={posterSheetId(params.get("sheet")) || (adventDay ? adventSheetId(adventDay) : "")} />;
    }
  } else if (path.startsWith("/studio") && !path.startsWith("/studios")) {
    const prompt = (new URLSearchParams(window.location.search).get("prompt") || "").slice(0, 180);
    page = <StudioApp key="room-MAIN" initialPrompt={prompt} />;
  } else if ((path.startsWith("/join/") || path.startsWith("/live/")) && isClosedRoom((path.split("/")[2] || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))) {
    page = <MovedTo to="/rooms" />;
  } else if (path.startsWith("/join")) {
    const code = (path.split("/")[2] || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "MAIN";
    // A new room must get a fresh canvas, socket, and undo history.
    const sketchbookPage = window.history.state?.sketchbookPage;
    page = <StudioApp key={`room-${code}`} initialJoinCode={code} initialColoring={new URLSearchParams(window.location.search).get("color") === "1"}
      initialBookOutline={window.history.state?.bookOutline} initialMakePage={window.history.state?.makePage === true}
      initialAdventDay={parseAdventDay(String(window.history.state?.adventDay ?? "")) || null}
      initialSketchbookPage={SKETCHBOOK_PAGE_ID.test(sketchbookPage || "") ? sketchbookPage : undefined} />;
  } else if (path.startsWith("/watch")) {
    // The admin glass-room. Not a drawing route: no studio bundle, no canvas
    // tools, the watch view is read-only by construction.
    const code = adminRoomCode(path.split("/")[2]);
    page = <RoomWatch key={`watch-${code}`} roomCode={code} onNavigate={navigate} />;
  } else if (path.startsWith("/live")) {
    // The public read-only watch page: a shareable window into one public room's
    // mural. Not a drawing route either, it renders the spectator socket client
    // and nothing that can send, so no studio bundle is pulled in.
    const code = (path.split("/")[2] || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "MAIN";
    page = <PublicWatch key={`live-${code}`} roomCode={code} onNavigate={navigate} />;
  } else if (path.startsWith("/admin")) {
    // Three consoles, three pages: the original overview (/admin), the room
    // radar (/admin/rooms) and the user + gallery inspectors. Each is its own
    // lazy chunk so a moderator only pays for the page they open.
    if (path === "/admin/events") {
      page = <AdminEvents onNavigate={navigate} />;
    } else if (path === "/admin/curator") {
      page = <AdminCurator onNavigate={navigate} />;
    } else if (path.startsWith("/admin/rooms")) {
      page = <RoomRadar onNavigate={navigate} />;
    } else if (path.startsWith("/admin/users")) {
      page = <AdminUsers onNavigate={navigate} />;
    } else if (path.startsWith("/admin/gallery")) {
      page = <AdminGallery onNavigate={navigate} />;
    } else {
      page = <LiveAdmin onNavigate={navigate} />;
    }
  } else if (path.startsWith("/safety")) {
    page = <SafetyPage onNavigate={navigate} />;
  } else if (path.startsWith("/parents")) {
    page = <ParentsPage onNavigate={navigate} />;
  } else if (path === "/coloring-book") {
    page = <ColoringBookPage onNavigate={navigate} />;
  } else if (path === "/credits") {
    page = <CreditsPage onNavigate={navigate} />;
  } else if (giftPath && (giftConfig.loading || giftConfig.gifts)) {
    page = giftConfig.loading
      ? <main className="route-status" role="status" aria-live="polite"><h1>Opening Drawesome…</h1><p>One moment while this page loads.</p></main>
      : <GiftPages path={path} config={giftConfig.config} onNavigate={navigate} />;
  } else if (path === "/jam-pass" || path.startsWith("/family")) {
    page = <FamilyPage onNavigate={navigate} />;
  } else if (path.startsWith("/faq")) {
    page = <FaqPage onNavigate={navigate} />;
  } else if (path.startsWith("/about")) {
    page = <AboutPage onNavigate={navigate} />;
  } else if (path.startsWith("/privacy")) {
    page = <PrivacyPage onNavigate={navigate} />;
  } else if (path === "/contact" || path === "/contact/") {
    page = <ContactPage onNavigate={navigate} />;
  } else if (path.startsWith("/signup")) {
    page = <SignupPage onNavigate={navigate} />;
  } else if (path === "/me") {
    page = <MyStudioPage onNavigate={navigate} />;
  } else if (path === "/messages") {
    page = <MessagesPage onNavigate={navigate} />;
  } else if (path === "/inbox") {
    page = <InboxPage onNavigate={navigate} />;
  } else if (path === "/friends") {
    page = <FriendsPage onNavigate={navigate} />;
  } else if (path.startsWith("/rooms")) {
    page = <RoomFinderPage onNavigate={navigate} />;
  } else if (path === "/studios") {
    page = <ArtistGalleryRoute onNavigate={navigate} />;
  } else if (path.startsWith("/gallery")) {
    page = <DiscoveryPage onNavigate={navigate} />;
  } else if (path === "/events") {
    page = <EventsPage onNavigate={navigate} />;
  } else if (path.startsWith("/events/")) {
    // Community invitations keep their own pages; every other id is a calendar event.
    const eventId = path.split("/")[2] || "";
    page = getCommunityEvent(eventId)
      ? <CommunityEventPage onNavigate={navigate} eventId={eventId} />
      : <CalendarEventPage onNavigate={navigate} eventId={eventId} />;
  } else if (path.startsWith("/plan/")) {
    // A member's planned event: reachable only by its link (never listed or indexed).
    const id = (path.split("/")[2] || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 22);
    page = <PlannedEventPage key={`plan-${id}`} planId={id} onNavigate={navigate} />;
  } else if (path.startsWith("/wall")) {
    page = <WallPage onNavigate={navigate} initialPostId={(path.split("/")[2] || "").slice(0, 64)} />;
  } else if (path === "/sketchbook" || path === "/sketchbook/") {
    // The old own-sketchbook start page: an owner's October sketchbook is in My studio now.
    page = <MovedTo to="/me" />;
  } else if (path.startsWith("/sketchbook/invite/")) {
    // Invitation acceptance: the token rides the URL (its only client-side
    // home besides the owner's one-time mint view).
    const token = decodeURIComponent(path.split("/")[3] || "").slice(0, 96);
    page = <SketchbookInvitePage token={token} onNavigate={navigate} />;
  } else if (path.startsWith("/sketchbook/")) {
    // The public book reader, anyone may flip through; drawing stays ACL'd.
    const id = (path.split("/")[2] || "").replace(/[^a-z0-9_]/gi, "").slice(0, 24);
    page = <SketchbookPage key={`skb-${id}`} bookId={id} onNavigate={navigate} />;
  } else if (/^\/inktober(?:\/|$)/i.test(path)) {
    page = <MovedTo to="/gallery" />;
  } else if (path.startsWith("/planet") || path.startsWith("/paintjar")) {
    // /paintjar is the old name; both land on the Painted Planet.
    page = <PlanetPage onNavigate={navigate} />;
  } else if (path.startsWith("/play/messy-bots")) {
    // "Play Messy Bots": one button that opens a fresh private room for a game.
    page = <MessyBotsStartPage onNavigate={navigate} />;
  } else if (path === "/news" || path === "/news/") {
    page = <NewsPage onNavigate={navigate} />;
  } else if (path === "/advent" || path === "/advent/" || /^\/advent\/[^/]+\/?$/.test(path)) {
    // Never startsWith("/advent"): that would catch /adventure.
    page = <AdventPage onNavigate={navigate} day={path.split("/")[2] || ""} />;
  } else if (path.startsWith("/print/sheet/")) {
    // One coloring page laid out for printing (the sheet picker's Print button).
    let sheetId = "";
    try { sheetId = decodeURIComponent(path.split("/")[3] || "").slice(0, 130); } catch { sheetId = ""; }
    page = <PrintSheetPage sheetId={sheetId} />;
  } else {
    page = <HomePage onNavigate={navigate} />;
  }

  return (
    <>
    <RouteErrorBoundary key={locKey}>
      <Suspense fallback={(
        <main className="route-status route-status--loader">
          <Loader size="lg" label={drawing ? "Opening your canvas…" : "Opening Drawesome…"} />
          <p>One moment while this page loads.</p>
          <a href="/">Back to Drawesome</a>
        </main>
      )}>
        {pageInk ? <PageInkWorkspace>{page}</PageInkWorkspace> : page}
      </Suspense>
    </RouteErrorBoundary>
    <QuietBoundary><SeasonEffects path={path} /></QuietBoundary>
    </>
  );
}
