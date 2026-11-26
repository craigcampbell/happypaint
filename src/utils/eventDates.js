// Display helpers for the events calendar pages (/events, /events/<id>, /admin/events).
// Calendar dates are FLOATING ("2027-02-14", spec D3): they are formatted in UTC so no
// viewer's time zone moves a holiday to another day. "Today" is the viewer's own date.

const DAY = 86_400_000;
const at = (iso) => new Date(`${iso}T12:00:00Z`);
const format = (iso, options) => at(iso).toLocaleDateString("en-US", { timeZone: "UTC", ...options });

// The viewer's own calendar date, "YYYY-MM-DD".
export function localToday(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function addDays(iso, n) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

// "2027-02" -> "2027-03" (n = 1) or "2027-01" (n = -1).
export function addMonths(month, n) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export const monthTitle = (month) => format(`${month}-01`, { month: "long", year: "numeric" });
export const monthName = (month) => format(`${month}-01`, { month: "long" });
export const weekdayName = (iso) => format(iso, { weekday: "long" });
export const monthDay = (iso) => format(iso, { month: "long", day: "numeric" });
export const shortWeekday = (iso) => format(iso, { weekday: "short" });
export const shortMonth = (iso) => format(iso, { month: "short" });
export const dayOfMonth = (iso) => Number(iso.slice(8, 10));

// "Sunday, February 14, 2027", "December 14 to 20, 2026", or
// "December 26, 2026 to January 1, 2027" (the server's dateLine, in the browser).
export function dateLine(start, end = start) {
  if (!end || end === start) return format(start, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const [sy, sm] = start.split("-");
  const [ey, em] = end.split("-");
  if (sy === ey && sm === em) return `${monthDay(start)} to ${dayOfMonth(end)}, ${ey}`;
  if (sy === ey) return `${monthDay(start)} to ${monthDay(end)}, ${ey}`;
  return `${monthDay(start)}, ${sy} to ${monthDay(end)}, ${ey}`;
}

// "Happening now · Today" on an event's last day, "Happening now · until Sunday" within
// the week, "Happening now · until October 31" for a long event.
export function happeningLine(occurrence, today) {
  if (occurrence.end === today) return "Happening now · Today";
  const daysLeft = Math.round((Date.parse(`${occurrence.end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
  return `Happening now · until ${daysLeft <= 6 ? weekdayName(occurrence.end) : monthDay(occurrence.end)}`;
}

// "Next up · Saturday, February 6"
export function nextUpLine(occurrence) {
  return `Next up · ${format(occurrence.start, { weekday: "long", month: "long", day: "numeric" })}`;
}

// The month and day an instant (an ISO time) falls on where the viewer is: "February 6".
export function localMonthDay(isoTime) {
  const d = new Date(isoTime);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString("en-US", { month: "long", day: "numeric" }) : "";
}
