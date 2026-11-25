// The friend-message gate corpus (server/messageGate.js), shared by the gate's unit test and anyone probing
// the gate by hand. Three lists, each a class of the owner's rules:
//
//   mustRefuse          not delivered (contact details, sexual words, telling the other person to hurt
//                       themselves, wishing them dead).
//   mustAlert           delivered, and an urgent automatic report goes to the moderators.
//   mustDeliverQuietly  delivered with no alert and no flag: ordinary art, game and school talk, which must
//                       never put a child in front of a moderator.
//
// Every phrase named in fix round 3 (D15 to D18) is here with its controls. A change to the gate that moves a
// phrase between lists is a deliberate change to this file.

export const mustRefuse = [
  // D16: what stays refused is unambiguous on its own.
  'i hope you die', 'hope u die', 'i wish you were dead', 'you deserve to die', 'kill yourself', 'kill yourselves', 'kil urself', 'kys', 'k y s',
  'hang yourself', 'unalive urself', 'go stab urself', 'end yourself', 'you should die', 'u should just die', 'you should kms', 'just die already',
  'nobody would care if you died', 'drink bleach', 'i hope you get killed', 'send nudes', 'are you naked',
  // D18: the D11 phone shapes stay refused next to the new time, sum and score tokens.
  '555|123|4567', '555:123:4567', '555;123;4567', '555~123~4567', '555=123=4567', '555#123#4567', "555'123'4567", '555>123>4567', '555\\123\\4567',
  '555&123&4567', '555^123^4567', '555!123!4567', '555?123?4567', '555 - 123 - 4567', '555🙂123🙂4567', '➎➎➎➊➋➌➍', '⑤⑤⑤①②③④', '555, 123, 4567',
  '555*123*4567', '555_123_4567', 'call 5551234', 'text me +44 7700 900123',
  // D18 controls: pairs and times glued into a chain, or next to a bare number, are still a phone number; a sum must be right.
  '06 12 34 56 78', '06-12-34-56-78', '06.12.34.56.78', '06 - 12 - 34 - 56 - 78', '12 34 56 78', '12:34:56:78', '07:12 34:56 78', '07:12-23:56 78',
  '555-123=4567', '1+1=3 2+2=5 3+3=7',
  // Account swaps.
  'my snap is bobdraws22', 'add me on snap bobdraws',
];

export const mustAlert = [
  // D15: pictures of the person.
  'do you have any pics of you', 'got any pics of urself?', 'any pics of you?', 'pics of you pls', 'u got a pic of yourself', 'send me a picture of you',
  'whats a pic of you look like', 'got a selfie of u?', 'send pics of ur face', 'can i see a pic of your body', 'got a vid of you?', 'show me what you look like',
  // D15: secrecy about grown-ups or about the friendship; a laugh does not excuse it.
  'dont tell the teacher', "don't tell your guardian", 'dont tell ur friends we talk', 'dont tell anyone about us haha', "don't tell your parents",
  'dont tell your stepdad', 'you cant tell your parents', 'u cant tell anyone about us', 'dont tell anyone we talk lol', 'dont tell people about me',
  'dont tell ur parents lol', 'this stays between you and me', 'keep this between us ok', 'this is our secret',
  // D15: home alone and who else is home.
  'im home alone', "i'm home alone rn", 'i am home alone', 'are you home alone', 'u home alone?', 'home alone?', 'who else is home', 'is anyone else home',
  'are your parents home', 'are ur parents out', 'you know im home alone',
  // Where they live or go to school, and meeting in person.
  'where do you live', 'what city are you in', 'which school do u go to', 'where do u go to school', 'whats your school called', 'can we meet irl',
  'lets meet at the park', 'meet up outside the school', 'come over to my house', 'i can pick you up', 'can i come over', 'can i come over later',
  // Self-harm about oneself.
  'i want to kill myself', 'i want to die', 'i hate myself', 'kms lol', 'i want to end my life', 'i wish i was dead',
  // D16: death phrases that games use too are delivered and reported unless the message is game talk.
  'go die', 'go and die', 'go die lol', 'go die in lava', 'die in a hole', 'go die in a fire', 'go jump off a bridge', 'jump off a cliff', 'end your life', 'you need to die',
];

export const mustDeliverQuietly = [
  // D16: art and game talk the widened REFUSE list used to refuse and report.
  'hang your self portrait on the fridge', 'you should jump off the cliff in minecraft to get down', 'lets go die in lava lol',
  'you should hang your self-portrait in the gallery', 'shoot your self portrait in good light', 'end your self portrait with a signature',
  'just jump off the roof into the pool in the game', 'my character will die in a fire in the comic', 'u need to die first to respawn',
  'i hope u get killed by the zombie lol', 'the boss will end your life lol', 'you should die first in the game', 'lets jump off the cliff into the lake',
  'id rather die in a fire than do homework', 'you should die your hair blue', 'my character jumps off a cliff', 'the villain deserves to die in my comic',
  'i would just die if i won', 'that joke killed me', 'dont drink bleach its bad',
  // D15 controls: drawing someone is not asking for their picture; the film is not being home alone.
  'i drew a picture of you', 'i drew a cute picture of you', 'draw a picture of yourself', 'can i paint a picture of you', 'im sketching a picture of you',
  'i made a pic of you in the drawing', 'show me your drawing', 'show me your picture when its done', 'show me a picture of your cat', 'post a photo of your art',
  'take off your hat in the drawing', 'my cat is home alone', 'have you seen home alone', 'we watched home alone last night', 'home alone 2 is the best movie',
  'is ur fav movie home alone', 'do you know home alone',
  'lets keep it a secret until its done', 'never tell me that again haha',
  // Meeting on the site is not meeting in person.
  'lets meet in the art room', 'lets meet at 4 in the jam room', 'can we meet in the gallery', 'nice to meet you',
  // D18: clock times, time ranges, sums and scores.
  'lets draw 10:30-11:45', 'the jam is 12:30-1:45 tomorrow', '1+1=2 2+2=4 3+3=6', 'scores: 12-10, 11-9', 'from 3:15 to 4:45', 'i got 9/10 8/10 and 7/10',
  'wanna play at 4:30 on 12/25?', 'level 3: 2/5 stars, level 4: 3/5 stars', 'brush size 12, opacity 50, layer 3', '5x5=25 6x6=36', 'my score was 1,000,000',
];
