import "./pen-path.css";

// The pen path tips, a dark pill at the bottom of the canvas. `stage` is the
// device's inputPrefs.penTips: 0 = three steps that tick themselves off
// (steps = { placed, curved, inked }), 1 = one line about editing, 2 =
// nothing. `gone` fades it out (after the first ink). The chip keeps clear of
// it (data-pen-avoid).
export default function PenPathHint({ stage, steps, touchUi, gone, onHide }) {
  if (stage !== 0 && stage !== 1) {
    return null;
  }
  const verb = touchUi ? "Tap" : "Click";
  const step = (done, n, text) => (
    <li className={done ? "is-done" : undefined}>
      <b aria-hidden="true">{done ? "✓" : n}</b>
      {text}
    </li>
  );
  return (
    <div className={gone ? "pen-hint is-gone" : "pen-hint"} role="status" data-pen-avoid="">
      {stage === 0 ? (
        <ol>
          {step(steps.placed, 1, `${verb} to add points`)}
          {step(steps.curved, 2, "Drag to curve")}
          {step(steps.inked, 3, "Done to ink it")}
        </ol>
      ) : (
        <p>
          {verb} a point to change it. {verb} the line to add one.
        </p>
      )}
      <button
        type="button"
        onClick={(event) => {
          // A pointer click hands the keyboard back to the path (Enter inks).
          if (event.detail > 0) {
            event.currentTarget.blur();
          }
          onHide();
        }}
        aria-label="Hide tips"
      >
        ✕
      </button>
    </div>
  );
}
