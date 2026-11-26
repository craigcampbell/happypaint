// Planned events in the browser (spec 5.7.4, 5.7.5, 12.2): the /api/plans calls, the
// words for their errors, and the small time helpers the plan sheet, the plan page and
// /events share. No browser storage: a guest keeps a plan with its .ics file, a
// signed-in person's saved plans live on the server.

const ERRORS = {
  language: "Some of those words can't be used in an event. Try different ones.",
  contact_details: "Event names and ideas can't include links, @names, phone numbers or other ways to contact someone.",
  flagged: "That wording can't be used in an event. Try describing what you'll draw.",
  lure: "Event names and ideas can't mention prizes, money, ages, secrets or ways to talk somewhere else. Try describing what you'll draw.",
  too_long: "That's a little long. Names fit 48 characters and ideas 100.",
  empty: "Give your event a name and an idea to draw.",
  invites_off: "Inviting friends isn't switched on for this site.",
  not_friends: "Some of those people aren't your friends on Drawesome any more. Untick them and try again.",
  too_many_invited: "You can invite up to 20 friends to an event.",
  too_many_plans: "You already have 10 events coming up. Cancel one to plan another.",
  too_many_recent: "You've planned lots of events lately. Try again tomorrow.",
  not_host: "Only the room's host can plan an event for it.",
  bad_time: "Pick a time between five minutes and 90 days from now.",
  planning_full: "Event planning is full right now. Try again later.",
  bad_room: "Pick one of your rooms.",
  room_refused: "You can't plan an event for this room now.",
  bad_duration: "Pick how long the event lasts.",
  bad_tz: "Pick a time zone from the list.",
  bad_theme_ref: "That calendar idea isn't available any more. Pick another or write your own.",
  not_editable: "This event can't be changed any more.",
  signin_required: "Sign in again to plan an event.",
  blocked: "Planning isn't available for this account.",
  slow_down: "Please wait a moment before trying again.",
  planning_disabled: "Event planning isn't switched on for this site.",
  accounts_unconfigured: "Event planning isn't switched on for this site.",
  too_many_saved: "Your Drawesome calendar is full. Remove a saved event first.",
  not_found: "This event isn't available.",
};
const FALLBACK = "We couldn't save your event just now. Try again.";

export function planErrorText(data) {
  if (data?.error === "text_refused") return ERRORS[data.reason] || ERRORS.language;
  return ERRORS[data?.error] || FALLBACK;
}

// fetch /api/... with the sign-in token when there is one. Resolves { ok, status, data }
// and never throws for an HTTP answer (a network failure still rejects).
export async function planFetch(path, { token = null, method = "GET", body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method, cache: "no-store", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, data };
}

export const PLAN_DURATIONS = [
  [30, "30 min"], [45, "45 min"], [60, "1 hour"], [90, "1½ hours"], [120, "2 hours"], [180, "3 hours"], [240, "4 hours"],
];
export const PLAN_TITLE_MAX = 48;
export const PLAN_THEME_MAX = 100;

const pad = (n) => String(n).padStart(2, "0");
function parts(ms, timeZone) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}
// The wall date and time of an instant in a zone: { date: 'YYYY-MM-DD', time: 'HH:MM' }.
export function wallOf(ms, timeZone) {
  const p = parts(ms, timeZone);
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${pad(Number(p.hour) % 24)}:${p.minute}` };
}
// "4:00 PM" in a zone.
export function clockLabel(ms, timeZone) {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}
// "4:00 PM" for a wall time 'HH:MM' (no zone involved).
export function wallClockLabel(time) {
  const [h, m] = String(time).split(":").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" }).format(new Date(Date.UTC(2000, 0, 1, h || 0, m || 0)));
}
// "Sunday, March 14" for a floating date 'YYYY-MM-DD'.
export function wallDayLabel(date) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
}

// "Starts in 16 days", "Starts in 3 hours", "Starting now", "Ended".
export function relativeLine(plan, now = Date.now()) {
  if (now >= plan.endsAt) return "Ended";
  if (now >= plan.startsAt) return "Starting now";
  const minutes = Math.ceil((plan.startsAt - now) / 60_000);
  if (minutes < 60) return `Starts in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `Starts in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(minutes / 1440);
  return `Starts in ${days} day${days === 1 ? "" : "s"}`;
}

// The plan's link. Plan pages are opened with a full page load (a plain <a href>), never
// the in-app router, so the analytics tag never sees the id (spec D18).
export function planHref(id) {
  return `/plan/${encodeURIComponent(id)}`;
}
