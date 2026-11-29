// The homepage advent banner (docs/specs/advent.md 6.1). Rendered first in the
// homepage <main>. It renders nothing outside the winter season (by this
// visitor's own date, or the admin override written onto <html>), so from
// December 31 the homepage DOM is exactly what it was before. One link, one tab
// stop; no fetch, so it is in the first paint and nothing shifts.
import { Fragment } from "react";
import useSeason from "../hooks/useSeason";
import { countdownLong, countdownPieces } from "../data/season";
import "./season-banner.css";

// "21 days 12 hrs 0 min until Christmas", wrapping only between whole units
// (never "0 / min"). Shared with the advent page's hero.
export function CountdownShort({ countdown }) {
  return countdownPieces(countdown).map((piece, i) => (
    <Fragment key={i}>{i ? " " : ""}<span className="season-nowrap">{piece}</span></Fragment>
  ));
}

function Countdown({ countdown }) {
  return (
    <time className="season-banner-count" dateTime="2026-12-25">
      <span aria-hidden="true"><CountdownShort countdown={countdown} /></span>
      <span className="season-visually-hidden">{countdownLong(countdown)}</span>
    </time>
  );
}

function MiniEasel() {
  return (
    <svg className="season-banner-easel" viewBox="0 0 120 132" width="64" height="70" aria-hidden="true" focusable="false">
      <path d="M30 128 58 8M90 128 62 8M60 10v118" fill="none" stroke="#9a6a3d" strokeWidth="6" strokeLinecap="round" />
      <rect x="8" y="82" width="104" height="8" rx="4" fill="#7c5230" />
      <g className="season-banner-gift">
        <rect x="15" y="22" width="90" height="60" rx="5" fill="#c8372d" />
        <path d="M15 34h90M15 50h90M15 66h90" stroke="#e8685e" strokeWidth="5" opacity=".7" />
        <path d="M53 22h14v60H53zM15 46h90v12H15z" fill="#e3b23c" />
        <path d="M60 24c-9-17-27-17-23-5 3 8 15 9 23 5Zm0 0c9-17 27-17 23-5-3 8-15 9-23 5Z" fill="#f0c95a" stroke="#b9862b" strokeWidth="2.5" />
        <circle cx="60" cy="24" r="5.5" fill="#b9862b" />
      </g>
    </svg>
  );
}

export default function SeasonBanner({ onNavigate }) {
  const { active, phase, countdown } = useSeason();
  if (!active) return null;
  const shown = phase === "archive" ? "after" : phase; // the override "on" from Dec 31 shows the after copy
  let line = null;
  let sub = null;
  let cta = "See the calendar";
  if (shown === "before") {
    line = <span className="season-banner-line">The first door opens December 1</span>;
    sub = countdown ? <Countdown countdown={countdown} /> : null;
  } else if (shown === "advent") {
    line = countdown ? <span className="season-banner-line"><Countdown countdown={countdown} /></span> : null;
    sub = <span className="season-banner-sub">A new coloring page behind a wrapped door every day.</span>;
    cta = "Open today’s door";
  } else if (shown === "christmas") {
    line = <span className="season-banner-line">Merry Christmas!</span>;
    sub = <span className="season-banner-sub">Door 25 is open: the big one.</span>;
    cta = "Open door 25"; // on the calendar, so they unwrap it themselves
  } else {
    line = <span className="season-banner-line">All 25 advent pages are open</span>;
    sub = <span className="season-banner-sub">Color them any time.</span>;
  }
  const go = (event) => {
    if (!onNavigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate("/advent");
  };
  return (
    <a className={`season-banner is-${shown}`} href="/advent" onClick={go}>
      <MiniEasel />
      <span className="season-banner-text">
        <span className="season-banner-kicker">Advent calendar</span>
        {line}
        {sub}
      </span>
      <span className="season-banner-cta">{cta} <span aria-hidden="true">→</span></span>
    </a>
  );
}
