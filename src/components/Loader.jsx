// The Drawesome loader (docs/specs/sketchbook.md 10.7): the brand mark bobbing gently
// while a little pencil line draws itself underneath, and a label. CSS only, no timers;
// with prefers-reduced-motion it holds still. Used by the sketchbook pages and the
// router's loading screen; anything else that waits may use it too.
import "../loader.css";

export default function Loader({ label = "Loading…", size = "md", inline = false, className = "" }) {
  const classes = ["dw-loader", `dw-loader--${size === "sm" || size === "lg" ? size : "md"}`, inline ? "dw-loader--inline" : "", className]
    .filter(Boolean).join(" ");
  return (
    <div role="status" aria-live="polite" className={classes}>
      <span className="dw-loader-art" aria-hidden="true">
        <img src="/brand-mark.svg" alt="" className="dw-loader-mark" draggable="false" />
        <svg className="dw-loader-squiggle" viewBox="0 0 72 14" focusable="false">
          <path d="M3 8c6-6 10-6 14 0s8 6 13 0 9-6 13 0 8 6 13 0 8-5 13-1" pathLength="100" />
        </svg>
      </span>
      {label ? <span className="dw-loader-label">{label}</span> : <span className="dw-loader-sr">Loading</span>}
    </div>
  );
}
