// /advent and /advent/<day>: the Drawesome Advent Calendar (docs/specs/advent.md
// 6.2-6.4). 25 wrapped canvases on easels, one per day from December 1 to 25.
//
// Two clocks: a door opens on the visitor's own LOCAL date, but only once the
// server says the day is released (the server never sends a day's words or
// picture before Dec N 00:00 in UTC+14). The doors are drawn from the local
// date alone, so they appear at once and nothing shifts when the data arrives.
//
// Everything here works signed out and without accounts: the calendar, the day
// page, print, download and "Color it" on your own. The room choices ask for
// sign-in only where the site has accounts, exactly as the studio does.
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import AdventDoor from "./AdventDoor";
import PrintSheet from "./PrintSheet";
import { printWhenDecoded } from "../utils/printSheet";
import { ADVENT_DAYS, daysUntil, localDoorPhase, localParts, parseAdventDay } from "../data/advent";
import { christmasCountdown, countdownLong, isArchive, readSeasonOverride, seasonActive, seasonPhase } from "../data/season";
import { CountdownShort } from "./SeasonBanner";
import { markDoorOpened, openedDoors } from "../utils/adventLocal";
import { getSession, isCloudConfigured } from "../utils/auth";
import { createInviteCode } from "../utils/social";
import "./advent.css";

// The site ad (docs/ADS_SETUP.md). A first look at the build's AdSense ids
// (src/utils/adConfig.js checks them properly): without them this is false at
// build time, and no ad code or ad question is ever fetched on these pages.
const ADS_BUILD = Boolean(import.meta.env.VITE_ADSENSE_CLIENT && import.meta.env.VITE_ADSENSE_SLOT_SITE);
const ADS_WAIT_MS = 1500;
const loadAds = () => import("./adventAds");
const AdventAdUnit = lazy(() => loadAds().then((module) => ({ default: module.AdventAdUnit })));
// The last answer in this tab: a hint for whether a day page holds the ad's space while it unwraps.
let lastAdsAnswer;

// undefined while asking (at most ADS_WAIT_MS), then whether this visitor may see
// the ad (GET /api/ads/eligibility). Settles once: a late "yes" never adds an ad
// to a page already on screen.
function useAdsAllowed() {
  const [allowed, setAllowed] = useState(ADS_BUILD ? undefined : false);
  useEffect(() => {
    if (!ADS_BUILD) return undefined;
    let live = true;
    const settle = (value) => {
      lastAdsAnswer = value;
      if (live) setAllowed((current) => (current === undefined ? value : current));
    };
    const timer = window.setTimeout(() => settle(false), ADS_WAIT_MS);
    loadAds().then((module) => module.siteAdsAllowed()).then((value) => settle(value === true), () => settle(false));
    return () => { live = false; window.clearTimeout(timer); };
  }, []);
  return allowed;
}

const DAYS = Array.from({ length: ADVENT_DAYS }, (_, i) => i + 1);
const pad2 = (n) => String(n).padStart(2, "0");
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function opensIn(n) {
  return n === 1 ? "tomorrow" : `in ${n} days`;
}

// A door this visitor's date has reached that the server has not released yet.
function anyDoorWaiting(doc, parts) {
  return (doc?.days || []).some((d) => !d.released && localDoorPhase(d.day, parts) !== "locked");
}

