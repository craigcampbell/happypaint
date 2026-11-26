# Spec: a pen path you can edit, finish without Enter, and learn without a paragraph

Repository `/home/craig/Projects/happypaint-release-20260929`, HEAD `06b3cfe` (production `main`; the checkout is on
branch `bots-buddy-connect` at the same commit). `src/App.jsx` is 14,405 lines, `src/utils/penPath.js` 204 lines.
Every `path:line` below was opened at `06b3cfe` unless it says `wip/bugs:`.

**Build on `wip/bugs`** (tip `437487f`). It rewrites the same pointer handlers this feature edits (touch pinches,
`idleFinger`, the locked-layer check moved after gestures) and shifts `App.jsx` by +9 to +514 lines. Appendix B maps
every hunk anchor on `main` to its line on `wip/bugs`. `wip/gate` (`server/messageGate.js`) does not touch anything
here.

Evidence tags:

- **[read]** I read the cited lines.
- **[ran]** I executed it in `design-scratch/pen/` outside the repo (results in Appendix A). Nothing in the repo or
  under `/home/craig/Projects/happypaint` was changed.
- **[design]** New behavior this spec introduces.
- **[review]** Added or changed by the independent review (2026-11-26). The original is kept at
  `design-scratch/pen/review/pen.before-review.md`; the Review log at the end says what changed and why, and the
  review's probes and their output are in `design-scratch/pen/review/`.

Prototype files (all under
`/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/pen/`):
`penPath.next.js` (proposed sampler), `penEdit.js` (proposed editing model), `penGuide.js` (proposed guide
drawing), `proto/index.html` + `proto/controller.js` (the pointer state machine in a page), `tests/pen.test.mjs`,
`bench.mjs`, `golden.mjs`, `run-proto.mjs` (Playwright), `shots/`. Implementers may copy them; they are written in
the repo's style.

---

## 1. Summary and non-goals

### What ships

