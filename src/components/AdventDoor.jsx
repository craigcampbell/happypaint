// One advent door's art (docs/specs/advent.md 6.3): a little wooden easel holding
// a canvas wrapped in patterned paper, with a ribbon, a two-loop bow and a round
// gift tag with the day number. The paper and the bow get the page's shared
// painterly filter (#adv-rough, defined once in AdventPage); the thumbnail on an
// opened canvas is never filtered. Purely visual: the control around it carries
// the accessible name.
import { ADVENT_WRAPS, TAG_FILL, TAG_INK } from "../data/adventWraps";

function Pattern({ id, wrap }) {
  const { ink, pattern } = wrap;
  switch (pattern) {
    case "stripes":
      return <pattern id={id} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(38)"><rect width="4" height="9" fill={ink} opacity=".75" /></pattern>;
    case "dots":
      return <pattern id={id} width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.7" fill={ink} /><circle cx="8" cy="8" r="1.7" fill={ink} opacity=".85" /></pattern>;
    case "stars":
      return <pattern id={id} width="15" height="15" patternUnits="userSpaceOnUse"><path d="M4 1.5l.9 2 2.2.2-1.7 1.4.6 2.1L4 6l-2 1.2.6-2.1L.9 3.7l2.2-.2zM11.5 8.5l.7 1.5 1.6.2-1.2 1 .4 1.6-1.5-.9-1.5.9.4-1.6-1.2-1 1.6-.2z" fill={ink} /></pattern>;
    case "checks":
      return <pattern id={id} width="12" height="12" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill={ink} opacity=".55" /><rect x="6" y="6" width="6" height="6" fill={ink} opacity=".55" /></pattern>;
    case "zigzag":
      return <pattern id={id} width="10" height="8" patternUnits="userSpaceOnUse"><path d="M0 6l2.5-3 2.5 3 2.5-3L10 6" fill="none" stroke={ink} strokeWidth="1.4" strokeLinejoin="round" /></pattern>;
    case "snowflakes":
      return <pattern id={id} width="16" height="16" patternUnits="userSpaceOnUse"><g fill="none" stroke={ink} strokeWidth="1" strokeLinecap="round"><path d="M4 1.5v5M1.8 2.8l4.4 2.4M1.8 5.2l4.4-2.4" /><path d="M12 9.5v5M9.8 10.8l4.4 2.4M9.8 13.2l4.4-2.4" /></g></pattern>;
    case "plaid":
      return <pattern id={id} width="14" height="14" patternUnits="userSpaceOnUse"><rect y="4" width="14" height="3" fill={ink} opacity=".45" /><rect x="4" width="3" height="14" fill={ink} opacity=".45" /><rect y="10" width="14" height="1" fill={ink} opacity=".6" /><rect x="10" width="1" height="14" fill={ink} opacity=".6" /></pattern>;
    default: // swirls
      return <pattern id={id} width="14" height="14" patternUnits="userSpaceOnUse"><path d="M4 7a3 3 0 1 1 3 3M11 3.5a2 2 0 1 0-2-2" fill="none" stroke={ink} strokeWidth="1.2" strokeLinecap="round" /></pattern>;
  }
}

