// Per-device studio input preferences: which side the tools open on
// (handedness) and whether fingers may paint at all when a pen is in use.
//
//   hand   "right" (default, the tools dock / slide in on the RIGHT, the
//          layout every existing device has) | "left" (mirrored: tools on the
//          left, floating chrome shifts the other way).
//   touch  "auto" (fingers paint, with the pen-priority + palm heuristics) |
//          "pen" (fingers NEVER paint, one finger is inert, two fingers still
//          pinch / pan / twist, the Procreate "disable touch actions" model,
//          the strongest palm rejection there is for a Pencil or a Cintiq).
//   pressure  what pen pressure drives: "size" (default, the line thins on a
//          light touch, the way every brush has always behaved) | "opacity"
//          (a light touch lays faint paint at full width) | "both" | "off"
//          (a constant line whatever the pressure). The choice is stamped
//          INTO each stroke op (pressureSize / pressureOpacity) so friends,
//          spectators and history replay lay the identical stroke.
//   penSeen  true once this device has shown a stylus (pointerType "pen").
//          Until then the studio is finger-first: the pen-only settings
//          (Pressure, Fingers: Pen only) stay hidden, and a saved touch "pen"
//          is ignored so fingers always paint.
//   penTips  how far through the pen path tips this device is: 0 = the
//          three-step hint ("Click to add points · Drag to curve · Done to
//          ink it"), 1 = one editing tip left, 2 = no tips. Any other value
//          reads as 0.
//
// Stored in ONE localStorage key so the account-deletion wipe list stays
// short (utils/accountDeletion lists it).

export const INPUT_PREFS_STORAGE_KEY = "happypaint:input-prefs:v1";

export const HAND_OPTIONS = ["right", "left"];
export const TOUCH_OPTIONS = ["auto", "pen"];
export const PRESSURE_OPTIONS = ["size", "opacity", "both", "off"];

export const DEFAULT_INPUT_PREFS = Object.freeze({
  hand: "right",
  touch: "auto",
  pressure: "size",
  penSeen: false,
  // One-shot hint: set once the "ignored a palm, try Pen only" toast has shown.
  palmTipShown: false,
  // Pen path tips stage (0 three steps, 1 editing tip, 2 done).
  penTips: 0,
});

export const PEN_TIPS_STAGES = [0, 1, 2];

export function normalizeInputPrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    hand: HAND_OPTIONS.includes(src.hand) ? src.hand : DEFAULT_INPUT_PREFS.hand,
    touch: TOUCH_OPTIONS.includes(src.touch) ? src.touch : DEFAULT_INPUT_PREFS.touch,
    pressure: PRESSURE_OPTIONS.includes(src.pressure) ? src.pressure : DEFAULT_INPUT_PREFS.pressure,
    penSeen: Boolean(src.penSeen),
    palmTipShown: Boolean(src.palmTipShown),
    penTips: PEN_TIPS_STAGES.includes(src.penTips) ? src.penTips : DEFAULT_INPUT_PREFS.penTips,
  };
}

// The two per-stroke flags a pressure mode stands for. Size is on unless the
// mode says otherwise (so ops that carry no flag, every stroke ever recorded
//, keep their taper); opacity is off unless asked for.
export function pressureFlagsFor(mode) {
  return {
    pressureSize: mode !== "opacity" && mode !== "off",
    pressureOpacity: mode === "opacity" || mode === "both",
  };
}

export function loadInputPrefs(storage = typeof window !== "undefined" ? window.localStorage : null) {
  try {
    const raw = storage?.getItem(INPUT_PREFS_STORAGE_KEY);
    if (raw) {
      return normalizeInputPrefs(JSON.parse(raw));
    }
  } catch {
    /* storage blocked / corrupt → defaults */
  }
  return { ...DEFAULT_INPUT_PREFS };
}

export function saveInputPrefs(prefs, storage = typeof window !== "undefined" ? window.localStorage : null) {
  try {
    storage?.setItem(INPUT_PREFS_STORAGE_KEY, JSON.stringify(normalizeInputPrefs(prefs)));
  } catch {
    /* best effort */
  }
}