// The calendar's data: one GET /api/advent, refetched (no-store) while a door
// waits for the server (a device clock running ahead), per D2. The first GET may
// come from the browser's 60 s cache, so if that copy already leaves a door
// waiting (a reload just after midnight in UTC+14), it asks the server once more
// at once, past the cache.
function useAdventData() {
  const [doc, setDoc] = useState(null);
  const [status, setStatus] = useState("loading");
  const load = useCallback(async function loadDoc(fresh = false) {
    try {
      const res = await fetch("/api/advent", fresh ? { cache: "no-store" } : undefined);
      if (!res.ok) throw new Error("load_failed");
      const body = await res.json();
      if (!Array.isArray(body?.days)) throw new Error("bad_doc");
      setDoc(body);
      setStatus("ready");
      if (!fresh && anyDoorWaiting(body, localParts())) loadDoc(true);
    } catch {
      setStatus((current) => (current === "ready" ? "ready" : "error"));
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  return { doc, status, load, retry: () => { setStatus("loading"); load(true); } };
}

// D2: while a door waits for the server, refetch once after 60 s, then every 5 minutes.
function useWaitingRefetch(waiting, load) {
  useEffect(() => {
    if (!waiting) return undefined;
    let interval = 0;
    const first = window.setTimeout(() => {
      load(true);
      interval = window.setInterval(() => load(true), 5 * 60_000);
    }, 60_000);
    return () => { window.clearTimeout(first); window.clearInterval(interval); };
  }, [waiting, load]);
}

// The visitor's local date, re-read every 30 s and when the tab comes back.
function useLocalParts() {
  const [parts, setParts] = useState(() => localParts());
  useEffect(() => {
    const refresh = () => setParts((current) => {
      const next = localParts();
      return next.y === current.y && next.m === current.m && next.d === current.d ? current : next;
    });
    const timer = window.setInterval(refresh, 30_000);
    const onVisible = () => { if (document.visibilityState !== "hidden") refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  return parts;
}

function useCountdown() {
  const [countdown, setCountdown] = useState(() => christmasCountdown(new Date()));
  useEffect(() => {
    const timer = window.setInterval(() => setCountdown(christmasCountdown(new Date())), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return countdown;
}

function doorState(day, { parts, serverDay, opened, archive, loaded }) {
  if (archive) return "open";
  if (localDoorPhase(day, parts) === "locked") return "locked";
  if (loaded && serverDay && !serverDay.released) return "waiting";
  if (opened.has(day)) return "open";
  return "ready";
}

function doorLabel(day, state, { parts, serverDay, today }) {
  if (state === "locked") return `Day ${day}. Opens ${opensIn(daysUntil(day, parts))}.`;
  if (state === "waiting") return `Day ${day}. Opening soon.`;
  if (state === "ready") return today ? `Day ${day}, today. Ready to open!` : `Day ${day}. Ready to open!`;
  if (serverDay?.status === "ready") return `Day ${day}: ${serverDay.title}`;
  if (serverDay?.status === "coming_soon") return `Day ${day}. The page is still being painted.`;
  return `Day ${day}. Open the page.`;
}

// The bots' snow day (docs/specs/advent-snow.md): the box is reserved in the first
// paint (CSS height, the old hills as its background); the scene itself is a lazy
// chunk fetched after the page has loaded and gone idle, like the falling snow.
const SNOWFIELD_LABEL = "Pip, Fern, Momo and Zed the bots paint snowy pine trees and snow forts, throw snowballs and hang ornaments.";

function SnowfieldBox() {
  const box = useRef(null);
  const [Scene, setScene] = useState(null);
  useEffect(() => {
    let cancelled = false;
    let idle = 0;
    let timer = 0;
    const fetchScene = () => {
      import("./AdventSnowfield").then((module) => { if (!cancelled) setScene(() => module.default); }).catch(() => {});
    };
    // A second after load, then idle time: the page's own first moments come first.
    const whenIdle = () => {
      timer = window.setTimeout(() => {
        if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(fetchScene, { timeout: 2000 });
        else timer = window.setTimeout(fetchScene, 500);
      }, 1000);
    };
    if (document.readyState === "complete") whenIdle();
    else window.addEventListener("load", whenIdle, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("load", whenIdle);
      if (idle) window.cancelIdleCallback?.(idle);
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <div ref={box} className="advent-snowfield" role="img" aria-label={SNOWFIELD_LABEL}>
      {Scene ? <Scene boxRef={box} /> : null}
    </div>
  );
}

// The painterly filter and the paper sheen, defined once for every door.
function SharedDefs() {
  return (
    <svg className="adv-defs" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        <filter id="adv-rough" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.5" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        <radialGradient id="adv-sheen" cx="28%" cy="22%" r="85%">
          <stop offset="0" stopColor="#fff" stopOpacity=".32" />
          <stop offset=".55" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".22" />
        </radialGradient>
      </defs>
    </svg>
  );
}

// One site ad (docs/ADS_SETUP.md): below the doors, or below a ready day page,
// never between doors, at least 150 px from any door, Print, Download or Color
// it and 64 px from any other link or button (advent.css). Rendered only when
// the build has AdSense ids and the server said this visitor may see one. The
// box is reserved at its final size; it goes away for the rest of the page view
// if Google has no ad, the ad script is blocked, or something covers it.
const AD_GONE = new Set(["unfilled", "error", "covered"]);
function AdSpot({ where }) {
  const [state, setState] = useState("pending");
  const report = useCallback((next) => setState((current) => (AD_GONE.has(current) ? current : next)), []);
  if (AD_GONE.has(state)) return null;
  return (
    <aside className={`advent-ad is-${where}`} aria-label="Advertisements" data-ad-state={state}>
      <p className="advent-ad-label">Advertisements</p>
      <div className="advent-ad-box">
        <Suspense fallback={null}><AdventAdUnit onState={report} /></Suspense>
      </div>
    </aside>
  );
}

function Calendar({ onNavigate, doc, status, retry, load, parts, invalidDay, adsOk }) {
  const archive = isArchive(parts);
  const phase = seasonPhase(parts);
  const countdown = useCountdown();
  const [opened, setOpened] = useState(() => openedDoors());
  const [message, setMessage] = useState("");
  const [unwrapping, setUnwrapping] = useState(0);
  const [shaking, setShaking] = useState(0);
  // Decided when the calendar mounts, so the scene never appears under a visitor (spec 5.5).
  // It leaves with the season: at local midnight on December 31 the page's own clock (parts)
  // turns it into the archive, and the falling snow and its pause button go at that moment too.
  const [seasonOverride] = useState(readSeasonOverride);
  const [snowfieldAtMount] = useState(() => seasonActive(parts, seasonOverride));
  const snowfield = snowfieldAtMount && seasonActive(parts, seasonOverride);
  const loaded = status === "ready" && !!doc;
  const byDay = useMemo(() => new Map((doc?.days || []).map((d) => [d.day, d])), [doc]);
  const states = DAYS.map((day) => doorState(day, { parts, serverDay: byDay.get(day), opened, archive, loaded }));
  const anyWaiting = states.includes("waiting");
  const navTimer = useRef(0);
  const finishRef = useRef(null);

  useWaitingRefetch(anyWaiting, load);
  useEffect(() => () => window.clearTimeout(navTimer.current), []);

  const open = (day) => {
    if (unwrapping) return;
    setUnwrapping(day);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      markDoorOpened(day);
      setOpened(openedDoors());
      onNavigate(`/advent/${day}`, { adventFocus: true });
    };
    finishRef.current = finish;
    navTimer.current = window.setTimeout(finish, reducedMotion() ? 260 : 900);
  };
  const onAnimationEnd = (event, day) => {
    if (unwrapping !== day) return;
    if (event.animationName === "adv-paper-right-off" || event.animationName === "adv-fade-off") finishRef.current?.();
  };
  const press = (day, state) => {
    if (state === "ready") return open(day);
    if (state === "locked") {
      setMessage(`Day ${day} opens ${opensIn(daysUntil(day, parts))}. No peeking!`);
      setShaking(day);
      window.setTimeout(() => setShaking((current) => (current === day ? 0 : current)), 600);
    } else if (state === "waiting") {
      setMessage(`Day ${day} is opening soon. No peeking!`);
    }
  };

  const heading = archive ? "Advent Calendar 2026" : "The Drawesome Advent Calendar";
  const sub = archive
    ? "All 25 pages are open. Color, print or download any of them."
    : "A new coloring page every day from December 1 to 25. Open today’s door!";
  return (
    <>
      <header className={`advent-hero${snowfield ? " has-snowfield" : ""}`}>
        <div className="advent-hero-inner">
          <p className="advent-kicker">{archive ? "Holidays 2026 · Free coloring pages" : "Free coloring pages · No account needed"}</p>
          <h1>{heading}</h1>
          <p className="advent-lead">{sub}</p>
          {!archive && phase === "christmas" ? <p className="advent-count is-merry">Merry Christmas!</p> : null}
          {!archive && countdown && phase !== "after" ? (
            <p className="advent-count">
              <time dateTime="2026-12-25">
                <span aria-hidden="true"><CountdownShort countdown={countdown} /></span>
                <span className="season-visually-hidden">{countdownLong(countdown)}</span>
              </time>
            </p>
          ) : null}
        </div>
        {snowfield ? <SnowfieldBox /> : <div className="advent-hills" aria-hidden="true" />}
      </header>
      <section className="advent-wall" aria-labelledby="advent-doors-title">
        <h2 id="advent-doors-title" className="season-visually-hidden">The 25 doors</h2>
        {invalidDay ? <p className="advent-note" role="status">That door doesn’t exist. Pick one of the 25 below.</p> : null}
        {status === "error" ? (
          <div className="advent-error" role="alert">
            <p>The calendar couldn’t load. Check your connection and try again.</p>
            <button type="button" onClick={retry}>Try again</button>
          </div>
        ) : null}
        <ol className="advent-doors">
          {DAYS.map((day, index) => {
            const state = states[index];
            const serverDay = byDay.get(day);
            const today = localDoorPhase(day, parts) === "today" && !archive;
            const label = doorLabel(day, state, { parts, serverDay, today });
            const classes = ["adv-door", `is-${state}`, today ? "is-today" : "", day === 25 ? "is-big" : "", unwrapping === day ? "is-unwrapping" : "", shaking === day ? "is-shaking" : ""].filter(Boolean).join(" ");
            const left = daysUntil(day, parts);
            const art = state === "open"
              ? <AdventDoor day={day} open thumb={serverDay?.status === "ready" ? serverDay.images?.thumb : ""} comingSoon={serverDay?.status === "coming_soon"} />
              : <AdventDoor day={day} />;
            const caption = state === "locked" ? <span className="adv-caption adv-caption-days">{left === 1 ? "tomorrow" : `${left} days`}</span>
              : state === "waiting" ? <span className="adv-caption adv-caption-soon"><span aria-hidden="true">⏰</span> soon</span>
              : state === "ready" ? <span className="adv-caption adv-caption-ready">{today ? "Open me!" : "Unwrap"}</span>
              : <span className="adv-caption adv-caption-title">{serverDay?.status === "ready" ? serverDay.title : serverDay?.status === "coming_soon" ? "Painting…" : `Day ${day}`}</span>;
            return (
              <li key={day} className="adv-slot">
                {state === "open" ? (
                  <a className={classes} href={`/advent/${day}`} aria-label={label}
                    onClick={(event) => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      onNavigate(`/advent/${day}`, { adventFocus: true });
                    }}>
                    {art}{caption}
                  </a>
                ) : (
                  <button type="button" className={classes} aria-label={label} aria-disabled={state === "locked" || state === "waiting" ? "true" : undefined}
                    onClick={() => press(day, state)} onAnimationEnd={(event) => onAnimationEnd(event, day)}>
                    {today && state === "ready" ? <span className="adv-today" aria-hidden="true">Today</span> : null}
                    {art}{caption}
                    {unwrapping === day ? <span className="adv-sparkles" aria-hidden="true"><i /><i /><i /><i /><i /><i /></span> : null}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
        <p className="advent-live" role="status" aria-live="polite">{message}</p>
      </section>
      {adsOk === true ? <AdSpot where="grid" /> : null}
    </>
  );
}

// ---- Day view -------------------------------------------------------------------------------

function ColorChoices({ day, onNavigate }) {
  const [session, setSession] = useState(isCloudConfigured ? undefined : null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [needSignIn, setNeedSignIn] = useState(false);
  useEffect(() => {
    if (!isCloudConfigured) return undefined;
    let live = true;
    getSession().then((value) => { if (live) setSession(value || null); });
    return () => { live = false; };
  }, []);
  const signedIn = Boolean(session?.access_token);
  const roomsOpen = !isCloudConfigured || signedIn;
  const signInHref = `/signup?mode=login&return=/advent/${day}`;
  const go = (event, href) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(href);
  };
  const publicRoom = async () => {
    if (busy) return;
    setBusy(true);
    setNote("");
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(signedIn ? { Authorization: `Bearer ${session.access_token}` } : {}) },
        body: JSON.stringify({ audience: "kid_safe", title: `Advent day ${day}`, listed: true }),
      });
      if (res.status === 401) { setNeedSignIn(true); setBusy(false); return; }
      if (res.status === 429) { setNote("Too many new rooms just now. Try again in a minute."); setBusy(false); return; }
      const data = res.ok ? await res.json() : null;
      if (!data?.code) throw new Error("no_code");
      onNavigate(`/join/${data.code}?color=1`, { adventDay: day });
    } catch {
      setNote("The room couldn’t be made just now. Try again in a moment.");
      setBusy(false);
    }
  };
  return (
    <div className="advent-choices" id="advent-color-panel">
      <button type="button" className="advent-choice" onClick={() => onNavigate(`/draw?advent=${day}`)}>
        <span className="advent-choice-icon" aria-hidden="true">🖍️</span>
        <span><strong>On my own</strong><span>A private canvas on this device. No sign-up.</span></span>
      </button>
      {roomsOpen ? (
        <button type="button" className="advent-choice" onClick={() => onNavigate(`/join/${createInviteCode()}?color=1`, { adventDay: day })}>
          <span className="advent-choice-icon" aria-hidden="true">👫</span>
          <span><strong>With friends</strong><span>A private room. Invite friends with its code.</span></span>
        </button>
      ) : (
        <a className="advent-choice" href={signInHref} onClick={(event) => go(event, signInHref)}>
          <span className="advent-choice-icon" aria-hidden="true">👫</span>
          <span><strong>With friends</strong><span>Sign in to make a private room</span></span>
        </a>
      )}
      {needSignIn || (isCloudConfigured && session === null) ? (
        <a className="advent-choice" href={signInHref} onClick={(event) => go(event, signInHref)}>
          <span className="advent-choice-icon" aria-hidden="true">🌍</span>
          <span><strong>In a public room</strong><span>A grown-up signs in to host a public room</span></span>
        </a>
      ) : (
        <button type="button" className="advent-choice" onClick={publicRoom} disabled={busy} aria-busy={busy ? "true" : undefined}>
          <span className="advent-choice-icon" aria-hidden="true">🌍</span>
          <span><strong>In a public room</strong><span>{busy ? "Making the room…" : "A grown-up hosts a new public room. Anyone can join."}</span></span>
        </button>
      )}
      {note ? <p className="advent-choice-note" role="alert">{note}</p> : null}
    </div>
  );
}

function DayView({ day, onNavigate, doc, status, retry, load, parts, adsOk }) {
  const archive = isArchive(parts);
  const local = archive ? "past" : localDoorPhase(day, parts);
  const serverDay = doc?.days?.find((d) => d.day === day) || null;
  const [colorOpen, setColorOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const headingRef = useRef(null);
  const printImgRef = useRef(null);
  const ready = local !== "locked" && serverDay?.released && serverDay.status === "ready";
  const waiting = local !== "locked" && status === "ready" && serverDay && !serverDay.released;
  const comingSoon = local !== "locked" && serverDay?.released && serverDay.status === "coming_soon";
  const adsPending = adsOk === undefined;
  // Decided once per page view, so the held space never comes or goes while unwrapping.
  const [holdAdSpace] = useState(() => ADS_BUILD && lastAdsAnswer !== false);
  useWaitingRefetch(Boolean(waiting), load);

  useEffect(() => {
    document.title = ready ? `Day ${day}: ${serverDay.title} | Drawesome Advent Calendar` : "Advent Calendar | Drawesome";
  }, [ready, day, serverDay?.title]);
  useEffect(() => {
    if (window.history.state?.adventFocus) headingRef.current?.focus({ preventScroll: true });
  }, [ready, comingSoon, waiting, adsPending]);
  useEffect(() => { if (ready) markDoorOpened(day); }, [ready, day]);

  const print = async () => {
    if (printing) return;
    setPrinting(true);
    // The full page image for paper; on a slow line, the view image rather than nothing.
    await printWhenDecoded(printImgRef.current, serverDay?.images?.page, serverDay?.images?.view);
    setPrinting(false);
  };

  const back = (
    <a className="advent-back" href="/advent" onClick={(event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onNavigate("/advent");
    }}><span aria-hidden="true">←</span> Back to the calendar</a>
  );
  const dayLink = (n, rel) => (
    <a className={`advent-step advent-${rel}`} href={`/advent/${n}`} rel={rel} onClick={(event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onNavigate(`/advent/${n}`, { adventFocus: true });
    }}>{rel === "prev" ? <><span aria-hidden="true">←</span> Day {n}</> : <>Day {n} <span aria-hidden="true">→</span></>}</a>
  );

  if (local === "locked" || waiting) {
    const left = daysUntil(day, parts);
    return (
      <section className="advent-day is-locked">
        <div className="advent-day-door"><AdventDoor day={day} /></div>
        <div className="advent-day-panel">
          <h1 ref={headingRef} tabIndex={-1}>Day {day}</h1>
          <p className="advent-day-lead">{local === "locked" ? `Day ${day} opens ${opensIn(left)}. No peeking!` : "Opening soon."}</p>
          {back}
        </div>
      </section>
    );
  }
  if (status === "error" && !serverDay) {
    return (
      <section className="advent-day">
        <div className="advent-day-door"><AdventDoor day={day} /></div>
        <div className="advent-day-panel">
          <h1 ref={headingRef} tabIndex={-1}>Day {day}</h1>
          <div className="advent-error" role="alert">
            <p>This page couldn’t load. Check your connection and try again.</p>
            <button type="button" onClick={retry}>Try again</button>
          </div>
          {back}
        </div>
      </section>
    );
  }
  // A ready page waits for the ad answer too (at most ADS_WAIT_MS), so an ad box
  // never appears under a page already on screen. In a build with ads, the ad's
  // space is held while unwrapping (unless this tab already heard "no"), so the
  // page with its ad moves the footer exactly as far as the page alone does in a
  // build without ads.
  if (!serverDay || status === "loading" || (ready && adsPending)) {
    return (
      <>
        <section className="advent-day" aria-busy="true">
          <div className="advent-day-door"><AdventDoor day={day} /></div>
          <div className="advent-day-panel">
            <h1 ref={headingRef} tabIndex={-1}>Day {day}</h1>
            <p className="advent-day-lead" role="status">Unwrapping…</p>
            {back}
          </div>
        </section>
        {holdAdSpace ? <div className="advent-ad-reserve" aria-hidden="true" /> : null}
      </>
    );
  }
  const prev = day > 1 ? day - 1 : null;
  const next = day < ADVENT_DAYS && (archive || localDoorPhase(day + 1, parts) !== "locked") ? day + 1 : null;
  if (comingSoon || !ready) {
    return (
      <section className="advent-day is-coming">
        <div className="advent-day-door"><AdventDoor day={day} open comingSoon /></div>
        <div className="advent-day-panel">
          <p className="advent-day-kicker">Day {day}</p>
          <h1 ref={headingRef} tabIndex={-1}>{serverDay.title || `Day ${day}`}</h1>
          {serverDay.idea ? <p className="advent-day-idea">{serverDay.idea}</p> : null}
          <p className="advent-day-lead">This page is still being painted. Check back soon!</p>
          <nav className="advent-steps" aria-label="Other days">{prev ? dayLink(prev, "prev") : <span />}{next ? dayLink(next, "next") : null}</nav>
          {back}
        </div>
      </section>
    );
  }
  const { images, width, height, title, idea, styleLabel } = serverDay;
  return (
    <>
      <section className="advent-day is-ready">
        <figure className="advent-picture">
          <img src={images.view} srcSet={`${images.view} 960w, ${images.page} 1536w`} sizes="(max-width: 760px) calc(100vw - 32px), 720px"
            width={width} height={height} alt={`Coloring page: ${title}`} decoding="async" />
        </figure>
        <div className="advent-day-panel">
          <p className="advent-day-kicker">Day {day} · December {day}</p>
          <h1 ref={headingRef} tabIndex={-1}>{title}</h1>
          {styleLabel ? <p className="advent-chip">{styleLabel}</p> : null}
          <p className="advent-day-idea">{idea}</p>
          <div className="advent-actions">
            <button type="button" className="advent-primary" aria-expanded={colorOpen} aria-controls="advent-color-panel" onClick={() => setColorOpen((v) => !v)}>
              <span aria-hidden="true">🎨</span> Color it
            </button>
            {colorOpen ? <ColorChoices day={day} onNavigate={onNavigate} /> : null}
            <div className="advent-secondary">
              <button type="button" onClick={print} disabled={printing}><span aria-hidden="true">🖨️</span> {printing ? "Getting it ready…" : "Print"}</button>
              <a href={images.download} download={`drawesome-advent-2026-day-${pad2(day)}.png`}><span aria-hidden="true">⬇</span> Download PNG</a>
            </div>
          </div>
          <nav className="advent-steps" aria-label="Other days">{prev ? dayLink(prev, "prev") : <span />}{next ? dayLink(next, "next") : null}</nav>
          {back}
        </div>
        <PrintSheet src={images.view} footer={`drawesome.art · Advent calendar 2026 · Day ${day}: ${title}`} imgRef={printImgRef} />
      </section>
      {adsOk === true ? <AdSpot where="day" /> : null}
    </>
  );
}

export default function AdventPage({ onNavigate, day: dayText = "" }) {
  const day = dayText ? parseAdventDay(dayText) : null;
  const invalidDay = Boolean(dayText) && !day;
  const { doc, status, load, retry } = useAdventData();
  const parts = useLocalParts();
  // Asked at once, beside the calendar data; false at once in a build without AdSense ids.
  const adsOk = useAdsAllowed();
  const navigate = useCallback((path, state) => {
    if (onNavigate) onNavigate(path, state);
    else window.location.assign(path);
  }, [onNavigate]);
  useEffect(() => {
    if (!day) document.title = isArchive(parts) ? "Advent Calendar 2026 | Drawesome" : "Advent Coloring Calendar 2026: a free page every day | Drawesome";
  }, [day, parts]);

  return (
    <div className={`site-page advent-page${day ? " is-day" : ""}`}>
      <SiteNav onNavigate={onNavigate} current="/advent" />
      <SharedDefs />
      <main className="advent-main" id="main-content">
        {day
          ? <DayView day={day} onNavigate={navigate} doc={doc} status={status} retry={retry} load={load} parts={parts} adsOk={adsOk} />
          : <Calendar onNavigate={navigate} doc={doc} status={status} retry={retry} load={load} parts={parts} invalidDay={invalidDay} adsOk={adsOk} />}
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