1. **Edit the path before it is inked** [design]. Drag any point. Drag its handles. A smooth point keeps its two
   handles in one line; a sharp point's handles move on their own. Switch a point between **Sharp** and **Smooth**
   from the chip (every tier) or with Alt/Option-click (desktop). Alt/Option-drag a handle to break it. A chosen
   sharp point shows two hollow pull-out knobs, so a finger can bend one side without any modifier key. Click or
   tap the line to add a point exactly on the curve. Choose a point and press Delete (or the chip's bin) to remove
   it. Arrow keys nudge the chosen point.
2. **Finish without Enter** [design]. A small **Done / Cancel** chip sits beside the path, keeps still while you
   add points and never sits where your next point is likely to go [review]. Double-click or double-tap finishes.
   Clicking the first point closes the shape and keeps it editable until Done. Enter and Esc still work. Inking
   runs in slices across animation frames, so a long path never freezes the page (6.6 A3) [review].
3. **Learn without a paragraph** [design]. A three-step hint ("Click to add points · Drag to curve · Done to ink
   it") ticks itself off and goes away after the first ink on the device. One later line teaches editing. Cursors,
   hover highlights, two short canvas labels ("Close shape", "Add a point") and button tooltips carry the rest. The
   toolbar tooltip becomes "Pen path (P)". The flag lives in the existing `happypaint:input-prefs:v1` key.
4. **A touch story** [design]. The pen path works on every tier. Phone and tablet switch it on from the brush menu
   (Size pill, "Draw with: Freehand | Pen path"); the quick bar's Paint button reads "Pen" while it is on. Touch
   reach is 22 px; two fingers still move the page and a pinch that starts on a point puts the point back. On a
   tablet that has seen a stylus in the last minute, a lone finger neither paints nor places a point while pen-path
   mode is on (today it would paint a freehand dab through the held-touch path, 6.6 A18) [review].
5. **Undo that understands the path** [design]. While a path is open, Undo (button, Ctrl/Cmd+Z) steps back the last
   path change, not only the last point. Undo straight after Cancel brings the thrown-away path back.
6. **Edit last path, in local drawings** [design]. On `/draw` (nothing leaves the device), Undo straight after
   inking a pen path takes the ink off and reopens that path. Done inks the changed path; "Put back" (or Redo)
   restores the original ink; a second Undo, Esc, P or another tool closes the path and leaves the line off, as
   any Undo would [review: the first draft put the line back on every exit, so a pen line in `/draw` could never
   be undone].
7. **Unchanged** [read]: the guide never touches a layer or the wire; inking still replays sampled points through
   `startStroke` / `continueStroke` / `finishStroke` as pointer `-4711`, `pointerType: "mouse"`
   (`src/App.jsx:5083-5112`); the wire format, the server and every server-side caller of `samplePenPath` get
   byte-identical output (Appendix A, rows 1 to 3).

### Non-goals (v1)

- Edit last path in shared rooms. Undo is local-only there, so it needs a server "take back my stroke" message
  (question 2 in section 13).
- A live preview of the ink (brush width, color, taper) while editing.
- More than one open path, multi-select, marquee select, reversing a path, continuing an old path from its first
  point, snapping to a grid or to other paths, saving paths as reusable shapes.
- Per-point pressure or width.
- Any change to the sampler's spacing or pressure model.
- New browser keys, server stores, env vars or WebSocket messages.

### Rejected alternatives (one sentence each)

- *A plain click on a point switches it between sharp and smooth* (the brief's wording): every attempt to choose
  or grab a point would risk changing its shape; a plain click chooses, the chip and Alt-click switch.
- *Double-click a point to switch it* (the Figma habit): double-click already finishes the path, and one gesture
  with two meanings depending on which point it lands on is not learnable.
- *Closing a shape inks it at once* (today, `src/App.jsx:5128-5134`): a closed shape could then never be adjusted.
- *A chip that moves away from the cursor*: it would run away from the hand reaching for Done.
- *A fixed toolbar at the top or bottom*: the brief asks for controls beside the path; docking at the bottom is
  only the fallback.
- *A ninth quick-bar button*: the bar is sized for exactly eight (`src/quick-stroke.css:472-478`).
- *Three handle modes (mirrored, aligned, free)*: two kinds are enough to learn; a new point pulled by dragging is
  still mirrored.
- *Edit last path in rooms through the existing undo*: undo restores only the author's own pixels
  (`src/App.jsx:2759-2770`) and the server has no stroke undo (the only undo case is `undo_clear`,
  `server.js:4889`, `:5963`), so friends would keep the first line and also get the edited one.
- *Holding the ink back from the wire for a few seconds so it can be re-edited*: it is then not an ordinary
  stroke, and friends see it late.
- *Inking in one task, as today* [review]: in the real studio that one task blocks the page 2 to 7 times longer
  than the worst moment of the same line painted freehand (Appendix A row 28), and the feature now reaches phones.
- *A new localStorage key for "tips seen"*: `happypaint:input-prefs:v1` is already in the account-deletion wipe
  list (`src/utils/accountDeletion.js:53`; on `wip/bugs`, `src/utils/wipeLists.js:32`).
- *Moving or renaming the sampler*: `server/botDoodles.js:14`, `server/roomBots.js:24` and
  `server/aiBuddyPlan.js:9` import `samplePenPath` from `src/utils/penPath.js`; extend it, do not move it.

---

## 2. User experience

### 2.1 Vocabulary used in copy

- "pen path" for the tool; "point" for an anchor (never "anchor", "node" or "vertex" in copy); "handle" only in a
  desktop tooltip; "sharp" and "smooth" for the two kinds; "Done", "Cancel", "Put back"; "ink" as the verb.

### 2.2 Entry points

| Entry point | Where | Tiers | Notes |
|---|---|---|---|
| Pen path button (exists) | Zoom cluster, `src/App.jsx:12424-12440` | desktop | Title changes from "Pen path (P): click points, drag to bend, Enter inks it with your brush" (`:12430`) to `Pen path (P)`. The compact tiers hide `.zoom-tool` (`src/studio-layout.css:213-218`) and tablet does not render the cluster at all (`src/App.jsx:12383`). |
| `P` key (exists) | `src/App.jsx:11016-11021` | any tier with a keyboard | Unchanged. |
| Brush menu row **Draw with** [design] | Top of `BrushQuickMenu`, opened by the Size pill on the quick bar (`src/App.jsx:13980-13988`) and in the desktop cluster (`:12457`) | all | Segmented `Freehand` / `Pen path`; when Pen path is on, a checkbox `Taper the ends` under it (moved out of today's bar, `:12262-12265`). On the compact tiers choosing `Pen path` also closes the menu. |
| Quick bar Paint button [design] | `src/App.jsx:13957-13965` | phone, tablet | While pen mode is on: icon is the pen nib SVG (the one at `:12433-12438`, 22 px), label `Pen`, `aria-label="Paint with the pen path"`. Pressing it behaves as today (`onPaintButton`, `:11591-11598`). |

Hidden in finger-paint rooms, as today (`src/App.jsx:12424`, `:11018`): the Draw with row is not rendered when
`roomFingerPaint` is true.

### 2.3 Gestures

| Action | Mouse, or a pen (Wacom, Apple Pencil) | Finger |
|---|---|---|
| Add a sharp point at the end | Click empty canvas | Tap empty canvas |
| Add a smooth point | Press on empty canvas and drag (the handles mirror, as today `:5163-5166`) | Same |
| While adding, bend only the outgoing side | Hold Alt/Option during the drag | Pull-out knob afterwards |
| Straight angles | Hold Shift (new point, handle, or moved point from where it started) | n/a |
| Choose a point | Click it | Tap it |
| Move a point | Drag it | Drag it |
| Switch sharp / smooth | Chip `Sharp` / `Smooth`; or Alt/Option-click the point | Chip |
| Bend one side of a point | Alt/Option-drag one handle; or choose a sharp point and drag a hollow knob | Drag a hollow knob |
| Drag a handle | A smooth point's other handle swings to stay in line (keeps its length); a sharp point's handle moves alone | Same |
| Add a point on the line | Click the line (hover shows where) | Tap the line |
| Delete the chosen point | Delete or Backspace; or the chip's bin | The chip's bin |
| Delete the last point (nothing chosen) | Delete or Backspace (as today, `:10955-10960`, `:11004-11009`) | Undo |
| Let go of a chosen point | Click empty canvas; or Esc | Tap empty canvas |
| Close the shape | Click the first point (it wears a ring once there are 3 points) | Tap it |
| Ink | `Done`; double-click; Enter | `Done`; double-tap |
| Throw the path away | Chip `Cancel` (✕ when a point is chosen); Esc (twice when a point is chosen) | Chip |
| Undo the last path change | Ctrl/Cmd+Z; the Undo button | The quick bar Undo |
| Move the page | Space / hand tool / barrel button / right button / wheel (all existing) | Two fingers (existing). A pinch that starts on a point or handle puts it back. |

**Press, drag and click** [design]. A press becomes a drag only after it travels the slop: 3 px for a mouse, 4 px
for a pen, 8 px for a finger. Until then nothing moves, so a tap never nudges a point. A new point keeps today's
rule that a pull of 5 screen px or less stays a sharp corner (`:5163-5166`).

**A tap on a handle is a tap on the canvas** [review]. A press that wins the hit test on a handle or pull-out knob
but is released without passing the slop does not edit anything; it acts as a press on the canvas at that spot
would have (with nothing chosen on an open path: add a point there, finishable for a double-click; otherwise: let
go of the chosen point). Reason: the newest smooth point's outgoing handle points the way the person is drawing,
so the next tap often lands on its knob, and the first draft swallowed that tap silently.

**Close taps on touch** [review]. A finger cannot add a point within 22 screen px of an existing point: the tap
chooses that point (and, within 400 ms of placing the newest point, a tap on it inks, see below). Small detail
needs zooming in. This is the price of the 44 px target; 8.2 lists it and 10.3 item 28 checks the message is
right.

**What is under the pointer** [design]. Points and visible handles compete by screen distance (a tie goes to the
point); the line counts only when neither is in reach; the first and last 2% of a segment never insert (those
presses mean the point). Reach in screen px:

| | mouse | pen | finger |
|---|---|---|---|
| point | 8 | 11 | 22 |
| handle | 7 | 10 | 20 |
| line | 6 | 8 | 14 |
| double-click distance | 6 | 10 | 24 |

Today's reach is 10 screen px for a mouse or pen and 20 for a finger, divided by the zoom into document px (`:5124`).
The new table keeps screen px, gives a pen its own reach, and widens a finger's reach for points to 22 px (a 44 px
target).

**Double-click / double-tap** [design]. Two presses within 400 ms, within the double-click distance, with the same
pointer type, finish the path (it needs at least 2 points) when the first press either placed the newest point,
landed on the newest point of an open path, or landed on empty canvas without placing a point (a closed shape, or
letting go of a chosen point). Presses on any other point, on a handle or on the line never finish. A press that
dragged a point or handle past the slop cancels a pending double-click. On empty canvas this matches today's habit
(the second click lands on the point the first one made, `:5135-5141`).

**Which handles show** [design]. With a point chosen: its two handles plus the facing handle of each neighbor (every
handle that shapes the two segments touching it). With nothing chosen on an open path: the newest point's handles
(today's behavior, `src/utils/penPath.js:160-181`). A handle shorter than 6 screen px is hidden and cannot be
grabbed. A chosen sharp point (or a smooth one whose handles are hidden) shows a hollow knob 28 screen px along each
side that has a segment at least 42 screen px long; dragging it pulls that handle out and the point stays sharp.

**How points look** [design]. Sharp points are squares, smooth points circles. The chosen point is filled blue with
a halo; with nothing chosen the newest point of an open path is filled (today). The first point of an open path
with 3 or more points wears the close ring (today, `penPath.js:195-202`), drawn thicker while hovered. On the
compact tiers points are drawn 11 px across (8 px on desktop) and knobs 12 px (8 px). Smooth handles have round
knobs, a sharp point's free handles diamond knobs, pull-out knobs are hollow with a dashed stem.

### 2.4 The chip: exact copy

A `role="group"`, `aria-label="Pen path"` pill rendered inside `.canvas-paper` while pen mode is on and the path
has at least one point (a group, as today's bar is: `role="toolbar"` promises arrow-key focus movement between its
buttons, which this chip does not have [review]). It is shown even while the hand tool is on (today's bar hides
then, `:12253`), so Done is reachable after a pan.

| State | Contents, left to right |
|---|---|
| 1 point, none chosen | `Cancel` · `✓ Done` (disabled) |
| 2+ points, none chosen | `Cancel` · `✓ Done` |
| A point chosen | [`Sharp` \| `Smooth`] (segmented, `aria-pressed` on the current kind) · bin · separator · `✕` · `✓ Done` |
| Reopened by Undo (2.8) | `Put back` instead of `Cancel` (and `↩` instead of `✕` when a point is chosen) |
| Inking (6.6 A3) [review] | One disabled button `Inking…`; the chip root carries `aria-busy="true"` |

Titles and labels:

- `Cancel`: title `Throw this path away (Esc)`. When icon-only: `aria-label="Cancel path"`, glyph `✕`.
- `Put back`: title `Put the line back as it was (Redo)`. When icon-only: `aria-label="Put the line back"`, glyph
  `↩`. (Esc on a reopened line leaves the line off, 2.8, so the title no longer names Esc [review].)
- `✓ Done`: title `Ink it with your brush (Enter or double-click)`; disabled title `Add one more point`.
- `Sharp`: title `Sharp corner (Alt-click a point)`, on macOS `Sharp corner (Option-click a point)`.
- `Smooth`: title `Smooth curve (Alt-click a point)`, on macOS `Smooth curve (Option-click a point)`.
- Bin: glyph `🗑`, `aria-label="Delete point"`, title `Delete point (Delete)`.

macOS is `navigator.platform` or `navigator.userAgentData.platform` starting with `Mac`.

Sizes: buttons 36 px tall on desktop, 44 px on the compact tiers (`min-width` the same for the icon buttons); 6 px
gaps, 4 px under 380 px wide. Measured in the prototype: the chosen-point chip is 311 px wide at 360 and 375 px,
337 px at 390 px, inside 8 px margins at all three (Appendix A, rows 9 to 11). **At 320 px it is 311 px wide and
runs to x = 319, past the 8 px margin** (Appendix A row 21; 320 x 568 is one of the sizes `wip/bugs`' `penbar`
check covers) [review]. So under 341 px wide: chip padding 4 px, gaps 3 px, text-button side padding 7 px, and the
separator is not drawn. Measured with that rule: 289 px wide, x 16..305 at 320 px (row 22). Button heights and the
44 px minimum width do not change.

**Placement** [design, revised in review], recomputed in the guide loop (6.6, hunk A10) whenever the path, the view
or the layout changed. The first draft re-centred the chip on every change. In a review probe with 400 natural
tap-by-tap drawings at 375 px (`review/chip-collide.mjs`), it moved on 1,332 of 4,400 taps, and 33 next taps landed
on it (19 drawings of 400 would have hit Cancel or Done by accident). The rules below brought that to 80 moves and 2
hits (`review/chip-collide-final.mjs`; desktop 2,814 moves and 3 hits became 35 and 0). Appendix A rows 23 to 25.

1. Bounds = the screen box of every point and control point (the curve never leaves their hull).
2. **Keep-clear zones**: every point and every visible handle (a circle of that pointer's reach, 2.3); the focus
   point (the chosen point, else the newest) with 30 px around it; and the *look-ahead*, a circle around the
   newest point plus the last step (newest + (newest − previous), on screen) with radius max(30 px, 0.75 × the
   last step's screen length). The look-ahead is used only on an open path with nothing chosen.
3. A candidate is refused if it leaves the canvas box (8 px margin), touches a keep-clear zone, or overlaps an
   obstacle. Obstacles are the visible elements marked `data-pen-avoid` (6.6 A12): the quick bar, the zoom cluster
   (on portrait phones the zoom pill above the quick bar), the desktop undo button, the hint, the reaction picker
   (`.reaction-picker`, `src/App.jsx:12357`), the compact Rooms button (`.studio-rooms-fab`, `:11897`) and the chat
   pill (`.cc-pill`, `src/components/CanvasChat.jsx:259`). The reaction picker and the Rooms button are in
   `wip/bugs`' own pen bar check; the chat pill is added here [review].
4. **Sticky**: after a path edit, the previous position is kept while it is still allowed (rule 3) and within 96 px
   of the bounds, so the chip does not hop with every point. A view change (pan, zoom, rotate) or a layout change
   (tier, sheet, window) places it from scratch.
5. Otherwise try centred above the bounds, 14 px gap; then centred below, 14 px gap (36 px on the compact tiers, to
   clear the finger).
6. Otherwise **dock**: centred, starting at the bottom of the box; while it overlaps an obstacle, move it up to 8 px
   above that obstacle (so it stacks above the quick bar, the zoom pill and the hint alike). If the docked chip
   would touch a keep-clear zone or leave the box, dock it at the top (8 px below the top of the box, below any
   obstacle there). If both fail, use the bottom dock.
7. Horizontal position is clamped inside the box.

**Settling** [review]. For 300 ms after the chip appears or moves, it has `pointer-events: none`, so a tap the
person aimed at the canvas falls through to the canvas instead of pressing a button that has just arrived under the
finger. Keyboard activation is unaffected.

The chip fades out (opacity 0, `pointer-events: none`, 120 ms; instant under reduced motion) while a press is being
dragged and comes back on release. It does not move away from the cursor. A pointer click on a chip button blurs the
button (`event.detail > 0`) so Enter and Esc go back to the path; keyboard activation keeps focus.

### 2.5 The hint: exact copy

A dark pill, `role="status"`, bottom centre above the bottom chrome, shown only while pen mode is on. Stage is
`inputPrefs.penTips` (3.3).

Where it sits [review]: desktop `bottom: 70px` (today's bar, just above the zoom cluster); phone and tablet
`bottom: calc(80px + env(safe-area-inset-bottom))`; portrait phones (`max-width: 430px`, phone tier)
`bottom: calc(148px + env(safe-area-inset-bottom))`, above the zoom pill. These are the offsets `wip/bugs` commit
`ee20cbd` gave today's bar after finding that 70 px put it over "Zoom out" on every portrait phone; the first draft
put the two-line hint at the bottom on every tier and would have repeated that bug. The rules move from
`.pen-path-bar` to `.pen-hint` in `src/studio-layout.css` (6.7).

**Stage 0** (`penTips: 0`), three numbered steps and a close button:

- Desktop: `1 Click to add points` · `2 Drag to curve` · `3 Done to ink it` · `✕` (`aria-label="Hide tips"`)
- Compact tiers: `1 Tap to add points` · `2 Drag to curve` · `3 Done to ink it` · `✕`

A step turns into a green tick when it happens: step 1 when a point lands, step 2 when any handle is pulled more than
5 px (a new point dragged, a handle dragged, a pull-out knob dragged), step 3 on ink. After the first ink the hint
fades (400 ms; none under reduced motion) and `penTips` becomes 1. `✕` also sets 1.

**Stage 1** (`penTips: 1`), once, on the next path that reaches 2 points:

- Desktop: `Click a point to change it. Click the line to add one.` · `✕`
- Compact tiers: `Tap a point to change it. Tap the line to add one.` · `✕`

It ends (`penTips: 2`) when the person chooses a point, adds one on the line, presses `✕`, or inks.

**Stage 2**: nothing.

Layout: centred with `left: 8px; right: 8px; margin-inline: auto; width: fit-content`, steps wrap. The first
prototype used `left: 50%; transform: translateX(-50%); white-space: nowrap` (the pattern of today's bar,
`src/App.css:3449-3468`) and overflowed the screen at 360, 375 and 390 px; the fixed layout is two lines, 52 px tall,
inside 8 px margins at all three (Appendix A, rows 12 and 13).

### 2.6 Hover affordances and cursors (mouse, and a hovering pen)

The overlay canvas carries `data-pen-hover`, set from the pen move handler only when it changes:

| Under the pointer | `data-pen-hover` | Cursor | On the guide |
|---|---|---|---|
| Empty canvas, open path, nothing chosen | `add` | `crosshair` (today, `src/App.css:3439`) | Rubber band to the pointer (today, `penPath.js:143-158`), now only in this case |
| Empty canvas otherwise | `add` | `crosshair` | nothing |
| A point | `point` | `move` | Point grows 1 px, halo |
| The first point, closable | `close` | `pointer` | Close ring thicker; label `Close shape` |
| A handle or pull-out knob | `handle` | `pointer` | Knob grows 1.5 px |
| The line | `line` | `copy` | Segment drawn 3 px; a white point where a click would add one; label `Add a point` |
| During a drag | `busy` | `grabbing` | |

Labels are drawn on the guide canvas, 14 px right and 16 px below the pointer: 12 px semibold white text on a dark
pill (`rgba(34,48,65,0.92)`, 22 px tall). Desktop tier only. The pointer leaving the canvas clears the hover, the
label and the rubber band (today the band stays: `handleCanvasPointerLeave`, `:4858-4864`, only hides the ring).

### 2.7 Keyboard

| Key | With a path open |
|---|---|
| Enter | Ink |
| Esc | Let go of the chosen point; with none chosen, Cancel; on a reopened line (2.8), close it and leave the line off [review] |
| Delete, Backspace | Delete the chosen point; with none chosen, the last point |
| Arrow keys | Nudge the chosen point 1 screen px in the arrow's screen direction (Shift: 10), converted to document px through the view, so Right moves right on screen even in a rotated room view (`worldToScreen` has `rot`, `src/App.jsx:430-445`) [review: the first draft moved 1 document px along the page's own axes] |
| Ctrl/Cmd+Z | Undo the last path change (2.8) |
| Ctrl/Cmd+Shift+Z, Ctrl+Y | Redo a path change; on a reopened line with nothing to redo, Put back (2.8) |
| P | Pen mode off (throws the path away, as today; Undo brings it back and turns pen mode on again, 2.8) |
| Alt/Option | While held: drags break handles, clicks switch points. Its own keydown and keyup are `preventDefault`ed while a path is open, so Firefox's menu bar and Windows' menu focus do not steal the next key |

The pen keys (all of the above except P, which keeps today's rule) act only when focus is on the page itself or on
the canvas, never on an interactive element: an input, textarea, select, content-editable element, button, link, or
anything with `role="slider"`, `"button"`, `"tab"` or `"menuitem"`. So Enter on a focused chip button presses only
that button, and the arrows of a focused film strip (`src/components/FilmStrip.jsx:466-472`, an element handler)
never also nudge a point. Today Enter on any focused button both presses it and inks the path; the existing blur of
the pen button (`src/App.jsx:5188-5192`) exists because of that.

**A canvas press hands the keyboard back** [review]. The rule above is only safe if pressing the canvas takes focus
off the last button pressed, and it does not: `penPointerDown` calls `preventDefault()` on `pointerdown`, and in
Chromium focus then stays where it was. Measured in the real 06b3cfe studio (Appendix A row 26): after clicking
Zoom in and then placing two points, `document.activeElement` was still the Zoom in button. With the first draft's
rule, Enter, Delete, Esc and the arrows would then do nothing to the path until the person clicked somewhere
neutral, after almost any toolbar click. So `penPointerDown` (every pen press, before anything else) blurs
`document.activeElement` when it is an interactive element (the list above) outside the canvas. Focus is not moved
into the canvas (it is not focusable); the keys then reach the window listener with `document.body` as the target.

### 2.8 Undo, Cancel and edit last path

All three use one in-memory note, `penMemoRef = { kind: "cancelled" | "inked", path, taper, historyTop }`, where
`historyTop` is the object on top of `historyRef.current` when the note was taken. A note is valid only while that
same object is still on top, so any other stroke, fill, shape or undo since then voids it. Identity, not length:
`pushHistory` drops the oldest entry at `MAX_HISTORY` (`:2697-2699`, `:217`), so a length can repeat.

- **Path open.** Undo pops the path's own edit history (`pen.past`, 100 deep). With nothing left there, the path
  goes away: a fresh path becomes empty; a thrown-away path brought back by Undo is thrown away again with no new
  note; a reopened line is closed **and the line stays off** (the Undo that reopened it stands; Redo brings it
  back, see below) [review].
- **No path open, valid `cancelled` note.** Undo brings the thrown-away path back (all points, closed or not,
  nothing chosen) and, if pen mode was turned off by the cancel (P, or choosing another tool), turns pen mode and
  the brush tool back on. Toast when it was thrown away: `Path thrown away. Undo brings it back.` (only for 2+
  points). [review: the first draft required "pen mode on", so after P or a tool switch the toast's promise was
  false and Undo took back the stroke underneath instead.]
- **No path open, pen mode on, valid `inked` note, local drawing (`initialLocal`, `:655`).** Undo calls the normal
  `undo()` (the stroke's own snapshot comes off; nothing of it ever left the device, because `useMultiplayer` is
  disabled for local drawings, `:10241`). **Only if `undo()` really popped the entry** (`historyRef.current` no
  longer holds `historyTop` and `redoRef.current.at(-1)` is a new object; `undo()` silently does nothing while a
  video exports, a history replay runs or `paintGate` refuses, `:2759-2763`) does it reopen the path, with
  `pen.reEdit = { redoTop }` (that new inverse) [review: otherwise the path would reopen over a line that is still
  there, and Done would ink a second copy]. Toast: `Path back. Change it, then press Done.`
  - **Done** inks the edited path as a new stroke (its `pushHistory` clears the redo stack).
  - **Put back**, or **Redo** while the path has no redo of its own: clears the path and calls `redo()` when
    `redoRef` still ends with `redoTop`, then renews the note so Undo can reopen it again. Toast: `Line put back.`
  - **Esc, a second Undo with no path edits left, P, choosing another tool**: clear the path and leave the line off.
    No note; `redoTop` stays on `redoRef`, so the normal Redo (any Redo button or key) brings the line back.
    [review: the first draft put the line back on every one of these, and also on the second Undo, so Undo, Undo,
    Undo cycled between "reopened" and "put back" forever and a pen line in `/draw` could not be undone at all.]
  - **The line can no longer come back**: whenever `redoRef.current.at(-1) !== redoTop` is noticed (checked in
    `penTouched`, in the guide loop's dirty pass and before Put back), something else changed the canvas history
    (a layer action, Clear, an import, a coloring page, a draft restore: every `pushHistory` clears the redo stack,
    `:2701`; a frame switch replaces it, `:6385-6386`, `:11127-11128`). `pen.reEdit` is dropped, the chip shows
    `Cancel` again and the toast says `The old line can't come back now. Done inks this path.` The path itself is
    still there, so nothing the person drew is lost without a word [review].
- **Anything else.** The normal `undo()`.

In shared rooms the `inked` note is never used (2.9). Redo with a path open redoes a path change; on a reopened line
with nothing to redo it is Put back; with no path open it is the normal `redo()`.

Every Undo entry point goes through one `penAwareUndo`: Ctrl/Cmd+Z (`:11415-11421`), the desktop undo button
(`:12486-12497`) and the quick bar Undo (`:14030-14040`). Every Redo entry point goes through `penAwareRedo`:
Ctrl/Cmd+Shift+Z and Ctrl+Y (`:11412-11425`), the top bar Redo (`:11830`) and the compact Actions Redo (`:13225`)
[review: the first draft routed only the keys, and a Redo button pressed on a reopened line would have put the ink
back under a path that was still open, so Done then inked it twice]. Today's `Undo point` button in the bar
(`:12268-12270`) goes away with the bar. Today the two Undo buttons call `undo` directly, so on a phone Undo in the
middle of a path undoes the previous stroke under the path and leaves the path [read]. Their `disabled` becomes
`historyCount === 0 && penUi.count === 0 && !penUi.memo`; the Redo buttons' becomes
`redoCount === 0 && !penUi.canRedo && !penUi.reEdit`. While a path is inking (6.6 A3) every Undo and Redo is
ignored.

### 2.9 What each kind of user sees

| Situation | Behavior |
|---|---|
| Anonymous, accounts not configured, `/draw` | Everything, including edit last path. |
| Any room (`/join/CODE`), signed in or not | Everything except edit last path. |
| Public `kid_safe` room | Same as any room; pen paths are brush strokes, which kid_safe rooms allow. |
| Ink-only room (INKTOBER) | Same; the stroke uses the forced ink, pencil or eraser brush. |
| Finger-paint room | No pen path (button, key and brush-menu row hidden), as today. |
| Watcher who may not paint | As today: `penToolLive` is false (`:5038-5039`), so presses go to `startStroke`, which refuses through `paintGate` (`:1280-1290`). |
| Locked room or layer | Done keeps the path (`:5106-5108`) and now also shows the toast `Can't ink here right now. Your path is kept.` (the reason stays in the status line, which lives in the tool rail, `:13212`, and is not visible on a phone). |
| Messy Bots round | Canvas undo is blocked (`:2760`); path-edit undo still works. |
| Pen-only fingers (`inputPrefs.touch === "pen"` with a pen seen) | Fingers neither paint nor place points (unchanged: the touch branches return before `penToolLive`, `:5311-5320`). |
| Tablet with a stylus seen in the last 60 s, fingers on "auto" [review] | In pen-path mode a lone finger is inert, as in Pen only (two fingers still pinch). Today the pen-session branch holds the finger and `releaseHeldTouch` calls `startStroke` directly (`:5322-5327`, `:4915-4932`; the same on `wip/bugs`, `wip/bugs:5596-5600`), so it would paint a freehand dab in the middle of a pen path, bypassing `penToolLive`. The stylus places points; chip buttons are DOM buttons and still take a finger. 6.6 A18. |

### 2.10 Toasts

All through the existing `showToast` (`:3306`), because the status line is inside the tool rail (`:13212`):

- `That's the most points one path can hold. Press Done.` (a press on empty canvas at 300 points)
- `This path is too long to ink in one go. Delete some points or make it shorter.` (more than 12,000 samples)
- `Can't ink here right now. Your path is kept.` (the replay was refused)
- `Path thrown away. Undo brings it back.`
- `Path back. Change it, then press Done.`
- `Line put back.`
- `The old line can't come back now. Done inks this path.` (2.8) [review]
- `Inking stopped part way.` (the stroke was ended by something else while inking: a frame or scene switch, a
  scrub, painting permission taken away, 6.6 A3) [review]

---

## 3. Data model and persistence

### 3.1 Pen nodes (`src/utils/penPath.js`)

Today a node is `{ x, y, ox, oy }`; the incoming handle always mirrors the outgoing one
(`penPath.js:6-7`, `:17-18`) [read]. New:

```
{ x, y, ox, oy, ix?, iy?, kind? }   // document px
  (ox, oy)  outgoing handle offset: control point after the point   = (x + ox, y + oy)
  (ix, iy)  incoming handle offset: control point before the point  = (x + ix, y + iy)
            absent -> (-ox, -oy), exactly today's mirror
  kind      "smooth" | "corner"; read only by the editor
```

`cubicAt` uses `b + inHandleOf(b)` instead of `b - b.o` (`:17-18`), and `flatten` uses the incoming handle's length
for `b` (`:44`). For a node without `ix`, `b.x + (-b.ox)` is bit-for-bit `b.x - b.ox` in IEEE arithmetic and
`Math.hypot(-ox, -oy) === Math.hypot(ox, oy)`, so every node the bots, the buddy and today's studio build samples to
the same bytes [ran: Appendix A rows 1 to 3].

### 3.2 Editor state (`penRef.current`, `src/App.jsx:898`)

Today: `{ nodes, hover, drag, closed, dirty }` plus `hoverClient` (`:898`, `:5057`, `:5174`). New:

```
{
  nodes: [],          // explicit nodes { x, y, ix, iy, ox, oy, kind } (normalizeNode)
  closed: false,
  selected: null,     // index of the chosen point, or null
  drag: null,         // a press that owns the path (see below); non-null for the whole press
  lastDown: null,     // { t, x, y, pointerType, finishable } for double-click
  hover: { type: "none" }, // hitTest result for the hovering pointer
  hoverClient: null,  // { x, y, shift } screen point, remapped each paint (today's mechanism, :11082-11086)
  past: [], future: [],    // path edit history, snapshots { nodes, closed, selected }, 100 deep
  reEdit: null,       // { redoTop } while a reopened line is being edited (2.8)
  restored: false,    // true when Undo brought a cancelled path back
  curved: false,      // hint step 2 (any handle pulled this pen session)
  inking: null,       // [review] { points, next, settings, afterInk } while Done feeds the stroke in slices (6.6 A3)
  chipAt: null,       // [review] { x, y, where, movedAt } last chip placement, for the sticky rule and settling (2.4)
  dirty: true,
}
drag = { pointerId, kind: "new" | "point" | "handle", index, which?, start: {x, y}, moved, alt,
         close, breakLink, before: snapshot, pushed }
```

`pen.drag` stays non-null from pointerdown to pointerup for every press that hits the path or adds a point. Two
existing checks rely on that: the stale-pointer prune (`:5267`) and, on `wip/bugs`, `idleFinger` after
`penPointerDown` (`wip/bugs:src/App.jsx:5629-5634`).

React state: `penNodeCount` (`:1108`) becomes
`penUi = { count, chosenKind, closed, reEdit, canUndo, canRedo, memo, curved, inking }`, set from `penTouched()` only
when a field changes (it runs on press, release and edits, never per move).

### 3.3 Browser storage

No new key. `src/utils/inputPrefs.js` gains one field in the existing `happypaint:input-prefs:v1`
(`inputPrefs.js:25`):

```
penTips: 0 | 1 | 2   // 0 = three-step hint, 1 = one editing tip left, 2 = no tips
```

`DEFAULT_INPUT_PREFS.penTips = 0`; `normalizeInputPrefs` keeps an integer 0..2, anything else becomes 0
(`inputPrefs.js:31-48`). The taper choice stays session state (`penTaper`, `:1107`), as today.

Old bundles [review]: today's `normalizeInputPrefs` rebuilds the object from known fields only, so a tab still
running an old bundle that saves input prefs (handedness, Pen only, `penSeen`, `palmTipShown`) drops `penTips`,
and the three-step hint shows again once. Harmless; nothing else is lost, and the new bundle keeps every old field.

### 3.4 Account deletion

Nothing to add: the key is in `LOCAL_STORAGE_KEYS` (`src/utils/accountDeletion.js:53`; `wip/bugs:src/utils/wipeLists.js:32`),
and `wip/bugs`' `test/account-wipe-lists.test.mjs` fails only for a new key string, which this feature does not add.
No server-side rows.

### 3.5 Compatibility

- Server: no change. `penPathReach` in `server/roomBots.js:451-460` reads only `ox, oy`, which is right for the
  mirror-only nodes the server builds. The one place nodes arrive from a client, the host's painter job,
  rebuilds every node as `{ x, y, ox, oy }` after validating it (`server/roomBots.js:643-653`), so a client cannot
  send `ix, iy` past the size estimate [review: checked]. Keep that whitelist as it is: if it ever passes `ix, iy`
  through, `penPathReach` must read `inHandleOf` too, or a broken handle could sample to more points than the job's
  estimate allowed for (`:656-659`).
- Checkpoints: `src/utils/penPath.js` is not in `CHECKPOINT_RENDERER_FILES` (`server/checkpointVersion.js:7-21`), so
  editing it does not change the checkpoint fingerprint [read].
- The Docker image copies `src/utils` and `src/data` (`Dockerfile:47`, `:49`); the new `src/utils/penEdit.js` and
  `src/utils/penGuide.js` are client-only and harmless there.
- Old bundles: nothing on the wire changes, so a peer on an old bundle sees the same ops.

---

## 4. Protocol and API

None. The path is a client-side guide; Done replays it as one ordinary `draw` stroke (`src/App.jsx:5105-5112`).
Limits that still apply to that stroke [read]: the client sends an op every 256 points or 150 ms (`:238-239`), the
server takes at most 2,048 points per op (`server.js:2059`) and a token bucket of 120 ops refilled at 30 per second
per user (`server.js:107-108`, `:1352-1363`, applied at `:5508`). A 300-point wandering path is 4,393 samples and
19 ops [ran]; the 12,000-sample cap (8.1) is 48 ops, well inside the bucket. With inking in slices (6.6 A3) the
ops leave at the stroke pipeline's own cadence (an op per 256 points or 150 ms, whichever first) instead of in one
burst, which is gentler on the bucket than the first draft's synchronous replay [review].

## 5. Server changes

None. Section 10.1 re-runs the three server test files that import `samplePenPath` to prove it.

---

## 6. Client changes

### 6.1 New files

```
src/utils/penEdit.js            pure editing model (6.3)
src/utils/penEdit.test.mjs      unit tests (10.1)
src/utils/penGuide.js           guide drawing, moved out of penPath.js and extended (6.4)
src/components/PenPathChip.jsx  the chip (6.5)
src/components/PenPathHint.jsx  the hint (6.5)
src/components/pen-path.css     styles for both, imported by both components
test/fixtures/penPath-2026-11.js  frozen copy of today's sampler (penPath.js:1-110), for the parity test
test/pen-path-parity.test.mjs   parity test (10.1)
scripts/pen-path-verify.mjs     Playwright checklist (10.3)
```

### 6.2 `src/utils/penPath.js`

- Add `export function inHandleOf(node)` and use it in `cubicAt` and `flatten` (3.1). Prototype:
  `design-scratch/pen/penPath.next.js:18-62`.
- Export `segmentPairs` (`:30-39`), unchanged, for `penGuide.js` and `penEdit.js`.
- Move `drawPenGuide` (`:112-204`) to `src/utils/penGuide.js`. No server file imports it [read: the three server
  imports name only `samplePenPath`].
- Update the header comment (`:1-7`) to describe `ix, iy, kind`.
- `penPath.js` keeps importing nothing [review]. Three server modules import it and the Docker image copies
  `src/utils` for them, so it must never import `penEdit.js`, `penGuide.js` or anything that touches the DOM. Step 1
  checks `grep -n "^import" src/utils/penPath.js` is empty.
- Nothing else changes: constants (`:9-12`), `penPressureAt`, `samplePenPath`'s loop and `constrainAngle` stay as
  they are.

### 6.3 `src/utils/penEdit.js` (new, pure: no DOM, no React)

Prototype: `design-scratch/pen/penEdit.js` (all of it). Every view-dependent call takes `toScreen(x, y)`; the view is
a similarity transform (`src/App.jsx:430-445`), so a document-space cubic is the same cubic on screen.

```
export const PEN_MAX_ANCHORS = 300;
export const PEN_MAX_SAMPLES = 12000;
export const PEN_DOUBLE_MS = 400;
export const PEN_GHOST_PX = 28;        // pull-out knob distance (screen px)
export const PEN_MIN_HANDLE_PX = 6;    // shorter handles hidden
export const PEN_PULL_PX = 5;          // a new point dragged this little stays sharp
export const PEN_PAST_MAX = 100;
export const PEN_REACH = { mouse: {...}, pen: {...}, touch: {...} };   // table in 2.3, plus slop 3/4/8
export function reachFor(pointerType)
export function normalizeNode(node)            // -> { x, y, ix, iy, ox, oy, kind }
export function clonePath(path), snapshot(pen)
export function canClose(path), closePath(path), segmentCount(path), prevIndex(path, i), nextIndex(path, i)
export function addAnchor(path, point)         // -> index; a sharp point
export function pullHandles(node, offset, { breakLink })   // new-point drag / Alt-drag from a point
export function moveAnchor(node, point)
export function dragHandle(node, which, offset, { breakLink })
export function autoSmooth(path, i)            // a third of each neighbor distance, along prev -> next
export function toggleKind(path, i)            // smooth -> sharp drops both handles; sharp -> smooth lines up or grows them
export function insertAnchor(path, seg, t)     // de Casteljau; straight segment -> sharp point at the eased t
export function deleteAnchor(path, i)          // a closed path under 3 points reopens
export function handlePoint(node, which)
export function visibleHandles(path, selected, toScreen)   // 2.3 "Which handles show"
export function nearestOnCubic(P, screenPoint)
export function hitTest(path, screenPoint, toScreen, { pointerType, selected })
  // -> { type: "point", index, close } | { type: "handle", index, which, ghost } | { type: "line", seg, t } | { type: "none" }
export function screenBounds(path, toScreen)   // points and control points
export function keepClearZones(path, toScreen, { pointerType, selected })   // [review] 2.4 rule 2: circles { x, y, r }
export function placeChip({ bounds, chip, box, safeTop, gap, below, keep, obstacles, previous })
  // -> { x, y, where: "kept" | "above" | "below" | "dock" | "top" }   [review: 2.4 rules 3 to 7; replaces `avoid`]
export function isDoubleDown(last, now)
```

Rename the prototype's hit type `"anchor"` to `"point"` and `"segment"` to `"line"` to match 2.6. The prototype's
`placeChip` is the first draft's rule; the revised rule of 2.4 is prototyped as `placeChip2` in
`design-scratch/pen/review/chip-collide2.mjs` (the sticky-within-96-px form in `chip-collide-final.mjs`), and the
dock-stacking and top-dock steps (2.4 rule 6) are new code with unit tests in 10.1 [review].

### 6.4 `src/utils/penGuide.js` (new, client only)

`drawPenGuide(ctx, pen, toScreen, { touchUi, hover, hoverPoint, label })`. Prototype: `design-scratch/pen/penGuide.js`.
It draws, in order: the path (white 3.5 px under blue 1.5 px, today's look `penPath.js:130-140`); the hovered
segment and its insert point; the rubber band (only for `hover.type === "none"` on an open path with nothing
chosen and no drag); handles and knobs (2.3); points (2.3); the label (2.6).

### 6.5 Components

`PenPathChip.jsx`:

```
export default function PenPathChip({ chipRef, ui, touchUi, mac, onDone, onCancel, onKind, onDelete })
// ui = penUi (3.2). Renders nothing when ui.count === 0. Root: <div ref={chipRef} className="pen-chip"
// role="group" aria-label="Pen path" aria-busy={ui.inking} data-where="">. Position is written by App's guide
// loop into chipRef.current.style.transform, and the loop adds the class "is-settling" (pointer-events: none)
// for 300 ms after each move (2.4); the component never positions itself.
```

`PenPathHint.jsx`:

```
export default function PenPathHint({ stage, steps, touchUi, onHide })
// stage 0 | 1 (2 renders nothing); steps = { placed, curved }; root has data-pen-avoid.
```

`pen-path.css`: the chip and hint rules from `design-scratch/pen/proto/index.html:22-54` (chip `:22-38`, hint `:40-53`, reduced motion `:54`), scoped under
`.canvas-paper`, with the compact-tier sizes keyed on `.studio-shell[data-layout="phone"]` and
`[data-layout="tablet"]` (not on a `.touch` class), the cursor rules of 2.6 keyed on
`.overlay-canvas.is-pen[data-pen-hover="..."]`, the reduced-motion rule, the narrow-phone chip rule of 2.4
(`@media (max-width: 340px)`: chip padding 4 px, gap 3 px, text buttons `padding: 0 7px`, separator hidden;
prototyped in `design-scratch/pen/review/proto-narrow/index.html`) and `.pen-chip.is-settling` [review]. The hint's
`bottom` offsets per tier (2.5) go in `src/studio-layout.css`, next to the tier rules. Colors: chip white on `#dbe3ec` border
(today's bar, `src/App.css:3449-3466`), Done `#1d6bf3` (`:3485`), hint `rgba(34,48,65,0.92)` with step numbers on
`#e9f35a` (the design's acid yellow, `DESIGN-DIRECTION.md:81`) and ticks on `#7ed957`.

Delete today's bar styles `.pen-path-bar`, `.pen-path-hint`, `.pen-path-taper` (`src/App.css:3449-3487`); keep
`.overlay-canvas.is-pen`, `.pen-path-canvas` and `.zoom-controls .zoom-pen` (`:3439-3448`, `:3488`).

`BrushQuickMenu.jsx` (`:12-21`): an optional prop `penPath = { on, taper, onMode(on), onTaper(checked) }`. When
present, render before the size row:

```
<div className="cw-row bqm-draw" role="group" aria-label="Draw with">
  <span className="cw-row-label">Draw with</span>
  <div className="seg-toggle">  <!-- existing style, src/App.css:4516-4541 -->
    <button aria-pressed={!on}>Freehand</button><button aria-pressed={on}>Pen path</button>
  </div>
</div>
{on ? <label className="cw-row bqm-taper"><input type="checkbox" .../> <span>Taper the ends</span></label> : null}
```

### 6.6 `src/App.jsx` hunks

Line numbers are `main`; Appendix B has `wip/bugs`.

**A1 imports** (`:38`). `import { constrainAngle, samplePenPath } from "./utils/penPath";`,
`import { drawPenGuide } from "./utils/penGuide";`, the `penEdit` names, `PenPathChip`, `PenPathHint`.

**A2 refs and state** (`:897-902`, `:1106-1108`). The new `penRef` shape (3.2); `penChipRef`,
`penMemoRef = useRef(null)`, `penObstaclesRef = useRef([])`; replace `penNodeCount` with `penUi`.

**A3 the pen block** (`:5031-5199`, replaced). Functions, with the prototype's `proto/controller.js` as the
reference for each:

- `penToolLive` (unchanged, `:5038-5039`), `penWorldPoint` (unchanged), `penScreenPoint(event)` (client minus the
  display canvas rect), `penToScreen` (`worldToScreen(viewRef.current, x, y)`).
- `penTouched()`: dirty, recompute `penUi`, `setPenUi` when changed.
- `penRemember()`: push `snapshot(pen)` to `past` (cap 100), clear `future`.
- `cancelPenPath({ keepMemo = true })`: with 2+ points and not `pen.restored`, write the `cancelled` note and toast;
  in re-edit, no note and the line stays off (2.8) [review]; then clear the path state.
- `penPutBack()` [review]: the Put back of 2.8 (`redo()` only while `redoRef` ends with `redoTop`, then renew the
  note); called from the chip and from `penAwareRedo` on a reopened line with no path redo left.
- `commitPenPath()` **inks in slices** [review]. The checks of today (`:5068-5081`) plus: refuse with a toast over
  `PEN_MAX_SAMPLES`. Then `startStroke` with the first point, synchronously, so a refusal is known at once (toast,
  path kept, as 2.10). Then `pen.inking = { points, next: 1, settings, afterInk: null }` and a
  `requestAnimationFrame` pump feeds `continueStroke` batches of 128 points (today's batch, `:5109-5111`) until
  about 8 ms of the frame are
  used (at least one batch a frame), and on the last point calls `finishStroke`. Only then: clear the path, write
  the `inked` note with `historyTop = historyRef.current[historyRef.current.length - 1]` taken right after
  `startStroke` returned (that is the stroke's own `pushHistory` entry, `:4447`; `finishStroke` pushes nothing,
  `:4620-4700`), advance the hint (`penTips` 0 -> 1, 1 -> 2), clear `reEdit`, and run `afterInk` (a pen-mode-off
  or tool change that arrived meanwhile). No toast on success: the ink is the feedback.
  Why: today's replay runs in one task, and in the real 06b3cfe studio (headless Chromium, software canvas, so
  absolute numbers run high) inking a 6-point path took one 264 ms task with the Marker at 1x CPU, 1.5 s at 6x, and
  7.1 s with Watercolor at size 120 at 6x, while the same polyline painted freehand never blocked the page for more
  than 130 ms, 437 ms and 1.0 s (Appendix A rows 27 and 28). The first draft measured only the sampler (3.1 ms) and
  would have shipped that freeze to phones, which is where the slowest CPUs are. The pixels do not change: replayed
  points carry `world` and their own pressure (`getPoint`, `:3841-3845`), so batch timing does not matter.
  While `pen.inking`: the chip shows `Inking…`; `penPointerDown` ignores presses; Undo, Redo, Enter, Esc, Delete,
  the arrows and the chip are ignored; P and the tool-change effect (`:11030-11038`) set `afterInk` instead of
  cancelling. Panning and zooming still work (the points are in document space). If any frame finds
  `activePointerRef.current !== PEN_PATH_POINTER_ID`, something ended the stroke (`abortActiveStroke` keeps what
  was painted and sends the end marker, `:4712-4742`: a frame or scene switch, a scrub, painting permission
  taken away); the pump stops, the path closes, toast `Inking stopped part way.`, no note. The pump keeps
  `pen.inking.settings = settingsRef.current` from Done and, around each slice (synchronously), swaps it into
  `settingsRef.current` and back: `continueStroke` reads the live tool (`:4598-4601`, a shape tool draws nothing
  more) and the direct brushes (eraser, spray, custom) read live size and color per segment (`drawBrushFromEvent`,
  `:4025-4030`, `:4161-4167`) while the wire carries the settings fixed at `startStroke`. Without the swap, a color,
  size or tool tap during the second or so of inking would make the local line differ from what friends get.
- `penPointerDown(event)`: first, blur a focused interactive element (2.7) [review]. Then the decision order of
  `proto/controller.js` `penDown`: ignore while inking, double-click check, then `hitTest`, then point / handle /
  line / empty. Keep today's Shift constraint for new points (`:5142-5144`) and the "button 0 only" rule
  (`:5118-5120`). Replace the screen-to-document reach (`:5123-5126`) with `PEN_REACH`.
- `penPointerMove(event)`: drag branch (slop, then new / point / Alt-point / handle), else hover branch for
  non-touch pointers (hit test, `data-pen-hover`, label, `hoverClient`). Keep `sendCursorThrottled` in the caller
  (`:5432`).
- `penPointerUp(event)`: click outcomes (choose, close, Alt-toggle, and a handle tap that never passed the slop
  acting as a canvas tap, 2.3 [review]), clear `lastDown` after a moved point or handle drag, fade the chip back in.
- `revertPenDrag()`: restore `drag.before` and drop the snapshot `penRemember` took for it (for a handle drag only
  if it had moved). Used by the pinch hunk A5.
- `penAwareUndo()`, `penAwareRedo()` (2.8), `penDeleteChosen()`, `penSetKind(kind)`, `penNudge(dx, dy)`.
- `togglePenMode()`: as today (`:5179-5196`), and turning it off goes through `cancelPenPath()` (so Undo can bring
  the path back while the note is valid).
- `penActionsRef.current` gains `undo`, `redo`, `deleteChosen`, `deselect`, `nudge`, `setKind`.

**A4 pointer down** (`:5330-5334`). Unchanged call site; on `wip/bugs` keep its `idleFinger()` line
(`wip/bugs:5631-5634`).

**A5 pinch** (`:5281-5287`). Replace the splice of a just-placed point with `revertPenDrag()`. And [review]: do not
call `abortActiveStroke()` (main `:5280`; on `wip/bugs` the `discardTouchStroke() || abortActiveStroke()` line,
`wip/bugs:5551-5553`) while `activePointerRef.current === PEN_PATH_POINTER_ID`: that stroke is a pen path inking
in slices (A3), not this finger's stroke, and aborting it would leave half a line. The pinch itself proceeds.

**A6 pointer up** (`:5473-5477`). `if (penRef.current.drag?.pointerId === event.pointerId) { penPointerUp(event); return; }`.

**A7 pointer leave** (`:4858-4864`). For a non-touch pointer with no pen drag: clear `hover`, `hoverClient`, the
label and `data-pen-hover`, set dirty.

**A8 painting keys** (`:10936-11028`). The pen branches return early when focus is on an interactive element (2.7);
the non-pen branches keep today's input/textarea/select rule (`:10941-10945`).
`Backspace` (`:10955-10960`) and `Delete` (`:11004-11009`): `deleteChosen()`. `Escape` (`:10998-11003`): deselect,
else cancel. Arrow keys: `nudge` when a point is chosen (they do nothing in the studio today [read: no `Arrow`
handler in `App.jsx`]); the step is 1 (Shift: 10) screen px along the arrow, mapped to document space with the
view's rotation and scale, `screenToWorld(v, a + d) - screenToWorld(v, a)` (2.7) [review]. Enter unchanged. A second small listener (or a branch before the modifier early return at
`:10938-10940`) `preventDefault`s `Alt` keydown and keyup while a path is open.

**A9 undo keys** (`:11404-11433`). `Ctrl/Cmd+Z` -> `penAwareUndo()`; `Ctrl/Cmd+Shift+Z` and `Ctrl+Y` ->
`penAwareRedo()`. Remove the inline `removeLast` branch (`:11417-11420`).

**A10 guide loop** (`:11053-11101`). Call the new `drawPenGuide` with `{ touchUi: layoutTier !== "desktop", hover,
hoverPoint, label }`. When the view signature changed and `hoverClient` is set, re-run the hit test so a wheel zoom
under a still cursor does not leave a stale highlight. After drawing, place the chip with `placeChip` (bounds from
`screenBounds`, keep-clear zones from `keepClearZones`, `previous` from `pen.chipAt` unless the view signature or
layout changed, chip size and obstacles from `penObstaclesRef`, box from the pen canvas client size) and write
`transform` and `data-where` only when the rounded position changed; on a change, store `pen.chipAt` with
`movedAt` and add `is-settling` to the chip for 300 ms (2.4) [review]. The loop is unchanged otherwise: it still runs
only while pen mode or symmetry axes are on, and paints only when dirty or the view moved.

**A11 measuring** (new `useLayoutEffect` next to A10). When `penUi`, `layoutTier`, `toolsOpen`, `showChat` or the
window size change: read `penChipRef.current.offsetWidth/offsetHeight` and the rects of visible
`[data-pen-avoid]` elements relative to the pen canvas into `penObstaclesRef`, then set `pen.dirty`.

**A12 markup** (`:12252-12286`). Keep the pen canvas line. Replace the bar with:

```
{penMode ? <PenPathChip chipRef={penChipRef} ui={penUi} touchUi={layoutTier !== "desktop"} mac={isMac}
            onDone={...commit} onCancel={...cancel} onKind={...setKind} onDelete={...deleteChosen} /> : null}
{penMode && hintStage < 2 && (hintStage === 0 || penUi.count >= 2) ? <PenPathHint ... /> : null}
```

Add `data-pen-avoid` to the zoom cluster root (`:12384`), the desktop undo button (`:12487`), the quick bar root
(`:13940`), and [review] the reaction picker (`:12357`), the compact Rooms button (`:11897`) and the chat pill
(`src/components/CanvasChat.jsx:259`, through a prop or by measuring `.cc-pill` in A11). The hint root carries it
too (6.5).

**A13 toolbar title** (`:12430`). `title="Pen path (P)"`.

**A14 undo and redo buttons** (`:12488-12491`, `:14031-14034`). `onClick={penAwareUndo}` and the `disabled` rule
of 2.8. [review] The two Redo buttons (`:11830`, `:13225`): `onClick={penAwareRedo}` and the Redo `disabled` rule of
2.8.

**A15 brush menu** (`:11619-11635`). Pass `penPath` to `BrushQuickMenu` unless `roomFingerPaint`. `onMode(true)`
turns pen mode on through `togglePenMode` (and closes the menu when `layoutTier !== "desktop"`); `onMode(false)`
turns it off.

**A16 quick bar Paint button** (`:13957-13965`). Pen nib and `Pen` while `penToolOn` (`:11551`).

**A17 hint state.** `const hintStage = inputPrefs.penTips` and `updateInputPrefs({ penTips })` (`:973-979`) from
the commit, the chip, and the hint's close button.

**A18 fingers during a pen session** [review] (main `:5322-5327`, `wip/bugs:5596-5600`). In the touch branch,
before `holdTouch(event)`: when `penToolLive()`, return as the Pen only branch does (no hold, no point,
no stroke; two fingers still pinch). Outside a pen session (no stylus in the last 60 s, `PEN_SESSION_MS`, `:395`)
fingers place points as in A4. Without this, `releaseHeldTouch` (`:4915-4932`) calls `startStroke` for the held
finger and paints a freehand dab in the middle of a pen path on an iPad that has just used its Pencil.

### 6.7 Other existing files

| File | Change |
|---|---|
| `src/utils/inputPrefs.js` | `penTips` (3.3); a line in the header comment (`:1-23`). |
| `src/utils/penPath.test.mjs` | Keep all seven tests; add the broken-handle test (10.1). |
| `src/components/BrushQuickMenu.jsx` | The `penPath` prop (6.5). |
| `src/App.css` | Delete the bar rules (6.5). |
| `src/studio-layout.css` [review] | On `wip/bugs` (commit `ee20cbd`) this file has `.pen-path-bar` offsets for the phone and tablet tiers (`wip/bugs:src/studio-layout.css:220-234`). Replace those selectors with `.pen-hint` (same offsets, 2.5). The first draft listed this file as "not touched", so step 7's `grep -n "pen-path-bar" src/` check could never have passed. |
| `scripts/view-and-shapes-verify.mjs` [review] | On `wip/bugs` its `penbar` section measures `.pen-path-bar` against `.zoom-controls`, `.mobile-quickbar`, `.reaction-picker` and `.studio-rooms-fab` (`wip/bugs:scripts/view-and-shapes-verify.mjs:458-480`). It would fail once the bar is gone. Point it at `.pen-chip` and `.pen-hint` (with points placed and with a point chosen), keep its seven sizes (390x844, 375x667, 320x568, 844x390, 820x1180, 1180x820, 1024x768) and its overlap list, and add `.cc-pill`. |
| `AGENTS.md` | The pen path paragraph (12.2). |
| `ARCHITECTURE.md` | One row in the key files map (12.2). |

Not touched: `server.js`, `server/*`, `src/hooks/useMultiplayer.js`, `src/utils/penInput.js`,
`src/hooks/useLayoutTier.js`, `src/utils/accountDeletion.js` / `wipeLists.js`, `.env.example`, `docker-compose.yml`,
`Dockerfile`.

---

## 7. Safety, privacy and honesty

### 7.1 The project rules, one by one

| Rule | How this feature keeps it |
|---|---|
| Anonymous-first | Nothing here reads the session; the whole feature works with PocketBase unset. Edit last path is the anonymous `/draw` drawing's feature. |
| No fake people or counts | Nothing is shown about people. |
| Kid safety first | No new text input, no contact, no new room capability; a pen path is a brush stroke under the room's own rules (`startStroke` applies watchers and ink-only at `:4281-4316`, room and layer locks through `beginInteraction` at `:4402`, kid_safe brush gating at `:4422-4430`). |
| Per-account stores erased | None added (3.4). |
| Browser stores in the wipe lists | No new key; the one field goes into a key that is already listed. |
| No secrets in the bundle | None involved. |
| Server imports only from `server/`, `src/data`, `src/utils` | Server unchanged; `penPath.js` stays in `src/utils`. |
| Env vars in `.env.example` and compose | None added. |
| Zero-warning lint | 10.1 runs `npm run lint`. |
| Phone width first | The chip and hint were measured at 360, 375 and 390 px (Appendix A), and in review at 320 px, where the chosen-point chip overflowed until the narrow rule of 2.4 (rows 21, 22). The hint sits above the portrait phone zoom pill (2.5). Inking no longer blocks a slow phone's main thread (6.6 A3). |
| Play money only | Nothing touches the economy. A re-inked path is one more finished stroke for the existing throttled Drop (`:11447-11455`, one per 4 s). |

### 7.2 Honesty about undo in rooms

Edit last path is offered only where Undo really removes the line for everyone who can see it: a local drawing
with no socket. In a room the line has already reached the server and every peer, and local undo only hides it on
the author's screen (`src/App.jsx:2609-2617`, `:2759-2770`), so reopening it there would put two lines in front of
friends. The spec does not pretend otherwise and leaves the room case to question 2.

### 7.3 Privacy

The path, the notes and the edit history are memory only and gone on reload. The single stored field says only how
far through the tips this device is.

---

## 8. Budgets and failure modes

### 8.1 Budgets [ran]

| Budget | Value | Measured |
|---|---|---|
| Points per path | 300 (`PEN_MAX_ANCHORS`) | Hit test 0.08 ms (Node) and hover handling 0.09 to 0.10 ms per move (Chromium) at 300 points; guide paint median 0.4 ms, p95 0.7 to 0.8 ms, max 1.9 ms |
| Samples per ink | 12,000 (`PEN_MAX_SAMPLES`), about 36,000 document px, nine widths of the 4,000 px page (`src/utils/layers.js:10`) | 48 ops; a 300-point wandering path is 4,393 samples, 19 ops, 3.1 ms to sample |
| Path edit history | 100 snapshots | 0.015 ms per snapshot at 300 points |
| Inking (main thread) [review] | about 8 ms of work per frame while inking (6.6 A3); no single task longer than the longest task of the same polyline painted freehand, plus 50 ms | Today's one-task replay in the real studio: 264 ms (Marker, 1x CPU) to 7.1 s (Watercolor 120, 6x); the same polyline freehand: longest task 72 ms to 1.0 s (Appendix A row 28) |
| Guide paint on a slow phone [review] | under 16 ms at 300 points | 6x CPU, 375 px touch, view moving every frame: median 3.0 ms, p95 6.9 ms, max 10.9 ms; touch hit test 0.62 ms; bounds and placement 0.31 ms (row 29) |
| Point insertion | exact | worst deviation 2.4e-12 px over 300 random splits; 0.02 ms at 300 points |

### 8.2 Failure modes

| What goes wrong | What happens |
|---|---|
| The replay is refused (locked room or layer, watcher, story page finished) | The path stays, toast (2.10); the status line in the rail says why. Unchanged logic (`:5106-5108`). |
| A long path spans more than 2,048 px | The stroke buffer commits in chunks (`ARCHITECTURE.md:181-183`), as any long stroke does; translucent brushes can show a seam. Unchanged. |
| The op bucket is nearly empty when Done is pressed | Ops beyond the bucket are dropped by the server (`server.js:5508`) and peers miss part of the line, as for any burst. The sample cap keeps a pen ink at 48 ops or fewer, against a bucket of 120, and inking in slices spreads them out at the pipeline's 150 ms cadence (4.). |
| The socket is closed when Done is pressed | `send` drops it (`src/hooks/useMultiplayer.js:276-281`), as for any stroke. Unchanged. |
| Alt-drag is taken by the window manager (some Linux desktops move windows on Alt-drag) | Nothing reaches the page. Every Alt gesture has a modifier-free route: the chip's Sharp/Smooth, the pull-out knobs, and a sharp point's handles moving alone. |
| A second finger lands mid-edit | `revertPenDrag()` puts the path back exactly; the view pinches (Appendix A row 18). |
| A second finger lands while a path is inking [review] | The view pinches; the pen stroke is not aborted (A5) and keeps inking. |
| Something ends the stroke while inking (frame or scene switch, scrub, painting permission taken away) [review] | `abortActiveStroke` keeps the part already painted and sends the end marker, as for a freehand stroke; the path closes; toast `Inking stopped part way.`; Undo takes the part off as one stroke. |
| A Clear, a layer action or an import while a path is inking [review] | They run (their buttons are not blocked); the stroke finishes on top of the result, as a freehand stroke held across them would, and the `inked` note is void because the history top changed. |
| The tool switches or pen mode turns off mid-path | The path is thrown away with a `cancelled` note; Undo brings it back and turns pen mode on again. On a reopened line: the path closes and the line stays off; Redo brings the line back (2.8) [review]. |
| Something else changes the history while a line is reopened [review] | Put back is no longer possible; the chip shows Cancel, toast `The old line can't come back now. Done inks this path.`; the path is still there (2.8). |
| The chip covers the spot where the next point should go | Much rarer after review: the chip keeps clear of every point, of the focus point and of the look-ahead, stays put while allowed, and lets taps through for 300 ms after it moves (2.4). In the 375 px probe, 2 next taps of 4,400 still landed on it (Appendix A row 25). Then the press lands on the chip: pan or zoom, or press Done and start a second path. Question 5 offers a fixed position instead. |
| A finger taps within 22 px of a point [review] | It chooses that point instead of adding one (or, within 400 ms of placing the newest point and on it, inks). Small detail needs zooming in (2.3). |
| Focus is on a toolbar button when the person goes back to the path [review] | The next canvas press blurs it, so the pen keys work again (2.7); before that press, Enter on the focused button presses only that button. |
| `inputPrefs` storage blocked | `loadInputPrefs` returns defaults (`inputPrefs.js:61-71`): the three-step hint shows each visit. |

---

## 9. Env and config

None. Every constant is at the top of `src/utils/penEdit.js` (6.3).

---

## 10. Test plan

Environment for every command:

```bash
export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH
export TMPDIR=<short scratch dir>        # Chrome needs a short socket path
export AI_COLORING_ENABLED=false OPENROUTER_API_KEY=
```

### 10.1 Unit tests (`node --test`, no server)

`test/pen-path-parity.test.mjs` (Appendix A rows 1 and 2; prototype `tests/pen.test.mjs:47-69`):

- 600 seeded random legacy paths (2 to 13 points, 40% sharp, handles up to ±300 px) x 4 option sets
  (`{}`, `{taper:false}`, `{closed:true}`, `{closed:true, taper:false, spacing:5}`): `samplePenPath` from
  `src/utils/penPath.js` and from `test/fixtures/penPath-2026-11.js` give identical JSON.
- The same nodes after `normalizeNode` (explicit mirrored `ix, iy`) give the same JSON as the fixture.
- Record: the 200-path, 4-set SHA-256 of the joined JSON under Node 22.17 is
  `6c717596fa992f2bc704f969601c2bac1d0f1f05b32b0788dd7977adbdbae5d4` (2,462,457 points), for both today's file and
  the proposed one (`design-scratch/pen/golden.mjs`). The test compares against the frozen fixture, not the hash,
  so a different Node version cannot fail it.

`src/utils/penPath.test.mjs`: the seven existing tests unchanged (they pass against the proposed sampler [ran]),
plus "a broken handle bends only its own side" (prototype `tests/pen.test.mjs:71-84`).

`src/utils/penEdit.test.mjs` (prototype `tests/pen.test.mjs:86-215`):

- Insertion keeps the curve: 300 random splits of curved segments, max deviation < 1e-9 px.
- Insertion on a straight segment: a sharp point with no handles; at `t = 0.5` on (0,0)-(100,0) it is (50,0); at
  `t = 0.25` it is (15.625, 0).
- `dragHandle` on a smooth point keeps the other handle in line and at its length; with `breakLink` the point
  becomes sharp and the other handle is untouched.
- `toggleKind`: smooth to sharp zeroes both handles; sharp to smooth on (0,0)-(100,100)-(200,0) gives a horizontal
  tangent with handles of a third of the neighbor distance.
- `autoSmooth` at an open end follows its only segment.
- `deleteAnchor` under three points reopens a closed path.
- `hitTest`: the first point of a closable path reports `close`; the middle of a segment reports the line; 40 px
  off it reports none; touch reach catches 12 px off; a chosen sharp point offers pull-out knobs; a real handle
  beats the line under it.
- `placeChip`: above, below, docked; always inside 8 px; docked above an obstacle in the bottom strip; a top-right
  obstacle pushes it below.
- [review] `placeChip` revised rules (2.4): never touches a keep-clear zone (every point, the focus point, the
  look-ahead); keeps the `previous` position while allowed and within 96 px of the bounds, and drops it when it is
  not; the dock stacks above the hint *and* the zoom pill when both reach the bottom strip; a docked chip that would
  cover the focus point goes to the top dock. A replay of `review/chip-collide-final.mjs`' 400 seeded walks at 375 x
  603 with a 64 px bottom obstacle: no more than 4 next taps of 4,400 land on the chip and no more than 120
  placements move it (the probe measured 2 and 80).
- [review] `keepClearZones`: the look-ahead circle sits at newest + last step with radius max(30, 0.75 × step), and
  is absent when a point is chosen or the path is closed.
- `isDoubleDown`: time, distance and pointer type limits.
- `normalizeInputPrefs`: `penTips` keeps 0, 1, 2 and turns `3`, `-1`, `"2"`, `null` into 0 (add to an existing or
  new `test/input-prefs.test.mjs`).

Server consumers of the sampler, unchanged output:
`node --test test/bot-doodles.test.mjs test/room-bots-pure.test.mjs test/room-bots-engine.test.mjs test/ai-buddy-plan.test.mjs`.

Then `npm run lint` and `npm run build`.

### 10.2 Integration

No server change, so no new server test. `scripts/pen-path-verify.mjs` (10.3) covers the wire: it counts the
`op` frames a context sends.

### 10.3 Playwright checklist (`scripts/pen-path-verify.mjs`)

Build and serve the way `scripts/buddy-ui-verify.mjs` does (a scratch runtime, `vite build` with
`configFile: false`, `server.js` on a port the OS hands out with its own `DATA_DIR`, `PB_URL=''`), never port 8787,
8090 or 8931. Sizes: 375 x 667 and 390 x 844 (touch, `isMobile`), 1024 x 768 with touch (tablet tier), 1440 x 900
(mouse). Touch drags and pinches go through CDP `Input.dispatchTouchEvent` (`design-scratch/pen/run-proto.mjs`
shows how). Anonymous build; `/draw` for local items, `/join/<CODE>` with two contexts for room items.

Desktop (1440):

1. `P`, then click, drag, click: three points, middle one smooth; the hint shows ticks on steps 1 and 2; the chip
   reads `Cancel` `✓ Done`, sits beside the path and inside the canvas.
2. Hover the first point: cursor `pointer`, `Close shape` label; hover the line: cursor `copy`, `Add a point`
   label; hover empty canvas: rubber band.
3. Click the middle point: the chip shows `Sharp` `Smooth` bin `✕` `✓ Done`; `Sharp` drops its handles;
   `Smooth` brings them back in line.
4. Alt-drag one handle: that point becomes sharp, the other handle does not move.
5. Click the line: a point is added there and chosen; Delete removes it.
6. Drag a point, then Ctrl+Z: it is back where it was. Ctrl+Shift+Z: moved again.
7. Esc with a point chosen lets go of it; the path stays.
8. Double-click on empty canvas: the path is inked (4 points), the hint fades and does not come back after a reload.
9. Three points, click the first: the shape closes and stays editable; `Done` inks it.
10. Room, two contexts: no `op` frame leaves A while the path is edited (points, handles, inserts, deletes, undo);
    on Done, A sends one stroke (one `strokeId`, `end: true` on the last op) and B's canvas changes once.
11. Room: `Cancel` with 3 points, then Undo: the path is back; Undo again: it goes away with no toast; Undo again:
    the stroke before it is undone (canvas).
12. Room: Undo straight after Done undoes the stroke as today and does not reopen the path.
13. `/draw`: Undo straight after Done reopens the path with `Put back` in the chip and the toast; move a point,
    Done: one stroke on the canvas (the original is gone). Again: Undo, `Put back`: the original line is back.
14. A focused chip button: Enter presses that button only.
15. 300 points (script): the 301st click shows the toast and adds nothing.

Phone (375, 390) and tablet (1024 touch):

16. Size pill, `Draw with`, `Pen path`: the menu closes, the Paint button reads `Pen`, the hint says `Tap`.
17. Three taps, three sharp points; tap the middle point: the chip with point tools is fully on screen (8 px
    margins), not under the quick bar.
18. Drag the hollow knob: one side bends, the point stays sharp.
19. Press on a point, move it, land a second finger and pinch: the point is back, the view zoomed.
20. Double-tap on empty canvas: the path is inked.
21. The quick bar Undo mid-path steps back a path change, never the stroke underneath.
22. Finger-paint room: no `Draw with` row, `P` does nothing.

Added in review:

23. Desktop: click Zoom in, then place three points on the canvas: `document.activeElement` is not a button, and
    Enter inks the path (2.7).
24. `/draw`: ink a path; Undo (line off, path open, `Put back`); Undo again: the path closes, the line stays off;
    Undo again: the stroke before it comes off; Redo twice: both come back in order (2.8).
25. `/draw`: ink a path; Undo; press the top bar `Redo` (desktop) or the Actions `Redo` (375): the line is back and
    the path is closed, exactly one copy of the line (compare canvas hashes with a plain ink); Esc on a reopened
    line leaves the line off.
26. `/draw`: ink a path; Undo; open the layer panel and add a layer: the chip shows `Cancel` and the toast
    `The old line can't come back now. Done inks this path.`; Done inks one line.
27. `/draw` with `isExportingVideoRef` forced true (script): Undo right after Done neither reopens the path nor
    removes the line.
28. Phone (375): three taps 15 px apart at fit zoom: the second and third choose the previous point instead of
    adding one; after zooming in they add points (2.3).
29. Tablet (1024 touch): a `pointerType: "pen"` dab, then pen-path mode and a one-finger tap within 60 s: no point,
    no paint (`historyCount` unchanged); a stylus tap places a point (A18).
30. Phone (375) and desktop: Done on a 6-point path with Watercolor at size 120 under
    `Emulation.setCPUThrottlingRate` 4: the chip shows `Inking…`; no `longtask` entry during inking is longer than
    the longest one recorded while painting the same polyline freehand plus 50 ms (method:
    `design-scratch/pen/review/real-vs-freehand.mjs`); canvas pixels equal those of the same path inked by today's
    synchronous replay (hash) (6.6 A3).
31. Room, two contexts: start inking a long path in A, land a two-finger pinch in A mid-ink: A's view zooms, the
    stroke completes, B receives one `strokeId` ending with `end: true`.
32. Phone 320 x 568: the chosen-point chip and the hint are inside 8 px margins (2.4).
33. Every compact size of `wip/bugs`' `penbar` check: the chip (with and without a chosen point) and the hint
    overlap none of `.zoom-controls`, `.mobile-quickbar`, `.reaction-picker`, `.studio-rooms-fab`, `.cc-pill`, and
    each other.
34. Desktop: add points steadily upward 40 px apart, then in a circle: the chip never moves under the pointer's next
    click position, and a click within 300 ms of the chip moving lands on the canvas, not on a chip button (2.4).
35. A rotated room view (`rot` 30°): Right arrow moves the chosen point right on screen (2.7).

Every size: no horizontal scroll; the chip and the hint never overlap each other or the quick bar; reduced motion
removes the fades. Screenshots of items 1, 3, 9, 13, 17 and 19 at 375 px and 1440 px.

---

## 11. Work breakdown

Branch `feature/pen-edit` from `wip/bugs` (or from `main` once `wip/bugs` is merged). Every step ends with
`npm run lint`, `npm run build` and its tests; after every step the studio works, with the old behavior until step 6.

1. **Freeze and extend the sampler.**
   Files: `test/fixtures/penPath-2026-11.js` (copy of `src/utils/penPath.js:1-110` at the branch point, before any
   edit), `test/pen-path-parity.test.mjs`, `src/utils/penPath.js` (`inHandleOf`, `segmentPairs` export, header),
   `src/utils/penPath.test.mjs` (broken-handle test).
   Tests: `node --test src/utils/penPath.test.mjs test/pen-path-parity.test.mjs`, then the four server test files in
   10.1.
   Check: parity passes; `git diff --stat server/` is empty; `grep -n "^import" src/utils/penPath.js` is empty
   [review].

2. **Move the guide drawing.**
   Files: `src/utils/penGuide.js` (today's `drawPenGuide` moved as is, then reading `inHandleOf`), `src/App.jsx` A1
   import only.
   Tests: build; open `/draw` at 1440, `P`, place points: the guide looks exactly as before (screenshot compare).
   Check: `grep -n drawPenGuide src/utils/penPath.js` finds nothing.

3. **Editing model.**
   Files: `src/utils/penEdit.js`, `src/utils/penEdit.test.mjs`.
   Tests: `node --test src/utils/penEdit.test.mjs`.
   Check: no import from React, DOM globals or `App.jsx` (`grep -n "window\|document" src/utils/penEdit.js` is empty).

4. **Tips flag.**
   Files: `src/utils/inputPrefs.js`, input-prefs test.
   Tests: the `penTips` cases in 10.1.
   Check: `grep -rn "localStorage" src/utils/inputPrefs.js` shows only the existing key.

5. **Guide drawing for editing.**
   Files: `src/utils/penGuide.js` (2.3 and 2.6 visuals, `touchUi`, `hover`, `label`).
   Tests: build. Visual check through step 6.
   Check: draws nothing when `nodes` is empty; no layer or `mpRef` access.

6. **Controller in App.jsx.**
   Files: `src/App.jsx` A2, A3 (including inking in slices and the blur on a canvas press), A4, A5 (including the
   no-abort guard), A6, A7, A8, A9, A10 (drawing part).
   Tests: 10.3 items 1 to 10, 14, 15, 23, 30, 31 and 35 with the old bar still in place (it reads `penUi.count`).
   Check: item 10 (no ops before Done, one stroke after) passes in a room; the anonymous `/draw` path works;
   item 30's longest-task bound holds at 4x CPU [review].

7. **Chip and hint.**
   Files: `src/components/PenPathChip.jsx`, `src/components/PenPathHint.jsx`, `src/components/pen-path.css`,
   `src/App.jsx` A10 (placement), A11, A12, A13, A17; `src/App.css` (delete the bar rules);
   `src/studio-layout.css` and `scripts/view-and-shapes-verify.mjs` (6.7) [review].
   Tests: 10.3 items 1, 3, 8, 9, 14, 16, 17 at all four sizes, 32, 33 and 34; the overlap checks;
   `node scripts/view-and-shapes-verify.mjs penbar` (its own runtime, an OS-assigned port).
   Check: no horizontal scroll at 320, 360, 375 and 390; `grep -rn "pen-path-bar" src/ scripts/` is empty.

8. **Undo integration and edit last path.**
   Files: `src/App.jsx` A3 (`penAwareUndo`, `penAwareRedo`, `penPutBack`, notes), A9, A14 (Undo and Redo buttons).
   Tests: 10.3 items 6, 11, 12, 13, 21 and 24 to 27.
   Check: in a room, Undo after Done never reopens the path; in `/draw` it does.

9. **Touch entry points.**
   Files: `src/components/BrushQuickMenu.jsx`, `src/App.jsx` A15, A16, A18.
   Tests: 10.3 items 16 to 22, 28 and 29.
   Check: the quick bar still has eight items and fits at 360 px.

10. **Docs and final pass.**
    Files: `AGENTS.md`, `ARCHITECTURE.md` (12.2).
    Tests: all of 10.1, `npm run lint`, `npm run build`, the whole of 10.3.
    Check: screenshots listed in 10.3 captured at 375 and 1440 px.

Steps 1 to 4 are independent of each other. Step 8 can be dropped (paths are then still editable before inking, and
Undo stays as today apart from stepping back path changes); step 9 can be dropped (desktop only, as today).

### Files this feature owns (new)

```
src/utils/penEdit.js
src/utils/penEdit.test.mjs
src/utils/penGuide.js
src/components/PenPathChip.jsx
src/components/PenPathHint.jsx
src/components/pen-path.css
test/fixtures/penPath-2026-11.js
test/pen-path-parity.test.mjs
scripts/pen-path-verify.mjs
```

### Existing files this feature touches (for merge planning)

| File | Hunks | Collision risk |
|---|---|---|
| `src/App.jsx` | A1 to A17 | High. `wip/bugs` edits the same pointer handlers (its `idleFinger`, pinch and locked-layer hunks are at `wip/bugs:5470-5640`, `:5749-5800`); base on it. A3 replaces one contiguous block. |
| `src/utils/penPath.js` | sampler, exports, `drawPenGuide` removed | Low: no other branch touches it. Server files import it. |
| `src/utils/penPath.test.mjs` | one test | Low. |
| `src/utils/inputPrefs.js` | one field | Low. |
| `src/components/BrushQuickMenu.jsx` | one optional prop and two rows | Low. |
| `src/App.css` | delete `:3449-3487` | `wip/bugs` edits `App.css` (20 lines) elsewhere; no overlap at these lines [read: its hunks]. On `wip/bugs` the block sits 4 lines lower (`.pen-path-bar {` at `wip/bugs:src/App.css:3453`). |
| `src/studio-layout.css` [review] | `.pen-path-bar` -> `.pen-hint` | Exists only on `wip/bugs` (`ee20cbd`); building on `main` instead would leave nothing to replace, and the hint offsets of 2.5 are then added fresh. |
| `scripts/view-and-shapes-verify.mjs` [review] | `penbar` section | Exists only on `wip/bugs`; same note. |
| `AGENTS.md` | one paragraph | Low. |
| `ARCHITECTURE.md` | one table row | Low. |

---

## 12. Copy notes (for the single docs pass after all features merge)

### 12.1 Facts that must be true wherever the pen path is mentioned

- It is on every tier: desktop toolbar button and `P`; Size pill, `Draw with`, `Pen path` on phone and tablet.
- Done, double-click / double-tap, or Enter inks it; Cancel or Esc throws it away; clicking the first point closes
  the shape without inking it.
- Points can be moved, switched between sharp and smooth, added on the line and deleted before inking.
- Inking makes one ordinary brush stroke; nothing is sent while the path is being edited.
- Undo after Done reopens the path only in a drawing that is not shared (`/draw`); a second Undo (or Esc) leaves
  the line off, and Put back or Redo brings it back.
- Never say a pen line can be "taken back" or "edited" in a room: there, Undo hides it only on your own screen
  (next bullet) [review].

### 12.2 Exact sentences per file

`AGENTS.md:51-55`, replace the paragraph with:

> - **Pen path tool** (desktop toolbar / brush menu "Draw with" on every tier / `P`): an editable Bezier guide in
>   `src/utils/penPath.js` (sampling, shared with the server), `src/utils/penEdit.js` (editing model),
>   `src/utils/penGuide.js` (drawing), `PenPathChip` / `PenPathHint`, and the `pen*` handlers in `App.jsx`.
>   The guide never touches a layer or the wire; finishing it replays sampled points through `startStroke` /
>   `continueStroke` / `finishStroke` (a few batches per animation frame, so a long path never freezes the page),
>   so it is an ordinary brush stroke to undo, peers and room rules. Keep it that way. Nodes may carry their own incoming handle (`ix, iy`); without it the handle mirrors `ox, oy`, which is all
>   the server ever builds.

`ARCHITECTURE.md` "Key files map" (`:482-494`) lists only a few `src/utils` files and none of the pen ones; add a
row: `` | `src/utils/penPath.js` / `penEdit.js` / `penGuide.js` | Pen path: sampling (shared with the server), editing model, guide drawing | ``.

### 12.3 Strings that live in code and need no docs edit

All of 2.4, 2.5, 2.6 and 2.10.

### 12.4 Seen in passing (older than this feature, not fixed here)

- The studio status line lives only in the tool rail (`src/App.jsx:13212`), so refusals that only `setStatus`
  (`beginInteraction`, `:4199-4278`; `paintGate`, `:1280-1290`) are invisible on a phone with the sheet closed.
- The rail drawer's own button is also labeled `Done` (`:13208`); both can be on screen on a phone with the sheet
  open. They look different (the chip's is blue with a tick).
- [review] In a room, Undo takes your stroke off **your own screen only**: no undo message reaches the server
  (`useMultiplayer.js` has only `undo_clear`, `:313`; `server.js:4889`, `:5963`), so friends, spectators and the
  room's history keep it, and it comes back for you on reload. The undo buttons say "Undo my last stroke ...,
  nobody else's" (`src/App.jsx:12492-12493`, `:14035-14036`), which a child can read as "removed for everyone".
  Older than this feature, not changed here, but the single docs pass should not describe room Undo as removing
  a line for friends, and the owner may want the button title to say "on your screen".

---

## 13. Open questions for the owner (each with the default the build uses)

1. **Does clicking the first point ink the shape?** **Default: no.** It closes the shape and keeps it editable;
   Done (or double-click) inks it. Today it inks at once (`src/App.jsx:5128-5134`). One more click, in exchange
   for being able to fix a closed shape.
2. **Edit last path in rooms.** **Default: not in v1** (local drawings only). Doing it in rooms needs a new
   WebSocket message ("take back my last stroke"), a server rule for who may take back which op (the author, only
   their newest stroke, within N seconds), a history rewrite and a resync for every peer, and a decision about
   strokes friends have painted over since. Worth its own spec if pen users ask.
3. **Should a plain click on an already chosen point switch it?** **Default: no** (Alt-click and the chip switch).
   Yes would match the brief's wording, but a slightly-too-short drag would change a point's shape.
4. **Where the pen path lives on phones.** **Default: the brush menu row** (two taps from the quick bar). A quick
   bar button would need a ninth slot the bar does not have (`src/quick-stroke.css:472-478`).
5. **Chip position.** **Default: beside the path** (above, else below, else docked at the bottom, else at the top),
   staying put while you add points and keeping clear of every point and of where the next point is likely to go
   (2.4, revised in review). Alternative: always docked at the bottom centre, which never covers the drawing but sits
   further from the hand.
6. **Limits.** **Default: 300 points per path, 12,000 samples per ink.** Both are constants in `penEdit.js`.
7. **Tips.** **Default: the three-step hint until the first ink, then one editing line once, then nothing**, stored
   in the existing input-prefs key. `✕` on the three steps moves on to the editing line; `✕` on that ends the tips.
   Alternative: `✕` on the three steps ends all tips at once.
8. **Smooth handles.** **Default: dragging one handle of a smooth point keeps the other in line at its own length**
   (Illustrator's behavior). Alternative: mirror the length too (symmetric), which is what a newly dragged point
   already does.
9. **Fingers on a tablet that has just used a stylus, in pen-path mode** [review]. **Default: a lone finger does
   nothing** (as with Pen only): the stylus places points, two fingers move the page, and a finger still presses
   the chip. Alternative: fingers place points too, which risks a resting palm adding stray points (the palm
   heuristics only ignore touches in the 1.5 s after the stylus moved).
10. **Leaving a reopened line in `/draw`** [review]. **Default: Esc, a second Undo, P or another tool leave the line
    off** (the Undo stands; Put back or Redo brings it back). Alternative: every exit puts the line back, which is
    what the first draft did; it makes a pen line in `/draw` impossible to undo, so it is not recommended.

Follow-ups, not in v1: a live ink preview while editing; edit last path in rooms (question 2); reopening any older
pen stroke; saving a path as a stamp.

---

## Appendix A. What was measured or probed [ran]

Node 22.17.0 and Playwright 1.61.1 (Chromium build 1228, headless). The prototype was served by
`design-scratch/pen/serve.mjs` on an OS-assigned port. Nothing in the repo was changed.

| # | Check | Result |
|---|---|---|
| 1 | Proposed sampler vs today's, 600 seeded legacy paths x 4 option sets | 2,400 of 2,400 identical (JSON) |
| 2 | Same paths as explicit mirrored nodes (`normalizeNode`) | 500 of 500 identical |
| 3 | Golden hash, 200 paths x 4 sets: today's `src/utils/penPath.js`, the copy `penPath.orig.js`, the proposed `penPath.next.js` | All `6c717596...dbae5d4`, 2,462,457 points; the buddy's oval node shape (`server/aiBuddyPlan.js:158-166`) identical too |
| 4 | The repo's 7 `penPath.test.mjs` tests against the proposed sampler | 7 pass |
| 5 | Editing model unit tests (`tests/pen.test.mjs`) | 12 pass; insertion worst deviation 2.37e-12 px over 300 splits |
| 6 | Hit test (Node), 20 / 100 / 300 points, random pointer, mouse, a point chosen | 0.017 / 0.033 / 0.083 ms; on the curve with touch reach 0.007 / 0.008 / 0.023 ms |
| 7 | Sampling, 20 / 100 / 300 wandering points (60 px steps) | 0.29 / 1.38 / 3.08 ms; 335 / 1,699 / 4,393 samples; 3 / 8 / 19 ops at 256 points per op |
| 8 | Snapshot / insert at 300 points | 0.015 ms / 0.020 ms |
| 9 | Chip with a chosen point (Sharp, Smooth, bin, ✕, Done), 44 px buttons, 375 x 667 | 311 px wide, x 35..346, placed below the path |
| 10 | Same at 360 x 640 (4 px gaps under 380 px) | 311 px, x 35..346 (8 px margins kept) |
| 11 | Same at 390 x 844 | 337 px, x 22..359 |
| 12 | Hint, first version (`left: 50%`, `translateX(-50%)`, `nowrap`) | Overflowed: 377 px wide at 375 (x -1..376), also at 360 and 390 |
| 13 | Hint, fixed layout (left/right 8 px, auto margins, wrapping) | Inside 8 px margins at 360, 375 and 390; 52 px tall (two lines) |
| 14 | Guide paint, 300 points, a point chosen, 121 frames, 1280 x 800 | median 0.4 ms, p95 0.7 to 0.8 ms, max 1.6 to 1.9 ms (two runs) |
| 15 | Hover handling, 300 points, 500 synthetic moves | 0.090 to 0.098 ms per move |
| 16 | Desktop interaction checks D1 to D13 (click / drag / click; hint ticks; chip beside the path; Close shape and Add a point labels; rubber band; choose; Alt-drag breaks; Smooth / Sharp; insert on the line; Delete; drag + Ctrl+Z; Esc; double-click inks; hint gone; close keeps editing; Done inks; Alt-click switches; Shift+Arrow nudges 10 px) | 20 of 20 pass |
| 17 | Touch at 375 x 667: three taps; hint fits; tap chooses; hollow knob bends one side; chip Smooth; double-tap inks; tap first point closes; Done inks | All pass |
| 18 | Touch at 375 x 667: press on a point, move it 24 px, land a second finger and pinch | Point back exactly where it was; view scale 0.350 to 0.708 |
| 19 | Whole browser run (`run-proto.mjs`) | 37 of 37 checks pass |

Rows 20 to 29 were run by the review (2026-11-26), scripts and output in `design-scratch/pen/review/`. Rows 26 to 28
ran against the real 06b3cfe build (the scratch copy `scratchpad/base-06b3cfe`, `server.js` with `PORT=0`, a
scratch `DATA_DIR`, accounts, AI and billing unset, started by `review/start-base.sh`), anonymous `/draw` at 1440 x
900, headless Chromium with a software canvas, so absolute times run higher than on a device with a GPU canvas; the
ratios are the finding.

| # | Check | Result |
|---|---|---|
| 20 | Re-run of the architect's checks | `tests/pen.test.mjs` + `tests/repo-penPath.test.mjs` 19 of 19 pass; golden hash `6c717596...dbae5d4` (2,462,457 points) for today's `src/utils/penPath.js`, `penPath.orig.js` and `penPath.next.js`; `penPath.orig.js:1-110` byte-identical to today's file; `run-proto.mjs` 37 of 37 (`review/run-proto.rerun.txt`) |
| 21 | Chosen-point chip at 320 x 568, touch (`review/proto-320.mjs`) | 311 px wide, x 8..319: **past the 8 px margin**; hint fits (8..312, 52 px) |
| 22 | Same with the narrow rule of 2.4 (`review/proto-narrow/`, `review/proto-320-fixed.mjs`) | 289 px wide, x 16..305 at 320; 360 unchanged (311 px, x 25..336) |
| 23 | First-draft placement, 400 seeded tap-by-tap walks of 12 steps (30 to 90 px) plus a star, circle, spiral, upward zigzag and house (`review/chip-collide.mjs`) | 375 x 603 with a 64 px bottom bar: 33 of 4,400 next taps land on the chip, 19 of 400 walks hit it at least once, the chip moves on 1,332 taps (circle12: 1 hit, 7 moves of 10). 1440: 3 hits, 2,814 moves |
| 24 | Look-ahead and sticky (`review/chip-collide2.mjs`) | 375: 1 hit, 80 moves. 1440: 0 hits, 35 moves |
| 25 | Plus every point kept clear and sticky only within 96 px (`review/chip-collide3.mjs`, `chip-collide-final.mjs`) | 375: 2 hits, 80 moves. 1440: 0 hits, 35 moves |
| 26 | Real studio: P, click Zoom in, click the canvas twice (two pen points) (`review/real-probe.mjs`) | `document.activeElement` stays the Zoom in button: a `preventDefault`ed `pointerdown` on the canvas does not move focus |
| 27 | Real studio: today's synchronous `commitPenPath`, time inside the Enter `keydown` (`review/real-timing.mjs`): a 6-point zigzag and a 14-point zigzag across the canvas | Marker size 8: 306 / 328 ms at 1x CPU, 1,389 / 2,038 ms at 6x. Marker 120: 407 / 575, 2,355 / 3,789. Watercolor 8: 584 / 852, 3,264 / 5,735. Watercolor 120: 1,086 / 1,856, 6,582 / 11,529 |
| 28 | Real studio: the same 6-point polyline painted freehand (40 mouse steps a segment) vs inked as a pen path; longest `longtask` (`review/real-vs-freehand.mjs`) | freehand / pen: Marker 8 at 1x 130 / 264 ms, at 6x 437 / 1,515; Marker 120 at 1x 72 / 443, at 6x 458 / 2,880; Watercolor 8 at 1x 185 / 725, at 6x 1,019 / 3,355; Watercolor 120 at 1x 188 / 1,137, at 6x 1,018 / 7,122 |
| 29 | Prototype at 375 x 667 touch, CPU 6x, 300 points with one chosen, view moving every frame (`review/proto-lowend.mjs`) | guide paint median 3.0 ms, p95 6.9, max 10.9 (52 frames); touch `hitTest` 0.62 ms; `screenBounds` + `placeChip` 0.31 ms |

Screenshots: `design-scratch/pen/shots/` (`desktop-chosen.png`, `desktop-hover-segment.png`, `desktop-300.png`,
`phone-375x667-chosen.png`, `phone-375x667-hint.png`, `phone-375x667-closed.png`); review:
`design-scratch/pen/review/` (`proto-320-chosen.png`, `proto-narrow-320-chosen.png`, `real-draw-1440.png`,
`real-timing-last.png`).

What the prototype does not cover: the real stroke pipeline, the WebSocket, `historyRef` and the notes of 2.8, the
brush menu row, obstacles measured from real studio chrome (it uses a fake quick bar), a real iPad or Android
device, and Alt-drag under a Linux window manager. Those are 10.3 items.

---

## Appendix B. Hunk anchors on `main` and on `wip/bugs`

Found by content in `git show wip/bugs:src/App.jsx` (14,919 lines) [read].

| Anchor | `main` | `wip/bugs` |
|---|---|---|
| `import { constrainAngle, drawPenGuide, samplePenPath }` | 38 | 38 |
| `const PEN_PATH_POINTER_ID` | 380 | 389 |
| `const penRef = useRef` | 898 | 954 |
| `const [penNodeCount, setPenNodeCount]` | 1108 | 1172 |
| `const pushHistory = useCallback` | 2687 | 2780 |
| `const undo = useCallback` | 2759 | 2856 |
| `const getPoint = useCallback` | 3841 | 3970 |
| `const startStroke = useCallback` | 4279 | 4412 |
| `const handleCanvasPointerLeave` | 4858 | 5100 |
| `// ---- Pen path tool ----` | 5031 | 5300 |
| `const commitPenPath` | 5068 | 5337 |
| `const penPointerDown` | 5117 | 5386 |
| `const penPointerMove` | 5152 | 5421 |
| `const togglePenMode` | 5179 | 5448 |
| `penActionsRef.current = {` | 5199 | 5468 |
| `const handleCanvasPointerDown =` | 5201 | 5470 |
| pinch "had just placed a pen point" | 5282 | 5555 |
| `if (penToolLive()) {` (down, move) | 5330, 5430 | 5629, 5735 |
| `const handleCanvasPointerUp =` | 5444 | 5749 |
| pen drag release in pointer up | 5473 | 5790 |
| `case "Backspace":` | 10955 | 11469 |
| `case "Escape":` / `case "Delete":` / `case "Enter":` / `case "p":` | 10998 / 11004 / 11010 / 11016 | 11512 / 11518 / 11524 / 11530 |
| tool change cancels the path | 11030 | 11544 |
| guide loop (`drawPenGuide(ctx, pen, toScreen)`) | 11091 | 11605 |
| Ctrl+Z mid-path `removeLast` | 11418 | 11932 |
| `const penToolOn =` | 11551 | 12065 |
| `const onPaintButton` | 11591 | 12105 |
| `const quickPopover =` | 11616 | 12130 |
| `<canvas ref={penCanvasRef}` / `className="pen-path-bar"` | 12252 / 12254 | 12766 / 12768 |
| zoom-pen button class / title | 12427 / 12430 | 12941 / 12944 |
| `className="undo-fab"` | 12489 | 13003 |
| quick bar Paint `onClick={onPaintButton}` | 13960 | 14474 |
| `className="qb-btn qb-undo"` | 14032 | 14546 |
| [review] `const abortActiveStroke = useCallback` | 4712 | 4954 |
| [review] `const releaseHeldTouch` | 4915 | 5165 |
| [review] pinch `abortActiveStroke()` (A5 guard) | 5280 | 5551-5553 (`discardTouchStroke() \|\| abortActiveStroke()`) |
| [review] pen-session hold `if (penAt > 0 && now - penAt < PEN_SESSION_MS)` (A18) | 5323 | 5596 |
| [review] Redo buttons `onClick={redo} disabled={redoCount === 0}` (A14) | 11830 / 13225 | 12344 / 13739 |
| [review] `className="studio-rooms-fab"` / `reaction-picker` (A12) | 11897 / 12357 | 12411 / 12871 |

---

## Review log (independent critic, 2026-11-26)

The original spec is at `design-scratch/pen/review/pen.before-review.md` (sha256 `4b4a9c9e…66cd768800fc7`). Every
review probe, its output and its screenshots are in `design-scratch/pen/review/`. Nothing in the repository or under
`/home/craig/Projects/happypaint` was edited; the real-studio probes ran the scratch copy `scratchpad/base-06b3cfe`
on an OS-assigned port with a scratch data dir and accounts, AI and billing unset; no paid API was called; no `.env`
file was read.

### What I checked

1. **Every `path:line` reference** against `06b3cfe` and `wip/bugs` (`437487f`): the pen block, `commitPenPath`,
   `startStroke`/`continueStroke`/`finishStroke`, `pushHistory`/`undo`/`redo`, `getPoint`'s `world` shortcut, the
   pointer routing and pinch, the key handlers, the guide loop, the markup, the quick bar, `inputPrefs.js`, the wipe
   lists (both branches), the server limits (`server.js:107-108`, `:1352-1363`, `:2059`, `:5508`), `undo_clear`,
   the checkpoint file list, the Dockerfile copies, `useMultiplayer.send`, the CSS rules, `DESIGN-DIRECTION.md:81`,
   `ARCHITECTURE.md`, `AGENTS.md:51-55`, `FilmStrip.jsx`, `BrushQuickMenu.jsx`, and Appendix B's anchors on both
   branches. They hold. Corrected or added: `:2701` (the redo clear), `:4712-4742`, `:11030-11038`, and the new
   anchors above.
2. **The prototypes, re-run**: 19 of 19 unit tests, the golden hash on all three sampler files, and 37 of 37 browser
   checks pass (row 20). `penPath.orig.js:1-110` is byte-identical to today's file. `x + (-y)` is exactly `x - y` in
   IEEE arithmetic, so the parity claim is sound, not only measured.
3. **Server and old clients**: the three server imports of `samplePenPath` and the painter-job whitelist
   (`server/roomBots.js:643-653`), which drops `ix, iy` (so nothing a client sends can use them); nothing new on the
   wire, so old bundles see identical ops; an old bundle's `normalizeInputPrefs` drops `penTips` (3.3).
4. **Anonymous path and account deletion**: nothing reads the session; the only stored field lives in
   `happypaint:input-prefs:v1`, which is in both wipe lists; `wip/bugs`' wipe-list test scans `src/` for
   `setItem`, so a stray new key would fail it. No server rows.
5. **Safety, moderation, abuse and cost**: a pen ink is an ordinary brush stroke under the room's own rules and the
   NSFW watcher (`markChanged`); no text, no contact, no AI, no money (the play-money Drop is the existing throttled
   one per finished stroke). The sample cap bounds ops per ink; slicing spreads them out. No new attack surface.
6. **Merge collisions**: `wip/gate` touches no file here. `wip/bugs` does, in two files the draft missed (6.7).
7. **Phone widths, real studio and low-end CPUs**: probes in rows 21 to 29.

### What I changed, and why

1. **Undo of an edited-then-reopened line (2.8, 1, 13 Q10).** As written, every exit from a reopened line put it
   back, including a second Undo, and Put back renewed the note, so Undo, Undo, Undo cycled forever: in `/draw` a pen
   line could not be undone. Now a second Undo, Esc, P or another tool close the path and leave the line off; Put back
   or Redo bring it back. Also: reopen only if `undo()` really undid (it silently refuses during video export, history
   replay or `paintGate`); drop the reopen honestly when something else clears the redo stack; route the two Redo
   *buttons* through `penAwareRedo` (the draft routed only the keys, so the Redo button on a reopened line inked a
   second copy on Done). Put back's title no longer says Esc.
2. **Cancelled-path Undo after P or a tool switch (2.8, 2.7).** The toast promised "Undo brings it back", but the
   rule required pen mode on, which P and a tool switch had just turned off. Undo now restores the path and turns pen
   mode back on while the note is valid.
3. **Keys after a toolbar click (2.7, A3, 10.3 item 23).** The new "pen keys ignore a focused button" rule assumed a
   canvas press moves focus. It does not: measured in the real studio, focus stays on the last button (row 26), so
   Enter, Delete, Esc and the arrows would have stopped working after almost any toolbar click. Every pen press now
   blurs a focused control first.
4. **Inking froze the page (A3, 8.1, 8.2, 10.3 items 30 and 31, 1 rejected alternatives).** The draft budgeted the
   sampler (3.1 ms) but not the replay. In the real studio today's one-task replay blocks the main thread 2 to 7
   times longer than the worst moment of the same polyline painted freehand (row 28; for example 7.1 s against 1.0 s
   for Watercolor at size 120 under 6x CPU). Since the feature now reaches phones, Done inks in slices of about 8 ms
   a frame, through the same three functions; inputs that could disturb it are ignored or deferred; a pinch must not
   abort it (A5); brush settings are pinned around each slice so local and remote pixels cannot diverge.
5. **Chip placement (2.4, 6.3, 10.1, 10.3 item 34).** Simulated with 400 natural tap-by-tap drawings, the draft's
   chip moved on 30% of taps and caught the next tap 33 times (19 drawings of 400 would have pressed Cancel or Done
   by accident; rows 23 to 25). Revised rule: keep clear of every point and of the look-ahead, sticky while allowed,
   a stacking dock and a top dock, and 300 ms of click-through after it moves. Result: 2 hits and 80 moves at 375 px,
   0 and 35 on desktop. The obstacle list gains the reaction picker and the Rooms button (both in `wip/bugs`' own
   pen bar check) and the chat pill.
6. **The hint over the zoom pill (2.5).** A two-line hint at the bottom of a portrait phone sits where `wip/bugs`
   commit `ee20cbd` found today's bar covering "Zoom out"; the hint now takes that commit's offsets.
7. **`wip/bugs` collisions the draft missed (6.7, 11, merge table).** `src/studio-layout.css` (listed as "not
   touched") carries `.pen-path-bar` rules on `wip/bugs`, and `scripts/view-and-shapes-verify.mjs`' `penbar` check
   measures `.pen-path-bar`. Both now change; step 7's grep could never have passed as written.
8. **320 px phones (2.4, 6.5, 10.3 item 32).** The chosen-point chip ran to the screen edge at 320 x 568 (row 21), a
   size `wip/bugs` checks. A narrow rule brings it to 289 px (row 22).
9. **Fingers during a stylus session on tablets (1, 2.9, A18, 13 Q9, 10.3 item 29).** The held-touch branch calls
   `startStroke` directly, bypassing pen mode, so on an iPad that has just used its Pencil, a finger would paint a
   freehand dab in the middle of a pen path. In pen-path mode such a finger is now inert, as with Pen only.
10. **Smaller fixes.** A tap on a handle that never moves acts as a canvas tap (the newest point's outgoing knob sits
    where the next tap goes); arrow nudges follow the screen in a rotated room view; the chip is `role="group"`, not
    a toolbar without toolbar keys; `penPath.js` must keep importing nothing (the server loads it); the server
    whitelist note (3.5); old-bundle note (3.3); new toasts (2.10) and failure modes (8.2); points closer than 22 px
    on touch are a stated limit (2.3, 8.2, item 28); 12.1 and 12.4 now say plainly that room Undo hides a stroke only
    on your own screen (pre-existing; the undo buttons' "nobody else's" can read as "removed for everyone").

### What I did not change

The core design (explicit `ix, iy`, the sampler change, the edit model, the gestures, the hint stages, the brush-menu
entry for touch, the 300-point and 12,000-sample caps, local-only edit-last-path) is sound and kept. The draft's
evidence was accurate where it was measured; its gaps were in what it did not measure.

### Remaining risks

- **Inking in slices is new code** in the busiest part of `App.jsx` and is not prototyped against the real pipeline
  (only its need is measured). 10.3 items 30 and 31 are its acceptance tests; if it proves too costly to land, the
  fallback is today's synchronous replay plus a lower sample cap on the compact tiers (4,000), with the freeze noted.
- **The revised chip placement is simulated in Node, not driven in the browser prototype**; 10.3 items 33 and 34
  check it in the studio.
- `src/App.jsx` conflicts with `wip/bugs` (same pointer handlers); build on it as the spec says.
- Real iPad, Android and low-end phone behavior; headless timings are software-canvas numbers.
- Alt-drag swallowed by some Linux window managers (every Alt gesture has another route).
- Room Undo honesty (12.4) is older than this feature and is left to the owner.

### Verdict

**Ready with noted risks.** The draft had four defects that would have shipped bugs: a pen line in `/draw` could
never be undone, the pen keys went dead after toolbar clicks, Done froze slow phones, and two `wip/bugs` files were
missed. It also had a chip that caught the next tap. All five are fixed in the text above, with tests. What remains
is implementation risk, mainly the sliced inking, and the spec now names its tests and a fallback.