export default function AdventDoor({ day, open = false, thumb = "", comingSoon = false, brush = false }) {
  const wrap = ADVENT_WRAPS[day - 1] || ADVENT_WRAPS[0];
  const pid = `adv-p-${day}`;
  const bowScale = wrap.big ? 1.35 : 1;
  return (
    <span className="adv-door-art">
      <svg className="adv-door-svg" viewBox="0 0 120 132" aria-hidden="true" focusable="false">
        <defs><Pattern id={pid} wrap={wrap} /></defs>
        <ellipse cx="60" cy="129" rx="42" ry="3.2" fill="#2b2a20" opacity=".13" />
        {/* The easel: back leg, two front legs, a knob at the top. */}
        <path d="M60.5 9 66 128" stroke="#7b5232" strokeWidth="4.5" strokeLinecap="round" />
        <path d="M30 128 58.4 7M90 128 61.6 7" stroke="#9a6a3f" strokeWidth="5.5" strokeLinecap="round" fill="none" />
        <circle cx="60" cy="7" r="3.6" fill="#7b5232" />
        {/* The canvas itself, seen once the paper is off. */}
        <rect className="adv-canvas" x="15" y="22" width="90" height="60" rx="2.5" fill="#fffdf6" stroke="#d9cfb6" strokeWidth="1" />
        {open && !thumb ? (
          comingSoon || brush ? (
            <g className="adv-brush" stroke="#6b5a3e" strokeWidth="2.2" strokeLinecap="round" fill="none">
              <path d="M38 66c10-6 20-4 28-12" stroke="#c8372d" strokeWidth="5" opacity=".55" />
              <path d="M70 40 84 30" />
              <path d="M66.5 43.5c-3 0-5 2-5.5 5.5 3 .3 6-1 6.8-4z" fill="#6b5a3e" />
            </g>
          ) : (
            <path d="M34 62c8-10 16-14 26-10s18 2 26-6" stroke="#cdbf9f" strokeWidth="2" fill="none" strokeLinecap="round" strokeDasharray="3 4" />
          )
        ) : null}
        {!open && (
          <g transform={`rotate(${wrap.tilt} 60 52)`}>
            <g className="adv-wrap">
              <g className="adv-paper" filter="url(#adv-rough)">
                <g className="adv-paper-left">
                  <path d="M15 22.6 60 22v60H15.4z" fill={wrap.paper} />
                  <path d="M15 22.6 60 22v60H15.4z" fill={`url(#${pid})`} />
                </g>
                <g className="adv-paper-right">
                  <path d="M60 22l45 .7-.4 59.3H60z" fill={wrap.paper} />
                  <path d="M60 22l45 .7-.4 59.3H60z" fill={`url(#${pid})`} />
                </g>
                <rect x="15" y="22" width="90" height="60" fill="url(#adv-sheen)" />
              </g>
              <g className="adv-ribbon" fill={wrap.ribbon}>
                <path d="M54.6 22c.7 18-.8 40 .4 60h10c-1-20 .6-42-.2-60z" />
                <path d="M15 46.6c30-1.2 60 1.1 90-.4v10.2c-30 1.3-60-1.1-90 .3z" />
                <path d="M59.5 23v58M16 51.6c30-1 60 1 88 0" stroke="#fff" strokeOpacity=".28" strokeWidth="1.2" fill="none" />
              </g>
              <g className="adv-bow" filter="url(#adv-rough)" transform={bowScale === 1 ? undefined : `translate(60 22) scale(${bowScale}) translate(-60 -22)`}>
                <path d="M60 22 52 37.5l4.2-1.2 1.4 3.6zM60 22l8 15.5-4.2-1.2-1.4 3.6z" fill={wrap.ribbon} />
                <path d="M60 22c-8.5-16-27-17.5-22.5-5 3 8 15 9 22.5 5z" fill={wrap.ribbon} stroke="rgba(0,0,0,.22)" strokeWidth="1.2" />
                <path d="M60 22c8.5-16 27-17.5 22.5-5-3 8-15 9-22.5 5z" fill={wrap.ribbon} stroke="rgba(0,0,0,.22)" strokeWidth="1.2" />
                <path d="M47 15c3 3 7 5 11 6M73 15c-3 3-7 5-11 6" stroke="rgba(0,0,0,.18)" strokeWidth="1.2" fill="none" strokeLinecap="round" />
                <circle cx="60" cy="22" r="4.6" fill={wrap.ribbon} stroke="rgba(0,0,0,.25)" strokeWidth="1.2" />
              </g>
            </g>
          </g>
        )}
        {/* The ledge the canvas rests on, then the tag hanging from it. */}
        <rect x="9" y="82" width="102" height="7.5" rx="3.5" fill="#86593a" />
        <path d="M60 89.5v4" stroke="#6b5a3e" strokeWidth="1.2" />
        <circle cx="60" cy="108" r="14.5" fill={TAG_FILL} stroke="#b9a785" strokeWidth="1.4" />
        <circle cx="60" cy="96.6" r="1.6" fill="none" stroke="#b9a785" strokeWidth="1" />
        <text className="adv-tag-num" x="60" y="114" textAnchor="middle" fill={TAG_INK}>{day}</text>
      </svg>
      {open && thumb ? (
        <img className="adv-thumb" src={thumb} srcSet={`${thumb} 480w`} sizes="(max-width: 599px) 30vw, 190px" alt="" width="480" height="320" loading="lazy" decoding="async" />
      ) : null}
    </span>
  );
}
