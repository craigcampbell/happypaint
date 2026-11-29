// "Gifts you’ve given" on My studio (docs/specs/gift.md 9.1, 10.7): only while
// Jam Pass gifts are live and only for an account that has bought one. Each row
// shows the plan, the buyer's own To name while the note lasts, the day it was
// bought and its status (waiting, unwrapped on a date, or canceled), never who
// unwrapped it, and opens the buyer's card.
import { useEffect, useState } from "react";
import { GIFT_VOID_REASONS } from "../data/giftPass";
import "./gifts-given.css";

const shortDate = (ms) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

function statusOf(gift) {
  if (gift.status === "redeemed") return `Unwrapped on ${shortDate(gift.redeemedAt)}`;
  if (gift.status === "void") return `Canceled: ${GIFT_VOID_REASONS[gift.voidReason] || "refunded"}`;
  return "Waiting to be unwrapped";
}

export default function GiftsGiven({ session, billingConfig, onNavigate }) {
  const live = Boolean(billingConfig?.gifts);
  const onSale = billingConfig?.gifts?.purchases === true;
  const token = session?.access_token || "";
  const [gifts, setGifts] = useState(null);
  useEffect(() => {
    setGifts(null);
    if (!live || !token) return undefined;
    let active = true;
    fetch("/api/gifts/mine", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (active) setGifts(Array.isArray(data?.gifts) ? data.gifts : null); })
      .catch(() => {});
    return () => { active = false; };
  }, [live, token]);
  if (!live || !gifts?.length) return null;
  const go = (href) => (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(href);
  };
  return (
    <section className="studio-section studio-gifts" aria-labelledby="studio-gifts-title">
      <div className="studio-heading">
        <h2 id="studio-gifts-title">Gifts you’ve given</h2>
      </div>
      <ul className="studio-gift-list">
        {gifts.map((gift) => {
          const what = `${gift.label}${gift.to ? ` for ${gift.to}` : ""}, bought ${shortDate(gift.createdAt)}`;
          return (
            <li key={gift.id} className="studio-gift">
              <span className="studio-gift-what"><strong>{gift.label}</strong>{gift.to ? ` for ${gift.to}` : ""} · bought {shortDate(gift.createdAt)}{gift.test ? " · test" : ""}</span>
              <span className={"studio-gift-status is-" + gift.status}>{statusOf(gift)}</span>
              <a className="studio-link" href={`/gifts/${gift.id}`} onClick={go(`/gifts/${gift.id}`)} aria-label={`Open card: ${what}. ${statusOf(gift)}`}>Open card</a>
            </li>
          );
        })}
      </ul>
      {onSale ? <p className="studio-gift-more"><a className="studio-link" href="/gift/buy" onClick={go("/gift/buy")}>Give another gift</a></p> : null}
    </section>
  );
}
