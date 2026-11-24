// /play/messy-bots: the "Play Messy Bots" page.
//
// One button. Pressing it asks the server for a fresh private room that shows
// the Messy Bots start card (POST /api/bots/messy-room, server/roomBots.js)
// and goes there. Nothing is created when the page merely loads, so a link
// preview or a crawler makes no room.
//
// No sign-in is involved. The request carries this device's own random id in
// its JSON body (never in a URL: the id works as a key), and no Authorization
// header. Where accounts exist, the room opens only for that same device, so
// an anonymous visitor can play alone. The move into the room is a client-side
// navigation: a device id that only lives in memory (storage blocked) is still
// the same id when the room's socket opens.
import { useEffect, useRef, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { getDeviceKey } from "../utils/deviceIdentity";
import "./messy-bots-page.css";

const ERROR_BY_STATUS = {
  400: "This browser cannot start a game here. Try a different browser.",
  403: "This device cannot open rooms right now.",
  429: "You have started a lot of games. Wait a few minutes and try again.",
  503: "The paint bots are having a rest right now. Come back soon.",
};
const ERROR_OTHER = "Could not start a game. Check your connection and try again.";

export default function MessyBotsStartPage({ onNavigate }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const openingRef = useRef(false); // two quick presses must not make two rooms
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const titleBefore = document.title;
    document.title = "Messy Bots | Drawesome";
    return () => {
      mountedRef.current = false;
      document.title = titleBefore;
    };
  }, []);

  const start = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError("");
    let message = ERROR_OTHER;
    try {
      const response = await fetch("/api/bots/messy-room", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userKey: getDeviceKey() }),
      });
      if (response.ok) {
        const data = await response.json();
        const code = typeof data?.code === "string" ? data.code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) : "";
        if (code) {
          if (mountedRef.current) onNavigate(`/join/${code}`);
          return;
        }
      } else {
        message = ERROR_BY_STATUS[response.status] || ERROR_OTHER;
      }
    } catch {
      message = ERROR_OTHER;
    }
    openingRef.current = false;
    if (mountedRef.current) {
      setOpening(false);
      setError(message);
    }
  };

  return (
    <div className="site-page field-guide messy-start-page">
      <SiteNav onNavigate={onNavigate} current="/play/messy-bots" />
      <main className="site-page-body site-page-narrow">
        <h1>Messy Bots</h1>
        <p className="site-lead">
          Two paint bots scribble a mess on your page. Rub it out with the eraser before the timer runs out. One minute, on your own or with friends.
        </p>
        <ul className="messy-start-facts">
          <li>The bots are computer helpers, not people.</li>
          <li>Nothing you rub out is lost: your picture comes back when the round ends.</li>
          <li>Playing on your own needs no account.</li>
        </ul>
        <div className="messy-start-action">
          <button type="button" className="primary-action messy-start-button" onClick={start} disabled={opening}>
            {opening ? "Opening a fresh room..." : "Play Messy Bots"}
          </button>
          {error ? <p className="messy-start-error" role="alert">{error}</p> : null}
        </div>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
