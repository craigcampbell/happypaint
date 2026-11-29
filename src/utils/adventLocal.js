// The advent calendar's per-device memory (docs/specs/advent.md 4.7): which
// doors this device has opened and whether the falling snow is paused. One
// localStorage key, listed in utils/wipeLists.js so account deletion clears it.
// Every read and write is wrapped: with storage unavailable, doors still open
// (just not remembered) and snow follows its default (on).

export const ADVENT_LOCAL_KEY = "drawesome:advent:v1";

function read() {
  try {
    const value = JSON.parse(window.localStorage.getItem(ADVENT_LOCAL_KEY) || "null");
    if (!value || typeof value !== "object" || value.v !== 1) return { v: 1, opened: [], snow: true };
    const opened = Array.isArray(value.opened) ? value.opened.filter((d) => Number.isInteger(d) && d >= 1 && d <= 25) : [];
    return { v: 1, opened: [...new Set(opened)].sort((a, b) => a - b), snow: value.snow !== false };
  } catch {
    return { v: 1, opened: [], snow: true };
  }
}

function write(next) {
  try {
    window.localStorage.setItem(ADVENT_LOCAL_KEY, JSON.stringify(next));
  } catch {
    // Private mode, full or blocked storage: not remembered, nothing breaks.
  }
}

export function openedDoors() {
  return new Set(read().opened);
}

export function markDoorOpened(day) {
  const state = read();
  if (state.opened.includes(day)) return;
  write({ ...state, opened: [...state.opened, day].sort((a, b) => a - b) });
}

export function snowPreference() {
  return read().snow;
}

export function setSnowPreference(on) {
  write({ ...read(), snow: on === true });
}
