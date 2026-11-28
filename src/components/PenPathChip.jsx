import "./pen-path.css";

// The pen path's Done / Cancel chip, beside the path. `ui` is the studio's
// penUi: { count, chosenKind, reEdit, inking, ... }. It renders nothing until
// the path has a point. The studio's guide loop positions it (writes
// style.transform and data-where, and adds "is-settling" for 300 ms after
// each move; the studio's measure adds it too, in the same commit, whenever
// the chip's buttons or size change); this component never positions itself,
// and keeps its class name fixed so a re-render never drops "is-settling".
//
//   none chosen   Cancel · ✓ Done              (Done disabled under 2 points)
//   one chosen    Sharp | Smooth · 🗑 · ✕ · ✓ Done
//   reopened line Put back instead of Cancel, ↩ instead of ✕
//   inking        one disabled "Inking…"
// On the phone tier the studio docks it, in every state, in one fixed place
// in the bottom chrome row (penEdit phoneDock); Done always reads "✓ Done".
// On phones up to 430 px wide Sharp and Smooth are icon buttons (their names
// stay "Sharp" and "Smooth"). While points the person put in that row leave
// the chosen-point chip no room there, the studio splits it (data-split):
// ✕ and ✓ Done stay together in the row, and Sharp, Smooth and the bin move
// to the point tray (`trayRef`, a second pill) over the quick bar's left
// end, clear of its Chat and Undo, so nothing that inks or throws the path
// away is ever over a quick-bar button. The tray is rendered with a point
// chosen on a path of 2+ points and shown only while the studio places it
// (data-where="bar").
const SHARP_ICON = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="miter" strokeLinecap="round">
    <path d="M4 19 12 7l8 12" />
    <rect x="9.5" y="4.5" width="5" height="5" fill="currentColor" stroke="none" />
  </svg>
);
const SMOOTH_ICON = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M4 19C6 9 9 7.5 12 7.5S18 9 20 19" />
    <circle cx="12" cy="7.5" r="2.6" fill="currentColor" stroke="none" />
  </svg>
);

export default function PenPathChip({ chipRef, trayRef, ui, mac, onDone, onCancel, onPutBack, onKind, onDelete }) {
  if (!ui.count) {
    return null;
  }
  // A pointer click hands the keyboard back to the path (Enter, Esc, the
  // arrows); a keyboard press keeps focus on the button.
  const press = (action) => (event) => {
    if (event.detail > 0) {
      event.currentTarget.blur();
    }
    action();
  };
  const alt = mac ? "Option" : "Alt";
  const chosen = ui.chosenKind != null && !ui.inking;
  const canInk = ui.count >= 2;
  // Sharp | Smooth and the bin: in the chip, and in the point tray.
  const pointButtons = () => (
    <>
      <span className="pen-chip-seg" role="group" aria-label="Point">
        <button
          type="button"
          className="pen-chip-kind"
          aria-pressed={ui.chosenKind === "corner"}
          aria-label="Sharp"
          onClick={press(() => onKind("corner"))}
          title={`Sharp corner (${alt}-click a point)`}
        >
          <span className="pen-chip-glyph" aria-hidden="true">{SHARP_ICON}</span>
          <span className="pen-chip-word">Sharp</span>
        </button>
        <button
          type="button"
          className="pen-chip-kind"
          aria-pressed={ui.chosenKind === "smooth"}
          aria-label="Smooth"
          onClick={press(() => onKind("smooth"))}
          title={`Smooth curve (${alt}-click a point)`}
        >
          <span className="pen-chip-glyph" aria-hidden="true">{SMOOTH_ICON}</span>
          <span className="pen-chip-word">Smooth</span>
        </button>
      </span>
      <button type="button" className="pen-chip-icon pen-chip-del" onClick={press(onDelete)} aria-label="Delete point" title="Delete point (Delete)">
        🗑
      </button>
    </>
  );
  let body;
  if (ui.inking) {
    body = (
      <button type="button" disabled>
        Inking…
      </button>
    );
  } else {
    const leave = ui.reEdit
      ? chosen
        ? (
          <button type="button" className="pen-chip-icon" onClick={press(onPutBack)} aria-label="Put the line back" title="Put the line back as it was (Redo)">
            ↩
          </button>
        )
        : (
          <button type="button" className="pen-chip-leave is-putback" onClick={press(onPutBack)} aria-label="Put back the line" title="Put the line back as it was (Redo)">
            Put back
          </button>
        )
      : chosen
        ? (
          <button type="button" className="pen-chip-icon" onClick={press(onCancel)} aria-label="Cancel path" title="Throw this path away (Esc)">
            ✕
          </button>
        )
        : (
          <button type="button" className="pen-chip-leave" onClick={press(onCancel)} aria-label="Cancel path" title="Throw this path away (Esc)">
            Cancel
          </button>
        );
    body = (
      <>
        {chosen ? (
          <span className="pen-chip-edit">
            {pointButtons()}
            <span className="pen-chip-sep" aria-hidden="true" />
          </span>
        ) : null}
        {leave}
        <button
          type="button"
          className="pen-chip-done"
          disabled={!canInk}
          onClick={press(onDone)}
          title={canInk ? "Ink it with your brush (Enter or double-click)" : "Add one more point"}
        >
          <span className="pen-chip-tick">✓ </span>Done
        </button>
      </>
    );
  }
  return (
    <>
      <div ref={chipRef} className="pen-chip" role="group" aria-label="Pen path" aria-busy={ui.inking ? "true" : undefined} data-where="">
        {body}
      </div>
      {chosen && canInk ? (
        <div ref={trayRef} className="pen-chip-tray" role="group" aria-label="Pen path point" data-where="">
          {pointButtons()}
        </div>
      ) : null}
    </>
  );
}
