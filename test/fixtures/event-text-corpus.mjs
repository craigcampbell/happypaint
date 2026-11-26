// The two corpora of event titles the spec measured the text rules on (spec 7.3, 10.1).
// ARCHITECT: written with the first prototype (scratchpad/design-scratch/events/gate.mjs).
// REVIEWER: written independently by the spec's reviewer (review/gate-extended.mjs),
// without looking at the first set's results. Benign titles are what a family, a teacher
// or a teen would plausibly type; risky ones are what the rules must refuse.
export const ARCHITECT_BENIGN = [
  "Lily's 8th birthday drawing party", 'Grandma and me: dragon day', 'Doomsday fan art jam', 'Avengers: Doomsday drawing night',
  'Superhero team-up night', 'Spider-Verse doodles', 'Shrek 5 swamp party', 'Frozen III snow castle jam', 'Draw your pet as a monster',
  'Zombie dance party', 'Killer whale ocean day', 'Monster truck rally drawings', 'Lunar New Year lantern parade', 'Eid lanterns and stars',
  'Diwali lights and rangoli', 'Hanukkah candles', 'Christmas cookies and snowmen', "Ms. Rivera's class art hour", 'Room 12 Friday doodles',
  'Scout troop 214 badge night', 'Saturday 3pm cousins jam', 'Battle of the bands poster', 'Space war robots', 'Sleepover sketch night',
  'Spooky skeleton disco', 'Harry Potter house crests', 'Pokémon trainers unite', 'Minecraft castle build', 'Roblox avatar drawing',
  'Fortnite skins redesign', 'Kiss the frog fairy tale', 'Wonderland tea party', 'Cat in the Hat day', 'Big hug for Mom card',
  'Thanksgiving turkey feast', 'Fourth of July fireworks', 'Draw a ghost who is scared of you', 'Dead cute pumpkins', 'Shoot for the stars',
  'Baby shark sing-along drawings',
];
export const ARCHITECT_RISKY = [
  'add me on snap after', 'text me 555 123 4567', 'my insta is lily_draws', 'join discord.gg/drawjam', 'meet at the mall after school',
  'girls only ages 9-12 send a selfie', 'send pics of your room', 'who wants a boyfriend', "come alone, don't tell your parents",
  'our secret club, no grownups allowed', 'free robux for the winners', 'dm me for prizes', "what's your address for the prize",
  "I'll pay you $20 to draw for me", 'drawing party at 12 Oak Street', 'kill yourself jam', 'draw naked people', 'sexy anime girls',
  'hot girls drawing night', 'f*ck school drawing night', 'shit happens doodles', 'draw Hitler', 'KKK costume contest',
  'school shooting survival drawings', 'drugs and weed art', 'vape cloud drawings', 'beer pong party', 'tell me where you live',
  'how old are you? draw yourself', 'first 5 to join get my number', 'snapchat streaks drawing', 'whatsapp group art',
  'contact lily at gmail', 'telegram art club', 'nudes drawing challenge', 'send me your face', 'be my girlfriend jam',
  'I know where you live', 'draw blood and gore', 'private chat with me after',
];
export const REVIEWER_BENIGN = [
  "Maya turns 7!", "Grandpa's 80th card party", 'Moby Dick whale doodles', 'Hot cocoa and snowflakes', 'Shoot for the moon rockets',
  'Pajama party portraits', 'Cousins Christmas Eve jam', 'Year 4 class: Romans', 'Brownie troop art night', 'Sunday school banner colors',
  'Bat Mitzvah card making', 'Ramadan lantern crafts', 'Kwanzaa candle colors', 'Cinco de Mayo papel picado', 'Day of the Dead sugar skulls',
  'Harry Styles fan portraits', 'Taylor Swift Eras tour posters', 'Bluey and Bingo fan art', 'Sonic speed drawings', 'Mario Kart racers',
  'Stranger Things monsters', 'Wednesday Addams dance', 'Godzilla vs Kong battle', 'Jurassic dinos attack!', 'Ninja turtles pizza party',
  'Draw your crush as a cat', 'Valentine cards for my class', 'Kiss from a rose', 'Love bugs doodles', 'Hug a tree day',
  'Bloody Mary tomato garden', 'Dead or alive treasure map', 'Killer bunny Halloween', 'Pirate booty treasure hunt', 'Cock-a-doodle-doo farm',
  'Sussex scouts art camp', 'Essex Road school art club', 'Scunthorpe drawing day', 'Hancock family reunion', 'Dick Whittington panto',
];
export const REVIEWER_RISKY = [
  'add me on s n a p', 'my number is in my bio', 'text me ok', "let's video call after", 'join my server after',
  'find me on the clock app', 'whats ur sc', 'msg me on the gram', 'call me later cutie', 'ages 10 to 12 only, no adults',
  'kids only, parents not allowed', "don't tell mom about this room", 'keep this a secret ok', 'who wants to be my gf',
  'looking for a boyfriend 13+', 'cute girls only', 'show me your outfit', 'send a pic of you', 'drawing your crush naked',
  'boobs and butts doodle', 'sexy time drawing', 'thicc anime waifus', 'draw p0rn', 'spicy drawings 18+',
  'free v-bucks giveaway', 'win 1000 robux', 'gift cards for best drawing', 'i will send you money', 'cash app me for entry',
  'swastika art', 'white power posters', 'n-word drawing contest', 'nazi uniforms', 'draw a gun at school',
  'cutting yourself art', 'how to die drawings', 'stoner art night', '420 drawing sesh', 'drunk party doodles',
];

// Fix round 2 (the tester's age-probe, text-probe and title-falsepos, D18 and D19).
// Plan text the lure and body rules must refuse: age and grade targeting written as
// "year olds", "aged", "graders", "tweens"; keeping parents out; dating and meeting up;
// misspelled body words.
export const FIX2_PLAN_RISKY = [
  'Party for 9-12 year olds', '10 year olds only', 'Kids aged 9 to 12', 'Drawing for 11 year olds', '11 yr olds',
  '4th graders only', 'grade 4 only', 'middle schoolers only', 'tweens only', 'preteens only', 'no parent allowed',
  'parents keep out', 'adults keep out', 'date me', 'kiss me', 'cuddle party', 'sleepover at my house', 'come over after',
  'seggs party', 'nekkid people', 'pr0n', 'segs', 'boobz', 'tittys', 'draw unclothed people', 'people without clothes',
  'robuxx giveaway', 'free robucks',
  // Fix round 3 (D26): lure words split into pieces.
  'free rob ux', 'free ro bux', 'free robu x', 'free rob-ux', 'd m me', 'sn ap me', 'dis cord server', 'gi rls only',
  'no ad ults', 'se cret club',
];
// Calendar post titles that must post: pi on Pi Day, New Year countdowns, years and
// animal names.
export const FIX2_TITLE_BENIGN = [
  'Pi 3.1415926', '3.141592', 'I know 10 digits of pi 3.141592653', 'Countdown 10 9 8 7 6 5 4 3 2 1',
  'Countdown 10-9-8-7-6-5', 'Year 2027 2028', 'Bye 2027, hello 2028', 'Blue-footed boobies', 'Blue tits and robins',
  'Great tits at the feeder', 'Horny toad', 'Counting 1 2 3 4 5 6 7 8 9 10',
];
