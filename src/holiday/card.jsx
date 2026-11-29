// The Jam Pass blocks wrapped like a present (docs/specs/holiday.md 6): the
// ribbon, the bow and the gift tag, and the mount point of the bots' decorations
// (cardPaint.js). Part of the lazy holiday chunk (holiday.js).
//   PassWrap        the homepage Jam Pass card, with the gift tag
//   CardWrap        the /jam-pass "Get a Jam Pass" card's ribbon and bow
//   PostcardDecor   the /jam-pass hero postcard's lights, flakes and whale hat
// Everything is absolutely positioned (nothing moves the page) and every
// decoration is aria-hidden; only the gift tag is text.
import { useEffect, useRef } from 'react';
import { mountCard } from './cardPaint.js';
import { TAG } from './copy.js';

// The bow, tied when the card first comes into view (CSS, never for the calm).
function Bow() {
  return <svg className="xmas-bow" viewBox="0 0 120 86" aria-hidden="true" focusable="false">
    <g stroke="#181916" strokeWidth="2" strokeLinejoin="round">
      <path d="M53 46 34 80l8-3 3 8 15-34Z" fill="#c93a22" />
      <path d="M67 46l19 34-8-3-3 8-15-34Z" fill="#b13320" />
      <path d="M60 40C42 8 6 6 7 31c1 21 33 21 53 9Z" fill="#c93a22" />
      <path d="M60 40c18-32 54-34 53-9-1 21-33 21-53 9Z" fill="#c93a22" />
    </g>
    <path d="M57 39C44 24 24 20 21 30c3 9 22 12 36 9ZM63 39c13-15 33-19 36-9-3 9-22 12-36 9Z" fill="#7e1f12" />
    <path d="M14 20c7-9 21-8 31 3M106 20c-7-9-21-8-31 3" fill="none" stroke="#e7472d" strokeWidth="4" strokeLinecap="round" />
    <path d="M15 16c5-5 12-6 18-4M105 16c-5-5-12-6-18-4" fill="none" stroke="#fffdf6" strokeOpacity=".6" strokeWidth="2.4" strokeLinecap="round" />
    <rect x="51" y="30" width="18" height="20" rx="6" fill="#c93a22" stroke="#181916" strokeWidth="2" />
    <path d="M55 35c3-2 7-2 10 0" fill="none" stroke="#e7472d" strokeWidth="2.4" strokeLinecap="round" />
  </svg>;
}

function Ribbon() {
  return <>
    <span className="xmas-ribbon xmas-ribbon-x" aria-hidden="true" />
    <span className="xmas-ribbon xmas-ribbon-y" aria-hidden="true" />
  </>;
}

// Ties the bow once, when its card is first well in view.
function useTie(ref) {
  useEffect(() => {
    const box = ref.current;
    // No bow-tying for a visitor who asked for reduced data use (or reduced motion: CSS).
    if (!box || !('IntersectionObserver' in window) || navigator.connection?.saveData === true) return undefined;
    const seen = new IntersectionObserver((entries) => {
      if (entries[entries.length - 1].intersectionRatio < 0.35) return;
      box.setAttribute('data-tied', '');
      seen.disconnect();
    }, { threshold: [0, 0.35] });
    seen.observe(box.parentElement);
    return () => seen.disconnect();
  }, [ref]);
}

// The homepage card: first child of .plan-pass. The overlay on the postcard
// and the bots' name tags go in .plans-sheet, the card's parent.
export function PassWrap() {
  const ref = useRef(null);
  const flakes = useRef(null);
  useTie(ref);
  useEffect(() => {
    const card = ref.current?.parentElement;
    const sheet = card?.parentElement;
    const img = sheet?.querySelector(':scope > img');
    if (!img) return undefined;
    return mountCard({ sheet, img, card, flakeCanvas: flakes.current, watch: sheet });
  }, []);
  return <div className="xmas-pass" ref={ref} style={{ position: 'absolute' }}>
    <p className="xmas-tag"><b>{TAG[0]}</b> <span>{TAG[1]}</span></p>
    <canvas className="xmas-card-flakes" ref={flakes} aria-hidden="true" />
    <Ribbon />
    <span className="xmas-string" aria-hidden="true" />
    <Bow />
  </div>;
}

// /jam-pass: first child of .family-card.
export function CardWrap() {
  const ref = useRef(null);
  useTie(ref);
  return <div className="xmas-pass xmas-pass-family" ref={ref} style={{ position: 'absolute' }} aria-hidden="true">
    <Ribbon />
    <Bow />
  </div>;
}

// /jam-pass: inside figure.family-example, after the image.
export function PostcardDecor() {
  const ref = useRef(null);
  useEffect(() => {
    const figure = ref.current?.parentElement;
    const img = figure?.querySelector('img');
    if (!img) return undefined;
    return mountCard({ sheet: figure, img, watch: figure });
  }, []);
  return <span className="xmas-anchor" ref={ref} hidden />;
}
