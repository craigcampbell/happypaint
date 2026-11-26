import { useEffect, useState } from "react";

// "Draw my own" for a calendar event: /draw?event=<series id>. A private canvas (the
// same local:private slot /draw uses, no account, nothing uploaded) with the event's
// drawing idea pinned above it. While the event's sharing window is open the banner
// offers "Share to event" and the publish dialog offers "Add it to {title}"; weeks
// before the event the canvas gets the idea only ("Your idea: …", "Share to Wall").

// The viewer's own calendar date, "YYYY-MM-DD": "happening now" follows the viewer's day.
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function CalendarPromptStudio({ Studio, eventId }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const admitted = result?.state === "ready";

  useEffect(() => {
    if (admitted) return undefined;
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch(`/api/calendar/${encodeURIComponent(eventId)}`, { signal: controller.signal });
        if (res.status === 404) {
          if (!controller.signal.aborted) setResult({ attempt, state: "missing" });
          return;
        }
        if (!res.ok) throw new Error(`calendar ${res.status}`);
        const view = await res.json();
        const series = view?.series;
        if (!series?.id || !series.title) throw new Error("calendar shape");
        const today = localToday();
        const holding = [view.current, view.next, view.previous].find((o) => o && o.start <= today && today <= o.end);
        const occurrence = holding || view.next || view.current || null;
        const prompt = occurrence?.prompt || series.prompt || "";
        const calendarEvent = view.sharing?.open
          ? { id: series.id, title: series.title, emoji: series.emoji || "", prompt, href: `/events/${series.id}` }
          : null;
        if (!controller.signal.aborted) setResult({ attempt, state: "ready", prompt, calendarEvent });
      } catch (error) {
        if (error?.name !== "AbortError" && !controller.signal.aborted) setResult({ attempt, state: "error" });
      }
    }
    load();
    return () => controller.abort();
  }, [admitted, eventId, attempt]);

  // Fixed once admitted: a later state change must never remount the canvas.
  if (admitted) return <Studio initialLocal initialPrompt={result.prompt} initialCalendarEvent={result.calendarEvent} />;

  const current = result?.attempt === attempt ? result : null;
  let title = "Opening your drawing idea…";
  let message = null;
  let action = null;
  if (current?.state === "missing") {
    title = "This event isn't on the calendar.";
    message = "You can still start with a blank canvas.";
    action = <a className="primary-action" href="/events">Browse the events calendar</a>;
  } else if (current?.state === "error") {
    title = "We couldn't load this event just now.";
    message = "Check your connection and try again.";
    action = <button type="button" className="primary-action" onClick={() => setAttempt((value) => value + 1)}>Try again</button>;
  }

  return <main className="route-status">
    <h1 aria-live="polite">{title}</h1>
    {message && <p>{message}</p>}
    {action}
    <a href="/draw">Open a blank canvas</a>
  </main>;
}
