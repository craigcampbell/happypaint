import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { browserTimeZone, timeZoneList, zonedToUtc, zoneCity, isTimeZone } from "../utils/zonedTime";
import { addDays, localToday } from "../utils/eventDates";
import {
  PLAN_DURATIONS, PLAN_THEME_MAX, PLAN_TITLE_MAX, clockLabel, planErrorText, planFetch, planHref, wallClockLabel, wallDayLabel, wallOf,
} from "../utils/planApi";
import PlanInviteFriends from "./PlanInviteFriends";
import "./events.css";

// Plan (or change) an event for one of your rooms (spec 5.7.4). From the studio the room
// is fixed; from /events the person picks one of the rooms the server says they may plan
// for (GET /api/plans/rooms). The chosen local time becomes a UTC instant here, with
// Intl alone; a time that falls in a daylight-saving gap is shown and needs a second tap.
// The planner's time zone is shown back to the planner only.
//
// Props: room ({ code, title } | null), plan (an OwnerView to change, or null), token,
// onClose(), onSaved(plan) (after a change).

const ZONE_FILTER_FROM = 30; // show the filter box when the zone list is longer than this
const LEAD_DAYS = 89;

export default function PlanEventSheet({ room = null, plan = null, token = null, onClose, onSaved }) {
  const editing = !!plan;
  const today = useMemo(() => localToday(), []);
  const initial = useMemo(() => {
    if (plan) {
      const wall = wallOf(plan.startsAt, plan.tz);
      return { date: wall.date, time: wall.time, tz: plan.tz, duration: plan.endsAt && plan.startsAt ? Math.round((plan.endsAt - plan.startsAt) / 60_000) : 60 };
    }
    return { date: addDays(today, 1), time: "16:00", tz: browserTimeZone(), duration: 60 };
  }, [plan, today]);
  const [rooms, setRooms] = useState(room || editing ? null : "loading");
  const [roomCode, setRoomCode] = useState(room?.code || plan?.room?.code || "");
  const [title, setTitle] = useState(plan?.title || "");
  const [theme, setTheme] = useState(plan?.theme || "");
  const [themeRef, setThemeRef] = useState(plan?.themeRef ? { kind: "calendar", id: plan.themeRef.id } : null);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [tz, setTz] = useState(initial.tz);
  const [duration, setDuration] = useState(initial.duration);
  const [zoneFilter, setZoneFilter] = useState("");
  const [chips, setChips] = useState([]);
  const [gap, setGap] = useState(null); // { key, text }: a daylight-saving gap the planner has been told about
  const [error, setError] = useState(null); // { text, field }
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(null); // the new plan
  const [copied, setCopied] = useState("");
  const closeRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const zones = useMemo(() => timeZoneList(), []);

  // Escape closes; focus moves into the sheet and back where it came from on close.
  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    const onKey = (event) => { if (event.key === "Escape") onCloseRef.current?.(); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previous && typeof previous.focus === "function" && document.contains(previous)) previous.focus();
    };
  }, []);

  // The room picker (from /events only).
  useEffect(() => {
    if (rooms !== "loading") return undefined;
    let active = true;
    planFetch("/api/plans/rooms", { token })
      .then(({ ok, data }) => {
        if (!active) return;
        const list = ok && Array.isArray(data?.rooms) ? data.rooms : [];
        setRooms(ok ? list : "error");
        if (list.length) setRoomCode((code) => code || list[0].code);
      })
      .catch(() => { if (active) setRooms("error"); });
    return () => { active = false; };
  }, [rooms, token]);

  // Up to six drawing ideas from the calendar around the chosen day (± 7 days).
  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
    const from = addDays(date, -7) < "2026-01-01" ? "2026-01-01" : addDays(date, -7);
    const controller = new AbortController();
    fetch(`/api/calendar?from=${from}&to=${addDays(date, 7)}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : { occurrences: [] }))
      .then((data) => {
        const seen = new Set();
        const list = (Array.isArray(data?.occurrences) ? data.occurrences : [])
          .filter((o) => o.href?.startsWith("/events/") && typeof o.prompt === "string" && o.prompt.length <= PLAN_THEME_MAX)
          .filter((o) => (seen.has(o.id) ? false : seen.add(o.id)))
          .slice(0, 6);
        setChips(list);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [date]);

  const shownZones = useMemo(() => {
    const q = zoneFilter.trim().toLowerCase().replace(/\s+/g, "_");
    const list = q ? zones.filter((z) => z.toLowerCase().includes(q)) : zones;
    return list.includes(tz) ? list : [tz, ...list];
  }, [zones, zoneFilter, tz]);

  const pickChip = (o) => {
    setTheme(o.prompt);
    setThemeRef({ kind: "calendar", id: o.id });
    setError(null);
  };

  async function submit(event) {
    event.preventDefault();
    setError(null);
    if (!editing && !roomCode) { setError({ text: planErrorText({ error: "bad_room" }), field: "room" }); return; }
    if (!title.trim() || !theme.trim()) { setError({ text: planErrorText({ error: "text_refused", reason: "empty" }), field: !title.trim() ? "title" : "theme" }); return; }
    if (!isTimeZone(tz)) { setError({ text: planErrorText({ error: "bad_tz" }), field: "tz" }); return; }
    const [year, month, day] = date.split("-").map(Number);
    const [hour, minute] = time.split(":").map(Number);
    if (![year, month, day, hour, minute].every(Number.isFinite)) { setError({ text: planErrorText({ error: "bad_time" }), field: "date" }); return; }
    const { ms, shifted } = zonedToUtc({ year, month, day, hour, minute }, tz);
    const key = `${date}|${time}|${tz}`;
    if (shifted === "gap" && gap?.key !== key) {
      setGap({ key, text: `There's no ${wallClockLabel(time)} on ${wallDayLabel(date)} in ${zoneCity(tz)} (the clocks change). It will start at ${clockLabel(ms, tz)} instead.` });
      return;
    }
    let body;
    if (editing) {
      body = {};
      if (title.trim() !== plan.title) body.title = title.trim();
      if (theme.trim() !== plan.theme) body.theme = theme.trim();
      if ((themeRef?.id || null) !== (plan.themeRef?.id || null)) body.themeRef = themeRef;
      if (ms !== plan.startsAt) body.startsAt = ms;
      if (duration !== Math.round((plan.endsAt - plan.startsAt) / 60_000)) body.durationMin = duration;
      if (tz !== plan.tz) body.tz = tz;
      if (!Object.keys(body).length) { onClose?.(); return; }
    } else {
      body = { room: roomCode, title: title.trim(), theme: theme.trim(), startsAt: ms, durationMin: duration, tz, ...(themeRef ? { themeRef } : {}) };
    }
    setBusy(true);
    try {
      const { ok, data } = await planFetch(editing ? `/api/plans/${encodeURIComponent(plan.id)}` : "/api/plans", { token, method: editing ? "PATCH" : "POST", body });
      if (!ok || !data?.plan) {
        const roomRefused = data?.error === "bad_room" || data?.error === "not_host";
        const field = data?.error === "text_refused" ? data.field : data?.error === "bad_time" ? "date" : roomRefused ? "room" : null;
        // From the studio the room is fixed, so "pick one of your rooms" can't help (a
        // co-host demoted while the sheet was open, say).
        setError({ text: roomRefused && room ? planErrorText({ error: "room_refused" }) : planErrorText(data), field });
        return;
      }
      if (editing) {
        onSaved?.(data.plan);
        onClose?.();
      } else {
        setMade(data.plan);
      }
    } catch {
      setError({ text: planErrorText(null), field: null });
    } finally {
      setBusy(false);
    }
  }

  const link = made ? `${window.location.origin}${planHref(made.id)}` : "";
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied("Link copied.");
    } catch {
      setCopied("Select the link above and copy it.");
    }
  }
  function shareLink() {
    // navigator.share is called first, inside the tap, with the link only.
    if (typeof navigator.share !== "function") return;
    navigator.share({ url: link }).catch(() => {});
  }

  const roomFixed = room || (editing && plan.room) || null;
  const invalid = (field) => (error?.field === field ? { "aria-invalid": true, "aria-describedby": "plan-sheet-error" } : {});
  const sheet = (
    <div className="modal-backdrop plan-sheet-backdrop" role="presentation" onClick={onClose}>
      <section className="studio-modal plan-sheet" role="dialog" aria-modal="true" aria-labelledby="plan-sheet-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title-row">
          <h2 id="plan-sheet-title">{made ? "Your event is ready" : editing ? "Change your event" : "Plan an event"}</h2>
          <button type="button" ref={closeRef} className="share-invite-close plan-sheet-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {made ? <div className="plan-sheet-done">
          <p>Send this link to the people you’re inviting. It shows the time where each of them lives.</p>
          <label className="plan-sheet-field">Event link
            <input type="text" readOnly value={link} onFocus={(e) => e.target.select()} />
          </label>
          <div className="plan-sheet-actions">
            <button type="button" className="primary-action" onClick={copyLink}>Copy link</button>
            {typeof navigator !== "undefined" && typeof navigator.share === "function" ? <button type="button" onClick={shareLink}>Share…</button> : null}
            <a className="plan-sheet-link" href={`/api/plans/${encodeURIComponent(made.id)}/event.ics`} download="drawesome-event.ics">Add to my calendar</a>
            <a className="plan-sheet-link" href={planHref(made.id)}>Open the event page</a>
          </div>
          <p role="status" aria-live="polite" className="plan-sheet-status">{copied}</p>
          <PlanInviteFriends plan={made} token={token} onInvited={setMade} />
        </div> : <form onSubmit={submit} noValidate>
          {roomFixed ? <p className="plan-sheet-room">In {roomFixed.title || roomFixed.code}</p>
            : rooms === "loading" ? <p role="status">Finding your rooms…</p>
            : rooms === "error" ? <p role="alert">We couldn’t load your rooms just now. Close this and try again.</p>
            : !rooms?.length ? <p className="plan-sheet-empty">You need a private room or a studio first. <a href="/rooms">Make a room</a></p>
            : <label className="plan-sheet-field">Room
              <select value={roomCode} onChange={(e) => setRoomCode(e.target.value)} {...invalid("room")}>
                {rooms.map((r) => <option key={r.code} value={r.code}>{r.title || r.code}{r.kind === "studio" ? " (studio)" : ""}</option>)}
              </select>
            </label>}
          <label className="plan-sheet-field">Name
            <input type="text" value={title} maxLength={PLAN_TITLE_MAX} placeholder="Dragon drawing party" onChange={(e) => setTitle(e.target.value)} {...invalid("title")} />
          </label>
          <fieldset className="plan-sheet-ideas">
            <legend>What to draw</legend>
            {chips.length ? <div className="plan-sheet-chips">
              {chips.map((o) => <button key={o.id} type="button" aria-pressed={themeRef?.id === o.id} onClick={() => pickChip(o)}>{o.emoji} {o.title}</button>)}
            </div> : null}
            <label className="plan-sheet-field">My own idea
              <input type="text" value={theme} maxLength={PLAN_THEME_MAX} placeholder="Dragons who bake cookies"
                onChange={(e) => { setTheme(e.target.value); setThemeRef(null); }} {...invalid("theme")} />
            </label>
          </fieldset>
          <div className="plan-sheet-row">
            <label className="plan-sheet-field">Day
              <input type="date" value={date} min={today} max={addDays(today, LEAD_DAYS)} onChange={(e) => { setDate(e.target.value); setGap(null); }} {...invalid("date")} />
            </label>
            <label className="plan-sheet-field">Time
              <input type="time" step="900" value={time} onChange={(e) => { setTime(e.target.value); setGap(null); }} {...invalid("date")} />
            </label>
          </div>
          <div className="plan-sheet-field">
            <label htmlFor="plan-sheet-zone">Time zone</label>
            {zones.length > ZONE_FILTER_FROM ? <input type="search" className="plan-sheet-zone-filter" aria-label="Find a time zone" placeholder="Find a time zone"
              value={zoneFilter} onChange={(e) => setZoneFilter(e.target.value)} /> : null}
            <select id="plan-sheet-zone" value={tz} onChange={(e) => { setTz(e.target.value); setGap(null); }} {...invalid("tz")}>
              {shownZones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
            <small>Times show in each guest’s own time zone. Guests don’t see yours.</small>
          </div>
          <label className="plan-sheet-field">Length
            <select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {PLAN_DURATIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <p className="plan-sheet-note">Anyone with the link can see the name, the idea, the time and which room. Share it only with people you know. Don’t put anyone’s full name or where you live.</p>
          {gap ? <p className="plan-sheet-gap" role="alert">{gap.text}</p> : null}
          {error ? <p className="plan-sheet-error" id="plan-sheet-error" role="alert">{error.text}</p> : null}
          <div className="plan-sheet-actions">
            <button type="submit" className="primary-action" disabled={busy || (!roomFixed && !rooms?.length)}>{busy ? "Saving…" : editing ? "Save changes" : "Make the link"}</button>
            <button type="button" onClick={onClose}>Cancel</button>
          </div>
        </form>}
      </section>
    </div>
  );
  return createPortal(sheet, document.body);
}
