import { useCallback, useEffect, useRef, useState } from "react";
import "./admin-paint-bots.css";

// The "Paint bots" section of /admin: the two site-wide switches and what
// the bot engine is doing right now (GET and PUT /api/admin/bots).
const ENDPOINT = "/api/admin/bots";
const POLL_MS = 10_000;

const SWITCHES = [
  {
    key: "publicRoomBots",
    label: "Doodle bots in public rooms",
    help: "When on, one or two labelled paint bots doodle on empty space in the featured public rooms while at least one person is there. Bots are never counted as people. Their doodles also show in those rooms' thumbnails and replay previews.",
  },
  {
    key: "botsPaused",
    label: "Pause all paint bots",
    help: "Stops every bot on the site at once, including private rooms and Messy Bots rounds.",
  },
];

const MODES = { doodle: "doodling", messy: "Messy Bots", painter: "painting" };

function statusLine(engine) {
  if (!engine.enabled) return "The bot engine is switched off on this server (ROOM_BOTS=off).";
  const rooms = Array.isArray(engine.rooms) ? engine.rooms.length : 0;
  if (!engine.activeBots || !rooms) return "No bots are active.";
  return `Bots active now: ${engine.activeBots} in ${rooms} ${rooms === 1 ? "room" : "rooms"}`;
}

export default function AdminPaintBots({ adminKey, onUnauthorized }) {
  const [report, setReport] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const mounted = useRef(true);
  // Answers can arrive out of order (a poll that was in flight when a switch
  // was saved): only the newest request may change what is shown.
  const newest = useRef(0);

  const request = useCallback(async (options = {}) => {
    const response = await fetch(ENDPOINT, {
      cache: "no-store",
      redirect: "error",
      ...options,
      headers: { "x-admin-key": adminKey, ...(options.body ? { "Content-Type": "application/json" } : {}) },
    });
    if (response.status === 401 || response.status === 403) {
      onUnauthorized();
      throw new Error("unauthorized");
    }
    if (!response.ok) throw new Error(`status ${response.status}`);
    const data = await response.json();
    if (!data || typeof data.settings !== "object" || !data.settings || typeof data.engine !== "object" || !data.engine) {
      throw new Error("unexpected answer");
    }
    return data;
  }, [adminKey, onUnauthorized]);

  const load = useCallback(async () => {
    newest.current += 1;
    const mine = newest.current;
    try {
      const data = await request();
      if (mounted.current && mine === newest.current) {
        setReport(data);
        setLoadFailed(false);
      }
    } catch {
      if (mounted.current && mine === newest.current) setLoadFailed(true);
    }
  }, [request]);

  useEffect(() => {
    mounted.current = true;
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [load]);

  // While a save is in flight the switches ignore presses but stay enabled:
  // a disabled button would drop the keyboard focus it was pressed with.
  async function flip(key) {
    if (saving || !report) return;
    setSaving(key);
    setSaveFailed(false);
    newest.current += 1;
    const mine = newest.current;
    try {
      const data = await request({ method: "PUT", body: JSON.stringify({ [key]: !report.settings[key] }) });
      if (mounted.current && mine === newest.current) {
        setReport(data);
        setLoadFailed(false);
      }
    } catch {
      if (mounted.current) setSaveFailed(true);
    } finally {
      if (mounted.current) setSaving("");
    }
    if (mounted.current) load(); // and look once more: the bots may have just arrived or left
  }

  const engine = report?.engine;
  const rooms = Array.isArray(engine?.rooms) ? engine.rooms : [];
  return (
    <section className="admin-section admin-paint-bots" aria-labelledby="admin-paint-bots-title">
      <h2 id="admin-paint-bots-title">Paint bots</h2>
      {!report ? (
        <p className="admin-empty" role="status">{loadFailed ? "Could not check the bots. Trying again soon." : "Checking the bots..."}</p>
      ) : (
        <>
          <ul className="paint-bots-switches">
            {SWITCHES.map((item) => {
              const on = report.settings[item.key] === true;
              return (
                <li key={item.key}>
                  <div className="paint-bots-switch-text">
                    <strong id={`paint-bots-${item.key}-label`}>{item.label}</strong>
                    <p id={`paint-bots-${item.key}-help`}>{item.help}</p>
                  </div>
                  <button
                    type="button"
                    className={`paint-bots-toggle${on ? " is-on" : ""}`}
                    aria-pressed={on}
                    aria-labelledby={`paint-bots-${item.key}-label paint-bots-${item.key}-state`}
                    aria-describedby={`paint-bots-${item.key}-help`}
                    disabled={!engine.enabled}
                    aria-disabled={saving ? true : undefined}
                    onClick={() => flip(item.key)}
                  >
                    <span id={`paint-bots-${item.key}-state`}>{on ? "On" : "Off"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {saveFailed ? <p className="admin-error" role="alert">Could not save. Try again.</p> : null}
          <p className="paint-bots-status" role="status">{statusLine(engine)}</p>
          {loadFailed ? <p className="admin-muted">Could not check the bots. Trying again soon.</p> : null}
          {rooms.length ? (
            <div className="paint-bots-table-wrap" role="region" aria-label="Rooms with paint bots" tabIndex={0}>
              <table className="paint-bots-table">
                <thead>
                  <tr>
                    <th scope="col">Room</th>
                    <th scope="col">Kind</th>
                    <th scope="col">People</th>
                    <th scope="col">Bots</th>
                    <th scope="col">Doing</th>
                  </tr>
                </thead>
                <tbody>
                  {rooms.map((room) => (
                    <tr key={room.code}>
                      <th scope="row">{room.code}</th>
                      <td>{room.audience === "friends" ? "private" : "public"}</td>
                      <td>{room.people}</td>
                      <td>
                        {(Array.isArray(room.bots) ? room.bots : []).map((name) => (
                          <span key={name} className="paint-bots-name">{name}</span>
                        ))}
                      </td>
                      <td>{MODES[room.mode] || "doodling"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
