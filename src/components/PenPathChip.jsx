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
// On a cramped phone band the studio sets data-fit="row" on the root before
// measuring it, and the CSS draws Cancel / Put back as ✕ / ↩ and Done
// without its tick, so the chip fits a gap of the bottom chrome row (penEdit
// placeChip's rowDock; 111 px wide, for the 116 px a 360 px phone leaves).
export default function PenPathChip({ chipRef, ui, mac, onDone, onCancel, onPutBack, onKind, onDelete }) {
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
  const chosen = ui.chosenKind != null;
  const canInk = ui.count >= 2;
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
          <>
            <span className="pen-chip-seg" role="group" aria-label="Point">
              <button
                type="button"
                aria-pressed={ui.chosenKind === "corner"}
                onClick={press(() => onKind("corner"))}
                title={`Sharp corner (${alt}-click a point)`}
              >
                Sharp
              </button>
              <button
                type="button"
                aria-pressed={ui.chosenKind === "smooth"}
                onClick={press(() => onKind("smooth"))}
                title={`Smooth curve (${alt}-click a point)`}
              >
                Smooth
              </button>
            </span>
            <button type="button" className="pen-chip-icon" onClick={press(onDelete)} aria-label="Delete point" title="Delete point (Delete)">
              🗑
            </button>
            <span className="pen-chip-sep" aria-hidden="true" />
          </>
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
    <div ref={chipRef} className="pen-chip" role="group" aria-label="Pen path" aria-busy={ui.inking ? "true" : undefined} data-where="">
      {body}
    </div>
  );
}
