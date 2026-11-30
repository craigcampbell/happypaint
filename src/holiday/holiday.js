// The Christmas season's flourish (docs/specs/holiday.md): a lazy chunk, fetched
// only while the season is on for this visitor (src/hooks/useSeason.js,
// JamPoster.jsx). From January 1 nothing here is requested and the page is
// exactly what it was.
//   poster          the homepage poster's adapter: lights, the tree, the Mona Lisa's hat
//   PassWrap, CardWrap, PostcardDecor   the wrapped Jam Pass blocks (card.jsx)
import './holiday.css';

export { poster } from './posterLights.js';
export { CardWrap, PassWrap, PostcardDecor } from './card.jsx';
