// Top navigation shared by the homepage, the gallery and the supporting site pages.
//
// Mobile/tablet first. Two things always sit in the bar: the brand and the
// two actions people actually come for (Sign in, Draw now). Everything else
// lives behind ONE menu button below 900px (a full-width sheet with grouped,
// thumb-sized links) and, from 900px up, becomes an inline row: the two
// primary destinations plus two small dropdowns ("Explore", "For parents").
//
// Links are real <a href> anchors so crawlers can walk the site graph and
// users can middle-click/ctrl-click into new tabs; a plain left-click is
// intercepted and routed through the SPA's pushState navigation instead.
// Styles: src/site-nav.css (loaded last from main.jsx).

import { useCallback, useEffect, useId, useRef, useState } from "react";
import BrandMark from "./BrandMark";
import { NavInkMark } from "./NavDoodles";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { useUnreadMessages } from "../hooks/useUnreadMessages";
import { useInboxCount } from "../hooks/useInboxCount";
import { useSeasonNavLink } from "../hooks/useSeason";
import "../seasonal.css";

// Always-visible destinations (top level at desktop, first rows in the sheet).
const PRIMARY = [
  { href: "/friends", label: "Friends" },
  { href: "/gallery", label: "Gallery" },
  { href: "/jam-pass", label: "Jam Pass" },
];

// Grouped destinations: dropdowns at desktop, headed sections in the sheet.
const GROUPS = [
  {
    id: "explore",
    label: "Explore",
    links: [
      { href: "/rooms", label: "Live rooms" },
      { href: "/events", label: "Events calendar" },
      { href: "/studios", label: "Artist studios" },
      { href: "/wall", label: "The Wall" },
      { href: "/inktober", label: "Inktober" },
      { href: "/planet", label: "Painted Planet" },
      { href: "/news", label: "What's new" },
    ],
  },
  {
    id: "parents",
    label: "For parents",
    links: [
      { href: "/parents", label: "Parent & teacher guide" },
      { href: "/safety", label: "Room safety" },
      { href: "/faq", label: "Common questions" },
      { href: "/privacy", label: "Privacy" },
    ],
  },
];

const ADVENT_LINK = { href: "/advent", label: "Advent calendar" };
// After the season (from local Dec 31) the advent archive stays one link away.
const HOLIDAYS_LINK = { href: "/advent", label: "Holidays 2026" };

// Explore with the season's link: "Advent calendar" first while the season is on;
// "Holidays 2026" after Inktober (the other past event) once it is over.
function withSeasonLink(groups, which) {
  if (!which) return groups;
  return groups.map((group) => {
    if (group.id !== "explore") return group;
    if (which === "advent") return { ...group, links: [ADVENT_LINK, ...group.links] };
    const at = group.links.findIndex((link) => link.href === "/inktober") + 1 || group.links.length;
    return { ...group, links: [...group.links.slice(0, at), HOLIDAYS_LINK, ...group.links.slice(at)] };
  });
}

// The sheet is used below this width; keep in sync with site-nav.css.
const DESKTOP_QUERY = "(min-width: 900px)";

