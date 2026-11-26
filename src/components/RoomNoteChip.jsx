import { useState } from "react";

// A note floating over the top of the canvas: the room's prompt, or the private-room
// notice. On phones and touch screens the words wrap (two or three lines, App.css)
// instead of running off both sides of the screen with the ✕; a tap on the words shows
// all of them, and a second tap folds them again. `stacked` sits the note in the row
// under the prompt chip, so the private-room notice never hides a planned event's theme.
export default function RoomNoteChip({ children, onDismiss, dismissLabel = "Dismiss", stacked = false, style }) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((value) => !value);
  return (
    <div
      className={`room-prompt-chip${open ? " is-open" : ""}${stacked ? " is-stacked" : ""}`}
      role="note"
      style={style}
    >
      <span
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        }}
      >
        {children}
      </span>
      <button type="button" onClick={onDismiss} aria-label={dismissLabel}>
        ✕
      </button>
    </div>
  );
}
