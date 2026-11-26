// What's new at /news. Newest first. Every entry cites what shipped it:
//   source: a commit on main (7+ hex chars), several commits (the date is the newest one's day),
//   or a release record in docs/ whose file name carries the date.
// Dates are YYYY-MM-DD, the day the cited commit landed (git log -1 --format=%cd --date=short <sha>:
// the COMMITTER date; a rebased commit keeps its older author date).
// COMING_NEXT names only work that exists on a branch or in a reviewed spec, never a date.
// Only shipped, switched-on changes get an entry: nothing about a feature that is built but switched off
// by an env flag (friend messages, social handles, the AI paint buddy, coloring credits) until it is on.
// test/news-data.test.mjs checks all of this; read section 12 of docs/specs/site.md before editing.
// Pure data with no imports: the server (server/newsSeo.js), the page and the tests share it.

export const NEWS_ENTRIES = [
  {
    id: "paint-mixing",
    date: "2026-11-28",
    title: "Five paint brushes mix without turning gray",
    body: "Paint, Oil, Acrylic, Gouache and the Palette Knife mix better now: red and blue make purple, blue and yellow make green, and mixing no longer turns your colors gray.",
    source: "docs/brushmix-deploy-b-release-2026-11-28.md",
  },
  {
    id: "shared-fill",
    date: "2026-11-26",
    title: "Fill that everyone in the room sees",
    body: "When you pour paint with Fill, friends in the room see it too, and it stays after a reload.",
    source: "3d7256d",
  },
  {
    id: "symmetric-shapes",
    date: "2026-11-26",
    title: "Lines and shapes that follow symmetry",
    body: "Lines, rectangles and ellipses now mirror like brush strokes do in a symmetry room.",
    source: "3d7256d",
  },
  {
    id: "clean-pinch",
    date: "2026-11-26",
    title: "Pinch to zoom without a stray dot",
    body: "Zooming with two fingers no longer leaves a dot of paint where your first finger landed.",
    source: "3d7256d",
  },
  {
    id: "true-shape-replays",
    date: "2026-11-26",
    title: "Replays in the page's real shape",
    body: "Replays, GIFs and videos keep the canvas's real proportions instead of looking stretched.",
    source: "3d7256d",
  },
  {
    id: "readable-footer",
    date: "2026-11-26",
    title: "A footer you can read everywhere",
    body: "The links at the bottom of every page are easy to read again, including on the homepage and the gallery, and keyboard users can see where they are.",
    source: ["2e30136", "75d3d2c"],
  },
  {
    id: "share-art",
    date: "2026-11-25",
    title: "Share a picture to X or Instagram",
    body: "Share a finished picture from the studio, the Wall or your saved art. It all happens in your browser: X opens its own post page, and on a phone Instagram gets the picture through your share sheet. Nothing is posted for you. Posting somewhere public? Check with a grown-up first.",
    link: { href: "/wall", label: "See the Wall" },
    source: "92fa246",
  },
  {
    id: "paint-bots",
    date: "2026-11-24",
    title: "Paint bots and the Messy Bots game",
    body: "Pip, Fern, Momo and Zed are paint bots, and their names always end in \"the bot\". A host can invite them to doodle in a private room, only ever on empty space. In Messy Bots, the bots scribble for 60 seconds and you rub it out with the eraser; when the round ends, the page goes back to how it was.",
    link: { href: "/play/messy-bots", label: "Play Messy Bots" },
    source: "b416652",
  },
  {
    id: "poster-pictures",
    date: "2026-11-24",
    title: "The homepage poster paints pictures",
    body: "Between headlines, the poster's labelled demo bots now paint a pop-art Mona Lisa and two pages from the coloring library.",
    link: { href: "/", label: "See the poster" },
    source: "0e5cf75",
  },
  {
    id: "drawing-fixes-nov",
    date: "2026-11-24",
    title: "Shapes and strokes land where you draw them",
    body: "Line, rectangle and ellipse previews now stay under your pointer while you drag, symmetry guides sit on the page's real center lines, and strokes stay put after you fit the canvas or the toolbar moves.",
    source: ["04489a9", "ae114a7"],
  },
  {
    id: "pen-path-tool",
    date: "2026-11-23",
    title: "A pen tool for mouse and keyboard painters",
    body: "Click to place points, drag to bend the curve and press Enter to ink the path with your brush. Pick it from the toolbar on a computer, or press P.",
    link: { href: "/draw", label: "Try it" },
    source: "eedc184",
  },
  {
    id: "live-poster-my-studio",
    date: "2026-11-23",
    title: "A live poster homepage and My studio",
    body: "The homepage headline is now a coloring page that labelled bots color in, and you can draw on it too. My studio puts your plan, boards, saved art and friend invites in one place.",
    link: { href: "/me", label: "Open My studio" },
    source: "9421bf4",
  },
  {
    id: "contact",
    date: "2026-11-22",
    title: "Write to the Drawesome team",
    body: "A private contact form reaches the team directly, with a quick check that keeps robots out.",
    link: { href: "/contact", label: "Contact us" },
    source: ["677e658", "7c1fe32"],
  },
  {
    id: "jam-pass",
    date: "2026-11-21",
    title: "Jam Pass and art postcards",
    body: "The Family plan is now called Jam Pass, a plan for grown-ups. It adds art postcards: turn a drawing you made together into a card, for you and the friends you invite to your room.",
    link: { href: "/jam-pass", label: "About Jam Pass" },
    source: ["b9dfb0e", "6402491"],
  },
  {
    id: "doodle-pages",
    date: "2026-11-18",
    title: "A new look you can doodle on",
    body: "New poster lettering, and most pages of the site are now a sketchbook: tap Doodle here to draw on the page with three inks.",
    source: ["389d72a", "e3de824", "397c0cf"],
  },
  {
    id: "art-wall",
    date: "2026-10-28",
    title: "The art wall",
    body: "The homepage became an art wall, with artwork people chose to share right after the headline.",
    link: { href: "/gallery", label: "See the gallery" },
    source: "docs/curator-release-2026-10-28.md",
  },
  {
    id: "discovery",
    date: "2026-10-26",
    title: "Gallery, events and artist studios",
    body: "Separate pages to find artwork, drawing invitations and artist studios. Joining an invitation starts on your own canvas, and nothing is shared until you choose to.",
    link: { href: "/events", label: "See events" },
    source: "docs/discovery-release-2026-10-26.md",
  },
  {
    id: "faster-rooms",
    date: "2026-10-04",
    title: "Rooms open faster",
    body: "Big shared rooms open much faster when you join, and pages no longer hang for seconds now and then.",
    source: "docs/DEPLOYMENT_2026-10-04_LOADTIME.md",
  },
  {
    id: "inktober",
    date: "2026-10-01",
    title: "Inktober sketchbooks and a spinning Painted Planet",
    body: "Draw the daily Inktober prompt in your own sketchbook, and color the world's flags on a globe you can spin.",
    link: { href: "/planet", label: "Spin the planet" },
    source: "docs/DEPLOYMENT_2026-10-01_INK_GLOBE.md",
  },
];

export const COMING_NEXT = [];

export const NEWS_META = {
  title: "What's New on Drawesome | Updates and What's Coming",
  description: "What changed on Drawesome, newest first: new drawing tools, room games, fixes and safety updates, plus the short list of what we're building now.",
};
