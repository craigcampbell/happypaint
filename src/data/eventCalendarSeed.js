// Drawesome's own drawing days: the seeded calendar series (spec 4.3, words from 12.2).
// Imported by the server (server/eventCalendar.js) and the admin page only; public
// pages read /api/calendar, so this list never enters the public page bundles.
//
// Rules the words follow (spec 7.5 and 7.6): say who celebrates, not what to believe;
// faith festivals and civic days of remembrance get no shared room; season days name
// both hemispheres; fan weeks have generic titles, name the film or book only in the
// description, invite an original idea, and film weeks stay unpublished drafts until
// the owner checks the date (verifySource) and the copyright notice is live.
// Priorities default by kind (holiday 2; day, drawesome and fan 1; others 0).
import { TABLES } from './eventCalendar.js';

const table = (name) => ({ type: 'dates', dates: { ...TABLES[name] } });
const fixed = (month, day) => ({ type: 'fixed', month, day });
const nth = (month, weekday, n) => ({ type: 'nth', month, weekday, n });
const ORIGINAL_BOOK = 'Read the original book ↗';
const SUNDOWN = 'Begins at sundown the evening before.';
const MOON = 'The date depends on the moon and can differ by a day where you live.';

export const SEED_SERIES = [
  // ---- Holidays ------------------------------------------------------------
  {
    id: 'new-years-day', title: "New Year's Day", emoji: '🎆', kind: 'holiday', region: 'world', rule: fixed(1, 1), room: 'EVENTS',
    blurb: 'The first day of the year on the calendar most of the world uses. A day for fresh starts and big wishes.',
    prompt: 'Draw your wish for the new year.', more: ['Draw the year ahead as a creature.'],
  },
  {
    id: 'new-years-eve', title: "New Year's Eve", emoji: '🎉', kind: 'holiday', region: 'world', rule: fixed(12, 31), room: 'EVENTS',
    blurb: 'The last night of the year, when many people stay up to welcome the new one with lights and noise.',
    prompt: "Draw a countdown party for animals who can't stay up late.", more: ['Draw fireworks that make no noise at all.'],
  },
  {
    id: 'mlk-day', title: 'Martin Luther King Jr. Day', emoji: '🕊️', kind: 'holiday', region: 'US', rule: nth(1, 1, 3), room: null,
    blurb: 'A US holiday on the third Monday of January. It honors Dr. Martin Luther King Jr., who worked for equal rights for Black Americans through peaceful protest. Many people spend it helping their community.',
    prompt: 'Draw a neighborhood where everyone is welcome.', more: ['Draw one way you could help someone this week.'],
  },
  {
    id: 'lunar-new-year', title: 'Lunar New Year', emoji: '🏮', kind: 'holiday', region: 'world', rule: table('lunarNewYear'), room: 'EVENTS',
    blurb: 'The start of the year on the lunar calendar, celebrated in China, Korea, Vietnam and by many families around the world with lanterns, food and family visits. Each year has a zodiac animal.',
    prompt: "Draw a lantern parade for this year's zodiac animal.", more: ['Draw a dragon dance that winds down your street.'],
  },
  {
    id: 'valentines-day', title: "Valentine's Day", emoji: '💌', kind: 'holiday', region: 'world', rule: fixed(2, 14), room: 'EVENTS',
    blurb: 'A day for cards and kindness, for friends and family as much as anyone.',
    prompt: 'Draw a kindness card for someone.', more: ['Draw two unlikely best friends.'],
  },
  {
    id: 'st-patricks-day', title: "St. Patrick's Day", emoji: '☘️', kind: 'holiday', region: 'world', rule: fixed(3, 17), room: 'RAINBOW',
    blurb: "Ireland's national holiday, named after a saint, celebrated around the world with green, music and parades.",
    prompt: 'Draw something green and lucky.', more: ['Draw a rainbow with something surprising at the end.'],
  },
  {
    id: 'mothers-day', title: "Mother's Day", emoji: '💐', kind: 'holiday', region: 'US', rule: nth(5, 0, 2), room: null,
    blurb: "Mother's Day in the US, Canada, Australia and many other countries. Others celebrate on different days.",
    prompt: 'Draw a card for someone who looks after you.',
  },
  {
    id: 'fathers-day', title: "Father's Day", emoji: '💙', kind: 'holiday', region: 'US', rule: nth(6, 0, 3), room: null,
    blurb: "Father's Day in the US, Canada, the UK and many other countries. Others celebrate on different days.",
    prompt: 'Draw a card for someone who looks after you.',
  },
  {
    id: 'juneteenth', title: 'Juneteenth', emoji: '🌟', kind: 'holiday', region: 'US', rule: fixed(6, 19), room: null,
    blurb: 'A US holiday on June 19. It celebrates the end of slavery in the United States, remembering June 19, 1865, when the news of freedom reached enslaved people in Texas.',
    prompt: 'Draw what freedom looks like to you.', more: ['Draw a celebration in your neighborhood.'],
  },
  {
    id: 'independence-day-us', title: 'Fourth of July', emoji: '🎇', kind: 'holiday', region: 'US', rule: fixed(7, 4), room: 'EVENTS',
    blurb: 'The US celebrates its independence on July 4 with parades, picnics and fireworks.',
    prompt: 'Draw a parade float for your town.', more: ["Draw fireworks for pets who don't like loud bangs."],
  },
  {
    id: 'halloween', title: 'Halloween', emoji: '🎃', kind: 'holiday', region: 'world', rule: fixed(10, 31), room: 'SPOOKY',
    blurb: 'A night of costumes and pumpkins, celebrated in the US and many other countries. On Drawesome, spooky means cute.',
    prompt: "Draw a friendly ghost's costume party.", more: ['Draw a pumpkin with the biggest smile.'],
  },
  {
    id: 'thanksgiving-us', title: 'Thanksgiving', emoji: '🦃', kind: 'holiday', region: 'US', rule: nth(11, 4, 4), room: 'EVENTS',
    blurb: 'A US holiday on the fourth Thursday of November, for sharing a meal and saying thank you.',
    prompt: 'Draw a thank-you feast for your favorite animals.', more: ["Draw something you're thankful for."],
  },
  {
    id: 'kwanzaa', title: 'Kwanzaa', emoji: '🕯️', kind: 'holiday', region: 'US', rule: fixed(12, 26), days: 7, room: null,
    blurb: 'A week-long celebration of African American culture and family, from December 26 to January 1, with seven candles for seven principles.',
    prompt: 'Draw a kinara with its seven candles: three red, one black and three green.', more: ['Draw a family feast with fruit and corn.'],
  },

  // ---- Faith festivals: prompt only, no shared public room ---------------------
  {
    id: 'holi', title: 'Holi', emoji: '🎨', kind: 'faith', region: 'world', rule: table('holi'), room: null,
    blurb: 'Holi is a Hindu spring festival of colors. People throw bright colored powder, share sweets and welcome spring.',
    prompt: 'Make the most colorful picture you can: no color left out.', note: 'Check the date each year.',
  },
  {
    id: 'eid-al-fitr', title: 'Eid al-Fitr', emoji: '🌙', kind: 'faith', region: 'world', rule: table('eidAlFitr'), days: 3, room: null,
    blurb: 'Eid al-Fitr is celebrated by Muslims around the world at the end of Ramadan, the month of fasting. Families share meals, wear new clothes and visit friends.',
    prompt: 'Draw a night sky with a thin crescent moon and glowing lanterns.', more: ['Draw a table full of sweets to share.'], note: MOON,
  },
  {
    id: 'easter', title: 'Easter', emoji: '🥚', kind: 'faith', region: 'world', rule: { type: 'easter', offset: 0 }, room: null,
    blurb: 'Easter is the most important festival for Christians. Many families also celebrate spring with painted eggs.',
    prompt: 'Design the fanciest painted egg.', more: ['Draw a spring garden waking up.'],
  },
  {
    id: 'passover', title: 'Passover', emoji: '🫓', kind: 'faith', region: 'world', rule: table('passover'), days: 8, room: null,
    blurb: 'Passover is a Jewish festival that remembers the story of the Exodus, with a special family meal called a seder.',
    prompt: 'Draw a table set for a big family meal.', note: SUNDOWN,
  },
  {
    id: 'eid-al-adha', title: 'Eid al-Adha', emoji: '🌙', kind: 'faith', region: 'world', rule: table('eidAlAdha'), days: 4, room: null,
    blurb: 'Eid al-Adha is a Muslim festival celebrated with prayers, family meals and sharing food with people in need.',
    prompt: 'Draw a big table where everyone is welcome.', note: MOON,
  },
  {
    id: 'diwali', title: 'Diwali', emoji: '🪔', kind: 'faith', region: 'world', rule: table('diwali'), room: null,
    blurb: 'Diwali, the festival of lights, is celebrated by Hindus, Sikhs, Jains and some Buddhists. Families light little lamps, share sweets and make colorful rangoli patterns.',
    prompt: 'Draw a rangoli pattern or a street full of little lamps.', note: 'Check the date each year.',
  },
  {
    id: 'hanukkah', title: 'Hanukkah', emoji: '🕎', kind: 'faith', region: 'world', rule: table('hanukkah'), days: 8, room: null,
    blurb: 'Hanukkah is the Jewish festival of lights. For eight nights, families light candles on a menorah, play dreidel and eat fried treats.',
    prompt: 'Draw eight little lights and something cozy to go with them.', note: SUNDOWN,
  },
  {
    id: 'christmas', title: 'Christmas', emoji: '🎄', kind: 'faith', region: 'world', rule: fixed(12, 25), room: null,
    blurb: 'Christmas is celebrated by Christians and by many other families as a winter holiday, or a summer one in the south.',
    prompt: 'Draw the coziest winter scene you can imagine, or a beach Christmas.',
  },

  // ---- Seasons (both hemispheres) ------------------------------------------
  {
    id: 'march-equinox', title: 'March equinox', emoji: '🌱', kind: 'season', region: 'world', rule: table('marchEquinox'), room: null,
    blurb: 'Day and night are almost the same length everywhere. Spring begins in the north and autumn in the south.',
    prompt: "Draw the season that's starting where you live.",
  },
  {
    id: 'june-solstice', title: 'June solstice', emoji: '☀️', kind: 'season', region: 'world', rule: table('juneSolstice'), room: null,
    blurb: 'The longest day of the year in the north and the shortest in the south.',
    prompt: 'Draw the longest day or the longest night.',
  },
  {
    id: 'september-equinox', title: 'September equinox', emoji: '🍂', kind: 'season', region: 'world', rule: table('septemberEquinox'), room: null,
    blurb: 'Day and night are almost equal again. Autumn begins in the north and spring in the south.',
    prompt: 'Draw leaves falling or flowers popping up, depending on where you are.',
  },
  {
    id: 'december-solstice', title: 'December solstice', emoji: '❄️', kind: 'season', region: 'world', rule: table('decemberSolstice'), room: null,
    blurb: 'The shortest day of the year in the north and the longest in the south.',
    prompt: 'Draw a cozy long night or a sunny long day.',
  },

  // ---- World days ------------------------------------------------------------
  {
    id: 'world-art-day', title: 'World Art Day', emoji: '🖌️', kind: 'day', region: 'world', rule: fixed(4, 15), room: 'EVENTS',
    blurb: "A UNESCO day for art, on Leonardo da Vinci's birthday.",
    prompt: "Draw anything, in a way you've never tried before.", more: ['Draw with only three colors.'],
  },
  {
    id: 'earth-day', title: 'Earth Day', emoji: '🌍', kind: 'day', region: 'world', rule: fixed(4, 22), room: 'EVENTS',
    blurb: 'A day around the world for looking after the planet.',
    prompt: 'Draw an invention that helps the planet.', more: ['Draw your favorite place outside.'],
  },
  {
    id: 'childrens-book-day', title: "International Children's Book Day", emoji: '📖', kind: 'day', region: 'world', rule: fixed(4, 2), room: null,
    blurb: "A day for children's books, held on the birthday of the storyteller Hans Christian Andersen.",
    prompt: 'Draw the cover of a book you wish existed.',
  },
  {
    id: 'world-book-day', title: 'World Book Day', emoji: '📚', kind: 'day', region: 'world', rule: fixed(4, 23), room: null,
    blurb: 'A UNESCO day for books and reading.',
    prompt: 'Draw your favorite book character in a brand-new place.',
  },
  {
    id: 'womens-day', title: "International Women's Day", emoji: '💜', kind: 'day', region: 'world', rule: fixed(3, 8), room: null,
    blurb: 'A United Nations day that celebrates women and girls and their rights.',
    prompt: 'Draw a woman or girl who inspires you.',
  },
  {
    id: 'pi-day', title: 'Pi Day', emoji: '🥧', kind: 'day', region: 'world', rule: fixed(3, 14), room: 'EVENTS',
    blurb: 'March 14, or 3.14: a day for the number pi, and for circles of every kind.',
    prompt: 'Draw a picture made only of circles.', more: ['Draw the biggest pie in the world.'],
  },
  {
    id: 'world-bee-day', title: 'World Bee Day', emoji: '🐝', kind: 'day', region: 'world', rule: fixed(5, 20), room: 'EVENTS',
    blurb: 'A United Nations day for bees and the flowers they help grow.',
    prompt: 'Draw a busy day in a beehive.',
  },
  {
    id: 'world-oceans-day', title: 'World Oceans Day', emoji: '🐳', kind: 'day', region: 'world', rule: fixed(6, 8), room: 'OCEAN',
    blurb: 'A United Nations day for the oceans and everything that lives in them.',
    prompt: 'Draw a creature from the deepest part of the sea.',
  },
  {
    id: 'friendship-day', title: 'International Day of Friendship', emoji: '🤝', kind: 'day', region: 'world', rule: fixed(7, 30), room: 'EVENTS',
    blurb: 'A United Nations day for friendship between people, countries and cultures.',
    prompt: 'Draw two friends who live very far apart.',
  },
  {
    id: 'cat-day', title: 'International Cat Day', emoji: '🐈', kind: 'day', region: 'world', rule: fixed(8, 8), room: 'PETS',
    blurb: 'A day for cats, big and small.',
    prompt: 'Draw a cat doing a very important job.',
  },
  {
    id: 'elephant-day', title: 'World Elephant Day', emoji: '🐘', kind: 'day', region: 'world', rule: fixed(8, 12), room: 'EVENTS',
    blurb: 'A day for elephants and the places they live.',
    prompt: "Draw an elephant's birthday party.",
  },
  {
    id: 'peace-day', title: 'International Day of Peace', emoji: '☮️', kind: 'day', region: 'world', rule: fixed(9, 21), room: 'EVENTS',
    blurb: 'A United Nations day for peace around the world.',
    prompt: 'Draw what a peaceful day looks like to you.',
  },
  {
    id: 'animal-day', title: 'World Animal Day', emoji: '🐾', kind: 'day', region: 'world', rule: fixed(10, 4), room: 'PETS',
    blurb: 'A day for every animal, from pets to the wildest creatures.',
    prompt: "Draw an animal that doesn't exist yet.",
  },
  {
    id: 'kindness-day', title: 'World Kindness Day', emoji: '💛', kind: 'day', region: 'world', rule: fixed(11, 13), room: 'EVENTS',
    blurb: 'A day for small kind acts.',
    prompt: 'Draw a kind thing you saw someone do.',
  },

  // ---- Drawesome's own days ----------------------------------------------------
  {
    id: 'dragon-day', title: 'Dragon Day', emoji: '🐉', kind: 'drawesome', region: 'world', rule: fixed(1, 16), room: 'CASTLE',
    blurb: 'A Drawesome day for dragons of every size and mood.',
    prompt: 'Draw a dragon with an unusual hobby.', more: ['Draw the smallest dragon in the world.'],
  },
  {
    // Links out to /inktober. A draft until the Inktober machinery and prompts are
    // updated for 2027 (server/inktober.js is fixed to 2026 today).
    id: 'inktober', title: 'Inktober', emoji: '🖋️', kind: 'drawesome', region: 'world', rule: fixed(10, 1), days: 31, room: null, path: '/inktober',
    blurb: 'Inktober: a month of daily ink drawing prompts. Independent community participation, not affiliated with or endorsed by Inktober.',
    prompt: 'Try an Inktober prompt in your own style.',
    published: false, verifyBy: '2027-09-01',
  },
  {
    // Links out to /advent (server/advent.js). A one-off for 2026: the advent calendar is
    // fixed to that year today, so the series has a single occurrence.
    id: 'advent-calendar', title: 'Advent Coloring Calendar', emoji: '🎁', kind: 'drawesome', region: 'world',
    rule: { type: 'once', start: '2026-12-01' }, days: 25, room: null, path: '/advent',
    blurb: 'Drawesome’s first advent calendar: a new coloring page behind a wrapped door every day from December 1 to 25. Color it on your own, with friends, or print it.',
    prompt: 'Open today’s door and color the page in your own colors.',
  },
  {
    id: 'monster-week', title: 'Friendly Monster Week', emoji: '👾', kind: 'drawesome', region: 'world', rule: nth(7, 1, 3), days: 7, room: 'EVENTS',
    blurb: 'A Drawesome week of friendly monsters.',
    prompt: 'Draw a monster who is scared of something silly.', more: ["Draw a monster's lunchbox."],
  },

  // ---- Fan weeks -------------------------------------------------------------
  // Public-domain book days are published and link to the free original text.
  {
    id: 'wonderland-week', title: 'Wonderland Week', emoji: '🐇', kind: 'fan', region: 'world', rule: fixed(11, 23), days: 7, room: 'EVENTS',
    blurb: "Alice's Adventures in Wonderland was published on November 26, 1865. Lewis Carroll's story and John Tenniel's drawings are now free for everyone to use.",
    prompt: 'Draw the strangest tea party you can imagine.', more: ["Draw a door that's too small for you."], note: 'Draw from the original book.',
    sourceUrl: 'https://www.gutenberg.org/ebooks/11', sourceLabel: ORIGINAL_BOOK,
  },
  {
    id: 'oz-day', title: 'Wizard of Oz Day', emoji: '🌪️', kind: 'fan', region: 'world', rule: fixed(5, 17), room: 'EVENTS',
    blurb: 'The Wonderful Wizard of Oz by L. Frank Baum was published on May 17, 1900, and is now free for everyone to use.',
    prompt: 'Draw your own road to somewhere magical.', note: 'Draw from the original book.',
    sourceUrl: 'https://www.gutenberg.org/ebooks/55', sourceLabel: ORIGINAL_BOOK,
  },
  // Film weeks: unpublished drafts. The owner checks the date against the studio's own
  // announcement, records it in verifySource (admin-only) and publishes. No studio link.
  {
    // Avengers: Doomsday, 2026-12-18. Almost certainly missed (spec open question 7);
    // after 2026-12-20 this one-off series has no occurrence left.
    id: 'superhero-week', title: 'Superhero Week', emoji: '🦸', kind: 'fan', region: 'world', rule: { type: 'once', start: '2026-12-14' }, days: 7, room: 'EVENTS',
    blurb: "Avengers: Doomsday opens in US theaters on December 18, 2026. Whether or not you're seeing it, this is a week for heroes.",
    prompt: 'Invent a hero with a power nobody has thought of yet.', more: ["Draw your hero's sidekick."],
    published: false,
  },
  {
    // The next Spider-Verse film: sources disagree between June 18 and June 25, 2027.
    id: 'spider-hero-week', title: 'Spider Hero Week', emoji: '🕷️', kind: 'fan', region: 'world', rule: { type: 'once', start: '2027-06-14' }, days: 7, room: 'EVENTS',
    blurb: 'The next Spider-Verse film is due in US theaters in June 2027. A week for heroes from every universe.',
    prompt: 'Draw yourself as a hero from a different universe.',
    published: false,
  },
  {
    // Shrek 5, 2027-06-30.
    id: 'ogre-week', title: 'Swamp Ogre Week', emoji: '🧅', kind: 'fan', region: 'world', rule: { type: 'once', start: '2027-06-28' }, days: 7, room: 'EVENTS',
    blurb: 'Shrek 5 is due in US theaters on June 30, 2027. A week for swamps, ogres and unlikely heroes.',
    prompt: 'Draw the coziest swamp house.',
    published: false,
  },
  {
    // Frozen III, 2027-11-24.
    id: 'snow-queen-week', title: 'Snow Queen Week', emoji: '❄️', kind: 'fan', region: 'world', rule: { type: 'once', start: '2027-11-22' }, days: 7, room: 'EVENTS',
    blurb: 'Frozen III is due in theaters on November 24, 2027. A week for ice, snow and magic.',
    prompt: 'Draw a palace made entirely of ice.',
    published: false,
  },
];
