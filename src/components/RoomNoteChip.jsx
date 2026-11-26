import { useState } from "react";

// A note floating over the top of the canvas: the room's prompt, or the private-room
// notice. On phones and touch screens the words wrap (two or three lines, App.css)
// instead of running off both sides of the screen with the ✕; a tap on the words shows
// all of them, and a second tap folds them again. `stacked` sits the note in the row
// under the prompt chip, so the private-room notice never hides a planned event's theme.
//
// The words are a real <button> (styled as text), so the studio's Tab shortcut, which
// leaves buttons alone, moves on to the ✕ and past it instead of opening the tools.
// Space on either button presses it rather than also switching on the hand tool: the
// key stops here, before the studio's window-level Space-to-pan listener. A mouse or
// touch press on the words does not take focus from the canvas, so Space still pans
// after reading the whole prompt.
const keepSpaceHere = (event) => {
  if (event.key === " " || event.code === "Space") event.stopPropagation();
};

export default function RoomNoteChip({ children, onDismiss, dismissLabel = "Dismiss", stacked = false, style }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={`room-prompt-chip${open ? " is-open" : ""}${stacked ? " is-stacked" : ""}`}
      role="note"
      data-pen-avoid=""
      style={style}
    >
      <button
        type="button"
        className="room-note-words"
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={keepSpaceHere}
      >
        <span>{children}</span>
      </button>
      <button type="button" onClick={onDismiss} onKeyDown={keepSpaceHere} aria-label={dismissLabel}>
        ✕
      </button>
    </div>
  );
}
