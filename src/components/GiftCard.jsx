// The Jam Pass gift card (docs/specs/gift.md 9.2): cream paper, a blue ribbon
// cross with a bow, and a tag with the plan, the optional To/From/message and,
// on the buyer's card and its print, the code. Shared by the buy preview, the
// buyer's card, the unwrap page and the printed card. The wrapping is
// decoration (aria-hidden); everything that matters is text on the tag.
import { formatGiftCode } from "../data/giftPass";

export function Bow({ className = "gift-bow" }) {
  return (
    <svg className={className} viewBox="0 0 120 98" aria-hidden="true" focusable="false">
      <g stroke="#064d86" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round">
        <path d="M55 55 L35 92 L46 86 L52 96 L64 57 Z" fill="#0878d1" />
        <path d="M65 55 L85 92 L74 86 L68 96 L56 57 Z" fill="#0878d1" />
        <path d="M60 48 C46 30 26 8 12 18 C0 27 6 46 24 50 C38 53 52 51 60 48 Z" fill="#0878d1" />
        <path d="M60 48 C74 30 94 8 108 18 C120 27 114 46 96 50 C82 53 68 51 60 48 Z" fill="#0878d1" />
        <path d="M58 46 C46 37 31 27 19 27" fill="none" strokeWidth="2.5" />
        <path d="M62 46 C74 37 89 27 101 27" fill="none" strokeWidth="2.5" />
        <rect x="49" y="37" width="22" height="21" rx="7" fill="#1689e0" />
      </g>
      <path d="M17 22 C22 17 30 17 36 21" fill="none" stroke="#9fd2ff" strokeWidth="3" strokeLinecap="round" />
      <path d="M86 21 C92 17 99 18 103 22" fill="none" stroke="#9fd2ff" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export default function GiftCard({
  label, to = "", from = "", message = "", code = null, test = false, stamp = null, unwrapping = false, kicker = null,
  className = "",
}) {
  const kickerText = kicker || (to ? `A gift for ${to}` : "A gift for you");
  return (
    <div className={"gift-card-frame " + className}>
      <div className={"gift-card" + (unwrapping ? " is-unwrapping" : "") + (stamp ? " is-stamped" : "")}>
        <div className="gift-card-wrap" aria-hidden="true">
          <span className="gift-ribbon gift-ribbon-v" />
          <span className="gift-ribbon gift-ribbon-h" />
          <Bow />
        </div>
        <div className="gift-card-tag">
          <p className="gift-card-kicker">{kickerText}</p>
          <p className="gift-card-title">{label}</p>
          {message ? <p className="gift-card-message">“{message}”</p> : null}
          {from ? <p className="gift-card-from">From {from}</p> : null}
          {code && !stamp ? (
            <p className="gift-card-code"><span>Gift code</span><strong>{formatGiftCode(code.replace(/-/g, ""))}</strong></p>
          ) : null}
        </div>
        {test ? <span className="gift-card-test">Test gift</span> : null}
        {stamp ? <span className={"gift-card-stamp is-" + stamp}>{stamp === "void" ? "Canceled" : "Unwrapped"}</span> : null}
      </div>
    </div>
  );
}
