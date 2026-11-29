// The visitor's wishes for calm, read by the holiday decorations: reduced
// motion, Save-Data, and the advent snow's pause button (docs/specs/holiday.md 7).
// The snow preference is only read here (its key belongs to utils/adventLocal.js).

export const calmData = () => ({
  saveData: typeof navigator !== 'undefined' && navigator.connection?.saveData === true,
  reduced: () => {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  },
});

// false once the visitor has paused the falling snow (utils/adventLocal.js).
export function snowOn() {
  try {
    const value = JSON.parse(window.localStorage.getItem('drawesome:advent:v1') || 'null');
    return !(value && value.v === 1 && value.snow === false);
  } catch {
    return true;
  }
}