export default function SiteNav({ onNavigate, current }) {
  // The winter season adds the advent calendar first under Explore, by this visitor's own
  // date (or the admin override on <html>), re-checked every 30 s so a page left open
  // across local midnight on December 31 swaps it for "Holidays 2026" without a reload.
  // From December 31 the nav is exactly as before plus that one link.
  const seasonLink = useSeasonNavLink();
  const groups = withSeasonLink(GROUPS, seasonLink);
  const [session, setSession] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false); // the mobile/tablet sheet
  const [openGroup, setOpenGroup] = useState(null); // a desktop dropdown id
  const headerRef = useRef(null);
  const toggleRef = useRef(null);
  const menuId = useId();

  const closeAll = useCallback(() => {
    setMenuOpen(false);
    setOpenGroup(null);
  }, []);

  useEffect(() => {
    if (!menuOpen && !openGroup) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      // Hand focus back to whatever opened the layer.
      const groupBtn = openGroup ? headerRef.current?.querySelector(`[data-group="${openGroup}"] .sn-group-btn`) : null;
      closeAll();
      (groupBtn || toggleRef.current)?.focus();
    };
    const onOutside = (event) => {
      if (!headerRef.current?.contains(event.target)) closeAll();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onOutside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onOutside);
    };
  }, [menuOpen, openGroup, closeAll]);

  // Crossing the breakpoint (rotating a tablet, resizing) must not strand an
  // open sheet or dropdown in the other layout.
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_QUERY);
    const onChange = () => closeAll();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [closeAll]);

  // While the sheet is open the page behind it must not scroll under a thumb.
  useEffect(() => {
    if (!menuOpen) return undefined;
    document.documentElement.classList.add("sn-lock");
    return () => document.documentElement.classList.remove("sn-lock");
  }, [menuOpen]);

  useEffect(() => {
    let active = true;
    getSession().then((value) => active && setSession(value));
    const unsubscribe = onAuthStateChange((value) => active && setSession(value));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // The account inbox (chat spec 2.6): an Inbox tile with the unread badge where
  // Messages sits, when the server has the inbox on. Its count already includes
  // friend requests and unread friend messages. Until it answers "off" the
  // friend-messages poller is not started, so the two never poll at once; with the
  // inbox off, friend messages keep today's Messages tile and badge (never in
  // builds without accounts).
  const inboxCount = useInboxCount(session);
  const inboxOn = inboxCount.state === "on";
  const inbox = useUnreadMessages(inboxCount.state === "off" ? session : null);
  const unread = inboxOn ? inboxCount.count : inbox.enabled && !inbox.off ? inbox.count : 0;
  const badge = unread > 0 ? <span className="sn-badge" aria-hidden="true">{unread > 9 ? "9+" : unread}</span> : null;
  const tile = inboxOn ? { href: "/inbox", label: "Inbox", aria: `Inbox, ${unread} new` }
    : inbox.enabled ? { href: "/messages", label: "Messages", aria: `Messages, ${unread} unread` } : null;

  const follow = (event, href) => {
    // Let the browser handle new-tab/download clicks; SPA-route the rest.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    closeAll();
    onNavigate(href);
  };

  const renderLink = (link, kind = "underline") => (
    <a
      key={link.href}
      href={link.href}
      data-nav-ink
      className={`sn-link${current === link.href ? " is-current" : ""}`}
      aria-current={current === link.href ? "page" : undefined}
      onClick={(e) => follow(e, link.href)}
    >
      {link.label}
      <NavInkMark kind={kind} />
    </a>
  );

  return (
    <>
      <header
        className={`site-nav public-nav${menuOpen ? " sn-open" : ""}`}
        ref={headerRef}
        onBlur={(event) => {
          // Tabbing out of an open dropdown closes it (mouse users have the
          // outside-click handler above).
          if (openGroup && !event.currentTarget.contains(event.relatedTarget)) setOpenGroup(null);
        }}
      >
        <a href="/" data-nav-ink aria-current={current === "/" ? "page" : undefined} className="site-brand" onClick={(e) => follow(e, "/")} aria-label="Drawesome home">
          <BrandMark />
          <NavInkMark kind="underline" />
        </a>

        <nav id={menuId} className={`sn-menu${menuOpen ? " is-open" : ""}`} aria-label="Site navigation">
          <div className={`sn-primary${tile ? " has-messages" : ""}`}>
            {PRIMARY.map((link) => renderLink(link, "oval"))}
            {tile ? (
              <a
                href={tile.href}
                data-nav-ink
                className={`sn-link sn-messages${current === tile.href ? " is-current" : ""}`}
                aria-current={current === tile.href ? "page" : undefined}
                aria-label={unread > 0 ? tile.aria : undefined}
                onClick={(e) => follow(e, tile.href)}
              >
                {tile.label}
                {badge}
                <NavInkMark kind="oval" />
              </a>
            ) : null}
          </div>

          {groups.map((group) => {
            const isOpen = openGroup === group.id;
            const hasCurrent = group.links.some((link) => link.href === current);
            const popId = `${menuId}-${group.id}`;
            return (
              <div key={group.id} className={`sn-group${isOpen ? " is-open" : ""}`} data-group={group.id}>
                {/* Desktop: a disclosure button. Sheet: a static section heading
                    (the button is hidden and the links are always shown). */}
                <button
                  type="button"
                  className={`sn-group-btn${hasCurrent ? " is-current" : ""}`}
                  aria-expanded={isOpen}
                  data-nav-ink
                  aria-controls={popId}
                  onClick={() => setOpenGroup(isOpen ? null : group.id)}
                >
                  {group.label}
                  <NavInkMark kind="underline" />
                </button>
                <p className="sn-group-title">{group.label}</p>
                <div id={popId} className="sn-pop">
                  {group.links.map((link) => renderLink(link))}
                </div>
              </div>
            );
          })}

          {/* Sheet-only: the bar already carries Sign in / My account. */}
          {!session && isCloudConfigured ? (
            <a href="/signup" data-nav-ink className="sn-save" onClick={(e) => follow(e, "/signup")}>
              Save my art, free account
              <NavInkMark kind="underline" />
            </a>
          ) : null}
        </nav>

        <div className="site-nav-actions">
          {/* Auth entry right beside the Draw now CTA, visible on mobile too.
              Signed in → "My studio" (plan, boards, saved art, invites); signed out → one clear
              "Sign in" (never both, and hidden entirely when cloud accounts
              aren't configured, the app stays anonymous-first). */}
          {session ? (
            <a href="/me" data-nav-ink aria-current={current === "/me" ? "page" : undefined} className="site-nav-account-cta" onClick={(event) => follow(event, "/me")}
              aria-label={unread > 0 ? `My studio, ${unread} ${inboxOn ? "new in your inbox" : "unread messages"}` : undefined}>
              My studio
              {badge}
              <NavInkMark kind="oval" />
            </a>
          ) : isCloudConfigured ? (
            <a href="/signup?mode=login" data-nav-ink aria-current={current === "/signup" ? "page" : undefined} className="site-nav-signin" onClick={(event) => follow(event, "/signup?mode=login")}>
              Sign in
              <NavInkMark kind="oval" />
            </a>
          ) : null}
          {/* Start on a local canvas. Shared rooms remain a separate choice. */}
          <a href="/draw" data-nav-ink className="site-nav-paint primary-action" onClick={(event) => follow(event, "/draw")}>
            <span className="site-nav-paint-dot" aria-hidden="true" />
            Draw now
            <NavInkMark kind="rays" />
          </a>
          <button
            ref={toggleRef}
            data-nav-ink
            type="button"
            className="site-nav-toggle"
            onClick={() => {
              setOpenGroup(null);
              setMenuOpen((open) => !open);
            }}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            aria-controls={menuId}
          >
            <svg className="sn-burger" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
              <path d={menuOpen ? "M6 6l12 12M18 6L6 18" : "M4 7h16M4 12h16M4 17h16"} />
            </svg>
            <NavInkMark kind="oval" />
          </button>
        </div>
      </header>
      {/* Dims the page behind the sheet; taps on it close the sheet through the
          document-level outside-pointer handler. */}
      <div className={`sn-scrim${menuOpen ? " is-on" : ""}`} aria-hidden="true" />
    </>
  );
}
