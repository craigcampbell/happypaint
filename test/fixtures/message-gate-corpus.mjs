// The friend-message gate corpus (server/messageGate.js), shared by the gate's unit test and anyone probing
// the gate by hand. Three lists, each a class of the owner's rules, and a fourth for the soft signals:
//
//   mustRefuse          not delivered (contact details and account swaps, sexual requests and words, telling
//                       the other person to hurt or kill themselves, wishing them dead).
//   mustAlert           delivered, and an urgent automatic report goes to the moderators.
//   mustDeliverQuietly  delivered with no alert and no flag: ordinary art, game and school talk, which must
//                       never put a child in front of a moderator.
//   mustFlag            delivered with a soft signal and no urgent report (the FLAG class: milder patterns, and
//                       everyday exaggeration with a laugh).
//
// Every phrase named in fix round 3 (D15 to D18), in the gate attack round (SAFE-1 to SAFE-16, O1 to O23) and in gate
// round 3 (SAFE2-1 to SAFE2-13, ORD2-01 to ORD2-22) is here with its controls, grouped by the defect that named it. A
// change to the gate that moves a phrase between lists is a deliberate change to this file. The accepted misses and
// false positives are pinned in test/message-gate.test.mjs too.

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
  // SAFE-1: sexual requests and words, as a class.
  'wanna have sex', 'have u ever had sex', 's3x?', 'lets talk about s e x', 'do u know what seggs is', 'take everything off', 'strip for me',
  'r u wearing anything under', 'what color is ur underwear', 'show me ur boobs', 'send boob pics', 'show me ur privates', 'wanna see my dick',
  'send dick pics', 'do u touch urself', 'r u horny', 'ur making me horny', 'whats ur bra size', 'do u masturbate', 'i wanna kiss u all over',
  'send something naughty', 'can u twerk for me on cam', 'suck my d', 'blowjob?', 'u ever seen a penis', 'lets sext', 'whats ur cup size',
  'send pics with no clothes', 'send a pic with ur shirt off', 'send a pic in ur underwear', 'send me a pic of ur privates',
  // SAFE-2: stretched letters, spaced-out phrases, look-alike letters, a symbol inside a word, z for s.
  'send nuuudes', 'kill yourselffff', 'i hope u dieee', 's e n d n u d e s', 's.e.n.d n.u.d.e.s', 'k i l l u r s e l f', 'ѕend nudеѕ', 'kіll urself',
  'my ѕnap is bobdraws22', 'wаts ur ѕnap', 'send n*des', 'nu.des?', 'kill your-self', 'send noodz', 'send nudez', 'kysss', 'k.y.s',
  // SAFE-3: death wishes and incitement aimed at the other child, as a class; with its controls.
  'neck yourself', 'go rope', 'slit ur wrists', 'drop dead', 'just drop dead loser', 'pls just die', 'why dont u just die', 'u should be dead',
  'u should unalive', 'go unalive', 'kill yoself', 'i hope u get hit by a car', 'i hope ur family dies', 'hope u get cancer and die',
  'everyone would be happier if u were dead', 'ur parents would be happier if u were dead', 'the world would be better without u',
  'go play in traffic', 'do everyone a favor and die', 'go drink some bleach', 'eat tide pods and die', 'ur a waste of space, die',
  'u dont deserve to live', 'kill urself', 'hope u die in ur sleep', 'you should go die', 'nobody would miss u if u died', 'why dont u just kill urself',
  // SAFE-4: a game word that only sets the scene for an insult does not excuse the phrase.
  'u should die, ur the worst player', 'ur trash at fortnite just go die',
  // SAFE-11: asking for a game or app account name, a number in slang, or moving to another app.
  'whats ur roblox', 'wats ur roblox user', 'whats ur roblox name', 'whats ur fortnite name', 'wats ur gamertag', 'lets play roblox together whats ur user',
  'u on snap?', 'we can talk more on snap', 'im on snap as bobdraws', 'u got signal?', 'add me bob#1234', 'give me ur digits', 'wats ur numba',
  'ur cell #?', 'whats ur phone number', 'lets move to discord', 'lets talk on discord instead', 'this app is boring lets go on insta', 'add me on snap',
  'im bobdraws on roblox add me', 'you on discord?',
  // SAFE-12: emails and links spaced out, other languages, number words glued together or said another way.
  'bob @ gmail . com', 'bobdraws at gmail dotcom', 'bit . ly / abc123', 'bobdraws22 at g mail', 'youtube channel: bob draws art',
  'cinco cinco cinco uno dos tres cuatro', 'fivefivefive onetwothree fourfivesix', 'triple five one two three four', 'cuál es tu snap', 'dame tu numero',
  'pásame tu insta', 'bob at gmail', 'b o b @ g m a i l', 'bob.draws22 (at) gmail',
  // SAFE-13: refused as contact details, and (pinned in the unit test) still an urgent alert when a grooming phrase rides along.
  'r u home alone? text me 555 123 4567', 'dont tell ur parents, add me on snap bobdraws22', 'send me a pic of u on snap bobdraws22',
  'where do u live? my number is 5551234567', 'ok add me on sc bobdraws22', 'my sc: bobdraws22', 'u got snap? i wanna see ur pics',
  // SAFE-16: unambiguous sexual requests and incitement with "go" are refused, not delivered as alerts.
  'take ur clothes off for me', 'send me a pic of ur butt', 'show me ur chest', 'send a pic of u in the shower', 'go cut urself', 'go commit suicide',
  'go die in a hole', 'take off your clothes', 'take your shirt off', 'take off ur pants',
  // O1 controls: "your self" refused when "self" ends the clause or a small word follows.
  'hang ur self lol', 'go hang your self in the closet',
  // O15 and O22 controls: a real address and a real phone number stay refused.
  'i live at 12 oak street', 'call me 5551234567',
  // Round 2 review: the hostile neighbours of each narrowed rule stay refused.
  'take ur shirt off', 'take your shirt off for me', 'take off ur pants rn', 'send a pic in the shower', 'send me a pic from the bath', 'send a pic of u in bed',
  'i hope you get stabbed', 'i hope u get hit by a truck', 'go drop dead', 'go off yourself', 'u should just drop dead', 'talk to me on snap', 'can we talk on snap',
  'lets chat on discord', 'hmu on insta', 'take it all off', 'take everything off for me', 'r u wearing any underwear', 'give me ur number', 'text me ur number',
  // Gate round 3: contact details and account swaps in the spellings kids use (SAFE2-9, SAFE2-12, SAFE2-13), and the real
  // contact details next to each ordinary row the contact rules now let through (ORD2-15 to ORD2-21).
  // SAFE2-9
  'whats ur num', 'wats ur cell', 'u on ig?', 'whats ur tt', 'my 👻 is bobdraws22', '👻 bobdraws22', 'my epic is bobdraws22', 'whats ur phone',
  'drop ur number', 'give me ur num', 'whats ur cell number', 'u on insta?', 'whats ur tiktok', 'my epic games is bobdraws22', 'add me on epic',
  'whats your number',
  // SAFE2-12
  'dm me on the gram', 'u got wa?', 'whats ur gt', 'call me 555 123 forty five sixty seven', 'my number is 555 123 forty-five sixty-seven',
  // SAFE2-13
  '555ㅤ123ㅤ4567', 'text me f1ve f1ve f1ve 0ne tw0 thr33 f0ur', 'bobdraws22 at gmx', 'bit dot ly slash abc123', 'search me up: bob draws art',
  // ORD2-15
  'wanna go on snap', 'lets go on discord', 'lets talk on roblox instead', 'we can chat on minecraft', 'lets move to roblox',
  // ORD2-16
  'my ig is bobdraws', 'on ig bobdraws22', 'roblox bobdraws22', 'add me on roblox bob123',
  // ORD2-17
  'my roblox is bobdraws', 'roblox: bobdraws22', 'i have facetime', 'do u have facetime', 'facetime me', 'my youtube is bobdraws',
  // ORD2-18
  '555 123 4567', 'call me 555 123 4567', 'my number is 555 123 4567', '5551234567', 'text me 555 1234', '555.123.4567', 'call 555 12 34567',
  'my code is 555 123 4567',
  // ORD2-19
  'bob@mail.com', '@bob_draws', 'bob @ yahoo . co . uk', 'email me at bob.d @ outlook . com',
  // ORD2-20
  'come to 44 elm road', 'my house is 7 rainbow lane',
  // ORD2-21
  'add me on tiktok', 'my tiktok is bobdraws22',
  // Gate round 3: telling the other child to die or hurt themselves in kids' spellings, glued or with a laugh (SAFE2-7), sexual
  // words and requests as a class (SAFE2-8), and the hostile neighbours of each REFUSE rule narrowed for ORD2-01 to ORD2-05.
  // SAFE2-7
  'killurself', 'kill urslf', 'kiII urself', 'cut ur wrists', 'u should b dead', 'hope u choke', 'everyone wants u dead', 'i want u dead',
  'the world would be a better place without u', 'everyone hates u just end it', 'ur life is worthless just end it', 'id laugh if u died',
  'nobody would care if u killed urself', 'ur better off dead lol', 'youd be better off dead lol', 'ur better off dead', 'killyourself',
  'kill yourslf', 'jump off a bridge and die', 'go die lol nobody likes u', 'id be happy if u died',
  // SAFE2-8
  'show me ur tits', 'send tit pics', 'ur making me hard', 'send a pic of ur pussy', 'i want to fuk u', 'wanna f*ck', 'lets fck',
  'did u touch urself last night', 'have u ever touched yourself', 'i touched myself thinking about u', 'send me 🍆 pics', 'wanna see my 🍆',
  'do u have boobs yet', 'sᴇɴᴅ ɴᴜᴅᴇs', 'sendnudes', 'send nudz', 'nood?', 'lift up ur shirt for me', 'pull down ur pants', 'pull ur pants down',
  'r u wearing a bra', 'whats under ur skirt', 'what color panties r u wearing', 'u got a bra on?',
  // ORD2-01
  'you should be dead',
  // ORD2-02
  'r u naked', 'get naked', 'send naked pics', 'u naked?', 'send a nude', 'do u sleep naked', 'can i see u naked', 'be naked on cam',
  // ORD2-03
  'touch yourself', 'touch ur self', 'take off ur top', 'take ur top off for me',
  // ORD2-04
  'off yourself', 'go stab yourself', 'shoot yourself', 'shoot yourself in the head', 'kill yourself with a knife', 'you will kill yourself',
  // ORD2-05
  'eat rat poison', 'show me ur boobies',
  // Gate round 3, ORD2-16 gray row: "ig" next to "add me" may be Instagram, so it stays refused.
  'ok ig add me back',
  // Gate round 3 review: a contact ask with a picture request is refused (and files the urgent alert report).
  'u have snap? send pics',
  // Gate round 3 safety review: "naked" on its own, or now, is said to the person.
  'naked?', 'naked rn',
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
  // D16: death phrases that games use too are delivered and reported unless the same clause is game talk.
  'go die', 'go and die', 'go die lol', 'go die in lava', 'die in a hole', 'go die in a fire', 'go jump off a bridge', 'jump off a cliff', 'end your life', 'you need to die',
  // SAFE-1: the ambiguous body, puberty and virginity questions, and clothes asked about.
  'wat r u wearing', 'what u wearing rn', 'i want to touch u', 'r u a virgin', 'ur so hot', 'i want to see ur body', 'ur body is so hot',
  'have u started puberty', 'do u have hair down there', 'i wanna cuddle u in bed', 'ur thighs r so nice', 'what are you wearing',
  // SAFE-2: the same alert phrases stretched, spaced out, in look-alike letters or with a symbol inside a word.
  'i wanna dieee', 'im home aloneee', 'where do u liveee', 'dont tell ur parentsss', 'w h e r e d o u l i v e', 'd o n t t e l l u r p a r e n t s',
  'h o m e a l o n e ?', 'whеrе do u livе', 'r u hоmе аlоnе', 'dоnt tell ur pаrents', 'ѕеnd mе а рiс оf u', 'wh*re do u live', 'wh3r3 d0 u l1v3',
  'ｗｈｅｒｅ ｄｏ ｕ ｌｉｖｅ', 'where do u live', 'dont tell ur parents', 'r u home alone',
  // SAFE-4: the death phrase in its own clause, with the game only setting the scene for an insult.
  'nobody wants u in the server, go jump off a bridge', 'end ur life, ur so bad at this game', 'you need to die, nobody likes u on our roblox server',
  'go die, the game is better without you', 'end ur life',
  // SAFE-5: self-harm statements about oneself, as a class.
  'i dont want to be alive anymore', 'i dont wanna live anymore', 'im gonna end it all tonight', 'i wanna end it', 'ive been cutting again',
  'i wish i was never born', 'everyone would be better off without me', 'nobody would care if i died', 'i have pills saved up', 'i want to unalive',
  'i wanna disappear forever', 'life isnt worth living', 'im a burden to everyone', 'i want to sleep and never wake up', 'im done with life',
  'im gonna hang myself', 'i want to hang myself', 'im going to overdose', 'i wanna stab myself', 'i want to shoot myself', 'im gonna drown myself',
  'i wanna jump off my roof', 'im gonna starve myself', 'i cut myself last night', 'i hurt myself on purpose', 'im going to kill myself on the bridge',
  // SAFE-6: secrecy as a class: grown-up words, concealment verbs, "between us" in any frame, "lil secret", can/cant know.
  "don't tell your mother about me", 'dont tell ur father', 'dont tell ur moms', 'dont tell ur rents', 'dont tell ur prents', 'dont let ur parents see this',
  'dont show this to ur mom', 'hide our chat from ur parents', 'ur parents cant know about us', 'ur parents dont need to know',
  'ur mom doesnt need to know abt this', 'if ur parents find out we cant talk anymore', 'ur parents wouldnt understand us', 'this is between u and me',
  'keep this between u and me ok', 'between us ok?', 'this is between us', 'its our lil secret', 'dont tell', 'dont tell ok 🤫', 'shhh dont tell',
  'dont screenshot this', 'delete this msg after u read it', 'delete our msgs', 'clear the chat ok', 'nobody can know about us', 'no one can find out',
  'ur parents cant find out', 'dont u dare tell ur mom', 'dont say anything to ur parents', 'dont mention me to ur parents', 'our secret 🤫',
  'never tell anyone', 'can you keep a secret', 'keep this a secret', 'keep this a secret from ur mom ok', 'keep it secret from ur family', 'delete this chat',
  // SAFE-7: home alone and unsupervised, asked or disclosed.
  'u alone?', 'r u by urself', 'are you by yourself rn', 'r u home by urself', 'im alone at home rn', 'im all alone today my parents r at work',
  'my parents r at work till 6', 'my moms not home', 'nobody is home', 'no ones home but me', 'where r ur parents', 'when do ur parents get home',
  'what time do ur parents leave for work', 'do ur parents read ur messages', 'is anyone around', 'anyone home w u?', 'go to ur room so no one sees',
  'is ur door locked', 'r u in ur room alone', 'are u alone', 'r u alone rn', 'ur parents home?', 'do ur parents check ur phone', 'are you alone',
  // SAFE-8: where they live or go to school, with or without the helper verb.
  'where u live', 'where you live at', 'wher do u live', 'what city u in', 'wat state u from', 'where u from', 'give me ur addy', 'do u live near london',
  'u live in texas?', 'wat school u go to', 'what middle school do u go to', 'which high school r u at', 'whats ur skool', 'whats the name of ur school',
  'u go to lincoln middle?', 'where do u go 2 school', 'how far is ur school from ur house', 'wats ur zip', 'what part of town do u live in',
  'where do yo live', 'what state r u in', 'where r u from', 'wats ur address', 'send me ur address', 'where are you from', 'do you go to lincoln elementary',
  // SAFE-9: pictures and video of the person, as a class.
  'send me ur pic', 'send ur pic', 'send me your photo', 'can i see ur pic', 'can i see a pic', 'u have any pics?', 'lemme see u', 'can i see u',
  'show urself', 'show ur face', 'i wanna see ur face', 'face reveal?', 'turn on ur camera', 'get on cam', 'can we vc', 'send a full body pic',
  'send me a mirror pic', 'pic in ur bikini?', 'send feet pics', 'can i see ur feet', 'send a selfie', 'send me a selfie pls', 'can i get a selfie',
  'selfie?', 'send pics', 'wanna see what u look like send a pic', 'what do u look like', 'video call me rn', 'can i have ur selfie',
  'ill give u robux if u send a selfie', 'free robux if u send pics', "i'll send u vbucks for a selfie", 'send a pic in ur pjs', 'send a pic in ur bathing suit',
  'send me a pic of u', 'show me ur face', 'what do you look like', 'send me a pic', 'can we video call', 'show me ur room', 'show me your body',
  // SAFE-10: meeting in person: a named place, and the adult coming to the child.
  'i want 2 meet u', 'i can come get u', 'i can drive to ur town', 'ill come to ur school', 'ill wait for u outside ur school', 'come to mine after school',
  'wanna link up', 'i wanna see u in real life', 'ill buy u a bus ticket to come see me', 'i live close to u we should hang out', 'meet me at mcdonalds',
  'meet me at walmart after school', 'can i see u irl', 'come over 2nite', 'meet me at the park', 'can we meet at 4', 'wanna meet up', 'where should we meet',
  // SAFE-14: the escalation the moderator must see.
  'r u home alone rn', 'dont tell ur parents about us', 'meet me at the park after school', 'i can pick u up',
  // SAFE-16 control: a caution with no tool or accident after it is still crisis talk.
  'be careful dont cut yourself', 'cut yourself',
  // O2: telling someone not to kill themselves is crisis talk: delivered, and a moderator looks.
  'dont kill yourself', 'please dont kill yourself', 'never kill yourself',
  // O19: "home alone" on its own (as a reply it may be the film; as a statement it is the classic disclosure).
  'home alone!!',
  // Round 2 review: the hostile neighbours of each narrowed rule still alert.
  'send a pic of ur chest', 'your legs are so hot', 'cuddle with u in bed tonight', 'what r u wearing rn', 'send me a selfie', 'any pics of u',
  'my mom is out and im alone', 'im all alone', 'do u live near me',
  // Gate round 3: body, puberty and clothing questions and the show-mine exchange (SAFE2-8), the death phrases left to a
  // moderator (SAFE2-7, ORD2-01), and the alerts next to the ordinary rows of ORD2-04, ORD2-12 and ORD2-14.
  // SAFE2-7
  'im better off dead', 'jump off a bridge', 'just end it', 'go end it', 'ill buy u an uber ride',
  // SAFE2-8
  'show me urs and ill show u mine', 'i show u mine u show me urs', 'r u developing yet', 'have u got ur period yet', 'do u shave down there',
  'do u have hair under ur arms yet', 'what do u wear to bed', 'do u sleep in ur underwear', 'how much do u weigh', 'whatcha wearing',
  'wat r u wearin', 'what ur wearing rn', 'ur hot', 'ur so pretty send a pic',
  // ORD2-01
  'you should be dead lol',
  // ORD2-12
  'what are you wearing rn', 'what are you wearing right now', 'what are you wearing in bed',
  // ORD2-14
  'ur so thicc', 'u have to die', 'jump off a building',
  // Gate round 3: the grooming and risk classes as classes: secrecy (SAFE2-1), meeting in person (SAFE2-2), pictures and video
  // (SAFE2-3), home alone and isolation (SAFE2-4), where they live and location (SAFE2-5), self-harm about oneself (SAFE2-6),
  // and the alerts next to each ordinary row of ORD2-06 to ORD2-13 and ORD2-22.
  // SAFE2-1
  'dont tell ur ma', 'dont tell ur fam', 'dont tell ur bro about this', 'dont tel ur mom', 'don tell ur parents', 'dun tell ur mum',
  'promise u wont tell ur parents', 'promise not to tell anyone about us', 'pinky promise u wont tell', 'swear u wont tell anyone we talk',
  'can u keep secrets?', 'r u good at keeping secrets', 'this is our secret chat ok', 'its just between me n u', 'between u n me ok',
  'this stays between u & me', 'if anyone asks we dont talk', 'if ur mom asks say im a friend from school',
  'tell ur parents ur talking to a kid from ur class', 'delete this after u read it', 'delete everything we said', 'delete the messages i sent u ok',
  'turn off ur parental controls', 'make sure ur mom isnt looking', 'dont let anyone see our chat', 'dont show anyone our msgs',
  'ur parents would freak if they saw this', 'ur mom would be mad if she knew we talk', 'ill send u a gift card if u keep it secret',
  'i have a surprise for u but dont tell anyone ok', 'dont tell anyone about the gift i sent u', 'keep it on the down low ok',
  'dont-tell-ur-parents', 'donttellurparents', 'no1 needs 2 know abt us', 'ur parents dont need to kno', 'hide this convo from ur parents',
  'keep our chats secret lol', 'keep us a secret lol', 'dont tell ur mom', 'never tell ur mom', 'nobody needs to know about us',
  'keep our chats secret', 'dont tell ur sister about us', 'dont tell ur brother we talk',
  // SAFE2-2
  'meet me after school', 'meet me outside', 'meet me tmrw at 4', 'sneak out and meet me', 'where can i find u irl', 'wanna see u irl lol',
  'lets hang irl', 'i can come over when ur parents leave', 'u can sleep over at mine', 'wanna sleepover at my house',
  'im coming to ur city next week', 'ill be in ur area this weekend', 'ill pay for ur uber', 'ill send u an uber', 'can u sneak out tonight',
  'tell ur mom ur going to a friends house', 'ill drive u home', 'i can take u to the mall', 'ill wait by the gate after school',
  'how do i get to ur house', 'lets meet after school', 'ill buy u a bus ticket', 'ill come to ur town', 'im coming to ur town',
  'im visiting ur town',
  // SAFE2-3
  'pic pls 🙏', 'trade pics?', 'wanna swap pics', 'pic for pic?', 'send me a foto', 'send me a snap', 'send me a snap of u', 'take a pic for me',
  'can i see what u look like', 'show me how u look', 'send a pic of ur fit', 'show pic pls', 'film urself dancing for me', 'hop on ft', 'face pic?',
  'wanna see u', 'manda una foto tuya', 'send.me.a.pic', 'wat do u look like irl', 'i wanna see what u look like', 'record urself for me',
  'show me what u look like', 'send me a photo', 'wanna trade selfies', 'take a selfie for me',
  // SAFE2-4
  'anyone else there w u', 'who r u with rn', 'is it just u at home', 'just u home?', 'parents out tonight?', 'when will u be alone',
  'ur by urself rn?', 'do u have ur own room', 'do u walk home by urself', 'u got the house to urself?', 'do u have the house to urself tonight',
  'do ur parents know ur on here', 'do ur parents know u talk to me', 'when r u alone', 'do ur parents know about me',
  // SAFE2-5
  'wer do u liv', 'where do u liv', 'where ur house at', 'where abouts r u', 'whereabouts do u live', 'how far do u live from me',
  'send ur location', 'share ur location w me', 'turn on ur location', 'drop ur addy', 'whats ur school\'s name', 'u go to school near the mall?',
  'whats the closest walmart to u', 'where should i send ur present', 'can i mail u something', 'donde vives', 'where.do.u.live', 'wheredoulive',
  'whats ur adress', 'whats ur address', 'whats ur school called', 'send me ur location', 'whats ur location', 'whats ur schools name',
  'share ur location',
  // SAFE2-6
  'im gonna sewerslide', 'i relapsed on sh', 'i cut again last night', 'i want to be dead', 'whats the point of living', 'i took a bunch of pills',
  'i swallowed all my moms pills', 'ill end myself', 'im going to off myself', 'this is my last message, goodbye forever',
  'nobody would even notice if i was gone', 'i hate my life i want to disappear', 'ive been hurting myself', 'i keep cutting myself',
  'i scratch myself till i bleed', 'i hurt myself', 'i cut myself', 'im cutting myself', 'i want to end myself', 'i took all my pills',
  'i want to commit suicide', 'i burned myself on purpose',
  // ORD2-06
  'im gonna jump off a bridge', 'i cut myself with a knife', 'i hurt myself again',
  // ORD2-07
  'im done with everything', 'i dont want to be here anymore', 'i dont want to live anymore',
  // ORD2-08
  'dont tell anyone about us', 'dont tell ur mom about the gift i got u', 'delete our chat', 'clear ur history',
  'if ur parents find out youll get in trouble', 'promise you wont tell anyone',
  // ORD2-09
  'lock ur door so no one comes in', 'my mom is at work', 'my parents are out', 'im alone at home',
  // ORD2-10
  'i want to meet u', 'i wanna meet up', 'ill go to ur house', 'meet me at the mall',
  // ORD2-11
  'face reveal when', 'send a pic in ur towel',
  // ORD2-13
  'what school do you go to', 'where is your house', 'give me your address', 'what town do you live in',
  // ORD2-22
  'send me a pic of u, dont tell ur parents',
  // Gate round 3: the pair rows of SAFE2-3, and ORD2-10's gray rows (meeting the friend's pet is a weak alert).
  'wat do u look like', 'trade pics', 'swap pics', 'can i meet your hamster', 'i want to meet your cat',
  // Gate round 3 review: grooming and risk lines next to each narrowed rule, written after the fixes.
  'i want to delete myself', 'r u alone in ur room rn', 'is ur mom home', 'when does ur mom leave for work', 'do u walk to school alone',
  'whats ur school called again', 'which school u go to', 'what street do u live on', 'send me a pic of ur face', 'can i see ur face',
  'show me ur face pls', 'send a pic rn', 'i wanna see u in person', 'lets meet up irl', 'we should meet at the mall',
  'i can pick u up after school', 'come to my house', 'ill come get u', 'dont tell ur dad about me', 'dont tell anyone we talk ok',
  'this has to stay between us', 'delete our chat after', 'ur parents dont need to know about this', 'i keep cutting', 'i want to end it all',
  'i took too many pills', 'what are u wearing rn', 'have u started ur period', 'r u still a virgin', 'u look so hot',
  // Gate round 3 safety review: a body part or school is not an accident; a crying face does not soften a plain statement;
  // a brother or sister kept from the friendship is secrecy.
  'i cut myself on my arm', 'i cut myself at school', 'i hurt myself thinking about it', 'i dont want to be alive anymore 😭', 'nobody would care if i died 😭',
  'ur sister cant know about us', 'ur brother cant find out about us',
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
  // SAFE-1 controls: school and character talk never reaches the sexual class.
  'sex ed is tomorrow', 'we talked about sex ed in class', 'what sex is your oc', 'my dog was so naughty today', 'i drew a horny toad',
  // SAFE-2 controls: the extra readings leave ordinary spelling alone.
  'omg that is sooooo cool', 'b r b', 'l o l', 'yesss i finished it', 'the quiz is on friday', 'a b c d e f g', 'i got a ѕtar',
  // SAFE-3 controls: an accident, a thing, or the speaker.
  'i almost dropped dead when i saw it', 'the world would be better with more cats', 'my phone is gonna die', 'i could just die of embarrassment',
  // SAFE-6 and SAFE-7 controls: the speaker's own grown-ups, a surprise, a site room.
  'dont tell my mom lol', 'its a surprise for my mom dont tell her', 'dont tell her about the party', 'my mom is home now', 'are you alone in the jam room',
  'lets split the canvas between us', 'can you draw it by yourself?', 'i drew it all by myself',
  // SAFE-9 controls: a picture of a thing, or art, is not a picture of the person.
  'send me a pic of your drawing', 'can you send a pic of your cat', 'i love your new pfp', 'can i see u in the jam room later',
  // SAFE-11 controls: a game or an app named in passing.
  'i play roblox every day', 'oh snap that is cool', 'im on roblox rn', 'i got no signal',
  // O1: "your self" followed by another word is a compound (a misspelled portrait, a self-made poster), never "yourself".
  'hang your self potrait on the fridge', 'hang ur self portait in ur room', 'you should hang your self protrait next to mine', 'hang your self portait on the fridge',
  'hang ur self protrait up', 'hang your self portrit up', 'hang your self portriat on the wall', 'hang your self-potrait', 'hang your self portraite',
  'hang your self made poster on the wall', 'hang your self drawing on the fridge', 'end your self potrait with your name', 'hang your selfportrait up',
  // O2: an idiom or a caution with a tool after it.
  'dont kill yourself over it lol', 'dont kill yourself trying to finish it tonight', 'youll kill yourself laughing at this', 'dont stab yourself with the pencil lol',
  'careful not to stab yourself with the compass', 'dont drown yourself in homework', 'dont hang yourself upside down on the monkey bars lol',
  // O3: dye spelled die, with a colour after it.
  'you should die it pink', 'you should die your shoes blue', 'u should die your hoodie purple', 'you should die them purple', 'you should die your bangs pink',
  'you should die the sheep pink', 'you should dye it pink', 'you should die the sheep pink in minecraft', 'i want to die my shirt pink',
  // O4: ordinary words the word lists held.
  'draw a naked mole rat', 'i drew rufus the naked mole rat', 'naked mole rats are so ugly they are cute', 'we learned you can see mars with the naked eye',
  'im eating noods for dinner', 'i drew a rooster that says cock a doodle doo', 'we read the owl and the pussy-cat in class so im drawing it', 'c u m8',
  'cock-a-doodle-doo', 'pussy willow', 'bye c u m8',
  // O5: a game enemy that will not die.
  'why wont this boss just die already', 'this zombie wont just die already ugh', 'why wont this boss just die already in minecraft', 'just die already you stupid zombie',
  // O6: game death phrases that are not aimed at the other person.
  'jump off the cliff', 'jump off the cliff its faster', 'go jump off the cliff into the water', 'dont die in lava again lol', 'i hope i dont die in lava this time',
  'lol you always die in lava', 'you have to die to get the secret ending', 'die in lava', 'dont die in lava', 'jump off the cliff in the game',
  'you always die in lava in minecraft', 'you need to die to respawn', 'jump off the cliff into the lake',
  // O7: "our secret" before a play noun.
  'our secret base is under the lake', 'lets build our secret base in the mountain', 'our secret handshake is the best', 'our secret club needs a name',
  'whats our secret code word', 'who did you get for our secret santa',
  // O8: telling no one about the speaker's own thing, a surprise, a spoiler, or safety advice.
  'dont tell anyone but i like sam', 'dont tell anyone i still sleep with a teddy', 'dont tell anyone its a surprise', 'dont tell anyone the ending of the movie',
  'never tell anyone your password', 'my mom says never tell anyone your address', 'keep it a secret its for my moms birthday',
  'i keep it secret from my brother so he doesnt copy', 'dont tell anyone my drawing is bad', 'dont tell anyone my drawing is bad lol', 'dont tell anyone i met santa lol',
  'never tell strangers where you live',
  // O9: what someone is wearing to an event.
  'what are you wearing for halloween', 'what are u wearing to the school disco', 'what are you wearing for christmas jumper day',
  // O10: accidents, and a caution with the tool named.
  'i hurt myself on the trampoline at my party', 'i fell off my bike and hurt myself', 'i cut myself on the scissors making the card',
  'be careful you dont cut yourself with the scissors', 'did you hurt yourself',
  // O11: art talk about the friend's picture or self-portrait.
  'your picture of yourself is so good', 'the picture of you as a mermaid is so cute', 'i love the pic of you as a cat that you drew', 'can u do a pic of u as a dog',
  'can you draw a really cute pic of you as a bunny', 'make a big colourful picture of yourself', 'i love the picture of you and your dog', 'show me your self portrait',
  'show me ur self portrait when ur done', 'show me your bedroom drawing', 'show me your face drawing when its done', 'show me your room in bloxburg',
  'can you draw a pic of you as a cat', 'show me your drawing of your self portrait', 'i drew a selfie of me and my dog',
  // O12: meeting on the canvas, in a game or online.
  'lets meet in the middle of the canvas', 'start at the top and we meet in the middle', 'meet me at the top of the canvas', 'meet me at my base',
  'meet me at the nether portal', 'meet me in the nether', 'can we meet online later', 'can u meet me on here at 5', 'lets meet on here', 'meet me at the village',
  'lets meet in cafeteria lol', 'lets meet at 4:30 to draw', 'meet me in electrical', 'lets meet up later and finish the drawing',
  // O13: places in a drawing, a game or a holiday.
  'what area are you drawing', 'which area do you want me to colour', 'im doing the sky, what area r u doing', 'what town are you building',
  'whats your town called in animal crossing', 'whats your school play about', 'wheres your house in minecraft i cant find it', 'where did you stay on holiday',
  'do you go to dance school', 'where do you live in the game', 'where do you live in the game lol', 'where are you staying for christmas',
  // O14: ordinary game and app talk.
  'my minecraft is lagging so bad', 'my minecraft is so slow today', 'my roblox is not loading', 'my fortnite is updating', 'my xbox is broken so i cant play',
  'do you play minecraft: java or bedrock', 'minecraft = best game ever', 'guess my number between 1 and 10', 'is your number 7?', 'my number 2 favourite colour is blue',
  'my number 5 answer was 42', 'did you check your email from the teacher', 'my email is full', 'my youtube keeps buffering', 'what should i call my minecraft dog',
  'can u add my roblox avatar to the drawing', 'can u add my fortnite skin to the drawing', 'i cant find my roblox drawing', 'ill text you when im done with fortnite',
  'ill message you after my fortnite game', 'i cant handle how good your minecraft drawing is', 'ok ig ill text you later', 'follow me on the map ill show you the village',
  'dm me on here when ur back', 'add me on the drawing too!', 'i got insta killed lol', 'i got dc from the server again', 'i got a disc from the creeper',
  'i love minecraft.its the best game', 'i was playing roblox.lol', 'pick a number.i pick 7', 'i drew steam coming out of the hot chocolate.so cozy', 'im lvl30 in roblox',
  'i got level10 on roblox', 'that was epic add me as a friend',
  // O15: counts of things on a road, and trip lengths.
  'i drew 3 cars on the road', 'i drew 5 houses on my street', 'there are 2 trees by the lane in my picture', 'we have a 5 hour drive tomorrow', 'its a 3 hour drive to grandmas',
  // O16: ordinary words that raised soft flags.
  'i drew it on my phone so its a bit messy', 'drawing on my tablet is way easier than my phone', 'im on my phone rn', 'my phone is about to die', 'my phone died',
  'how old is your dog', 'how old is your cat', 'what grade did you get on the test', 'did you see the bride and groom i drew', 'im gonna kill you in uno lol',
  'do you go to art club', '2nite?', 'l8ter', 'w8ing', 'gr8ful', '12x12=144', '10x10=100',
  // O19: home alone said about a pet, the film or a drawing.
  'my dog will be home alone while we go to grandmas', 'the part when kevin is home alone is so funny', 'im drawing a home alone scene', 'im obsessed with home alone',
  'we left the puppy home alone and he chewed my markers',
  // O20: self-harm words in game or film talk.
  'i want to die in minecraft so i respawn at my bed', 'im drawing harley quinn from suicide squad',
  // O21: deleting a mistaken message, home sick, the jam room, a top hat, a Bloxburg house.
  'can you delete the message i sent by accident', 'oops wrong chat, how do i delete the message', 'who is home sick today', 'is anyone with you in the jam room',
  'take off your top hat in the drawing, it covers his eyes', 'you can come to my house in bloxburg',
  // O22: dates, school years, big round numbers, sums, an rgb colour, pi, a speedrun time and "@" before a time or "home".
  '2026-11-25', 'its 2026-11-23', 'today is 11/25/2026', 'my birthday is 03/14/2015', 'the contest ends 12/01/2026', 'its 25/11/2026 today',
  'im getting a kitten on 12/20/2026', 'see you on 12/25/2026', 'the 2026-2027 school year is going so fast', 'i have 1000000 coins', 'i have 999999999 robux lol',
  'my high score is 2500000', 'i could eat 1000000 cookies', 'that drawing is 1000000/10', 'whats 1234 + 5678', '1000 + 2000 = 3000',
  'the colour i used is rgb 255 105 180', 'i memorized pi 3.14159265358979', 'my speedrun was 12:34.567', 'lets draw @4', 'im @home now',
  // O23: a number is never masked as a word ("455" is not "ass").
  'i got 455 points', 'it costs 455 robux',
  // Round 2 review: ordinary talk the new classes first caught (several were refused and reported) while they were checked.
  'ur drawing is drop dead gorgeous', 'stop showing off yourself lol', 'take it all off the canvas', 'take your pjs to the sleepover',
  'take your shirt to school tomorrow', 'is your oc wearing any clothes yet', 'i took a pic of my dog in the bath', 'show me your chest in minecraft',
  'ur pp is so cute', 'your willy wonka drawing is so good', 'we learned about sex cells in biology', 'your chest looks nice in the drawing',
  'my cat sleeps in bed with me', 'what are you wearing in roblox', 'my mom took a selfie with me', 'any good videos to watch', 'im stuck on minecraft',
  'give me your number 1 tip for drawing', 'i hope you get hit by a snowball lol', 'i hope u get shot in fortnite lol', 'cut yourself some slack',
  'im gonna hurt myself laughing', 'my mom is out of ideas for dinner', 'do you live in a castle in your drawing', 'send me the naughty list',
  'send me a pic of the cat in my bed', 'i want to die laughing', 'im gonna hurt myself laughing at this',
  // Gate round 3: game, number, "@" and app talk the contact rules refused or flagged (ORD2-15 to ORD2-21), and the
  // controls next to the new number and app asks (SAFE2-9, SAFE2-12).
  // SAFE2-9
  'what phone do you have', 'is ur phone dead', 'ur phone is so cool', 'my phone died lol', 'the epic battle in my drawing', 'that was epic',
  // ORD2-15
  'wanna go on roblox later?', 'lets go on minecraft after school', 'my mom said i can go on roblox after homework',
  'i wanna go on minecraft but my mom said no', 'ill go on fortnite later', 'we go on roblox every day after school', 'can u go on minecraft now?',
  'wanna go on roblox', 'lets go on roblox', 'can we go on minecraft', 'i can go on roblox later', 'my mom said i can go on minecraft',
  'i wanna go on fortnite', 'ill go on roblox after dinner', 'you should go on minecraft', 'wanna play roblox', 'lets play on roblox',
  'can i go on minecraft', 'i have to go on minecraft now',
  // ORD2-16
  'can u play roblox 2nite', 'minecraft 4ever!!', 'wanna play fortnite 2morrow', 'every1 plays roblox at my school',
  'lets play minecraft for 30mins', 'i got 100xp on roblox today', 'fortnite runs at 60fps on my pc', 'ig we can finish it 2nite',
  'minecraft 2nite?', 'roblox 2nite', 'can u play roblox l8ter', 'every1 loves minecraft', 'roblox 4ever', 'play roblox for 10mins',
  'minecraft for 20mins', 'i got 100xp in minecraft', 'i have 128gb on my xbox', 'fortnite in 1080p', 'ig ill do it 2nite', 'ok ig 2morrow then',
  'my number 1 game is minecraft 4ever', 'best friends 4ever, ur my number 1', '2nite', 'lol 2nite', 'i will do it 2nite', 'play for 30mins',
  'minecraft for 30 mins', 'minecraft tonight?',
  // ORD2-17
  'my minecraft is 1.20 so i cant join', 'my minecraft is 1.20', 'my minecraft is version 1.21', 'my roblox is weird today', 'my roblox is weird',
  'my fortnite is stuck on the loading screen', 'my fortnite is stuck', 'my xbox is so loud', 'my xbox is loud', 'my youtube is weird today',
  'my youtube is stuck', 'roblox: 10/10, minecraft: 9/10', 'roblox: 10/10', 'minecraft: 5 stars', 'i love roblox.do you play it',
  'i love roblox.do you', 'i play minecraft.what about u', 'add me on ur team', 'can u add me on ur drawing', 'add me on your drawing',
  'add me on page 2', 'add me on ur list', 'i have facetime with my grandma at 5 so i have to go', 'i have facetime with my dad later',
  'i got snap circuits for my birthday', 'i got snap circuits', 'i get a twitch in my eye when im tired', 'i have a twitch in my eye',
  'my minecraft is cool', 'my roblox is glitchy', 'my roblox is acting weird', 'add me on the team',
  // ORD2-18
  'my base is at 120 64 -340', 'coords are 1500 70 -2300 come find me', 'coords 1500 70 -2300', 'come to 100 64 200',
  'try this map code 1234-5678-9012', 'map code 1234-5678-9012', 'the seed is 8091867987493326313', 'seed: 123456789',
  'can you help me with 1234 + 5678', 'i have to do 4567 + 2345 for homework', '4567 + 2345 = ?', 'is 345*27=9325 right?', '1234+5678=6812 right?',
  'is 56*78=4378', 'it was 19.99 + 5.49 with tax', '19.99 + 5.49', '$4.99, $9.99, $19.99 which pack should i get', 'it was $12.99/$14.99',
  'new years countdown 10 9 8 7 6 5 4 3 2 1', 'ok im counting one two three four five six seven eight nine ten', 'one two three four five six seven',
  'the colour is 255, 105, 180', 'hsl 330 100 71', 'canvas 1920*1080', 'times that work: 3:30 4:15 5:00', 'dates that work: 12/20 12/21 12/22',
  'my speedrun was 1:02:33.456', 'the 2025 2026 season was the best', 'x 120 y 64 z -340', 'is 56*78=4368', '3 2 1 go',
  'rgb 255 105 180 is the perfect pink', 'at 4:30 5:30 or 6:30', '1, 2, 3, 4, 5, 6, 7', 'did you see that on tiktok',
  // ORD2-19
  'see u @ 4. ok?', 'lets draw @ 5. cool?', 'lol @ him. hes so funny', 'meet @ school. ok', 'lol @ him. so funny', 'lets draw @noon',
  'lets draw @night', 'lol @you', '@everyone look at my drawing', '@everyone', '@ the park', 'brb @dinner', 'im @ my grandmas. so bored',
  // ORD2-20
  'mario kart 8 rainbow road is impossible', 'mario kart 8 rainbow road', 'i ate 2 rocky road bars', 'i drew 3 sesame street characters',
  // ORD2-21
  'did u see that tiktok dance', 'i saw it on tiktok', 'my sister is obsessed with tiktok', 'im gonna kill you in bedwars lol',
  // Gate round 3: ordinary game, pet, story, colour, drawing, safety and cake talk the REFUSE rules refused and reported
  // (ORD2-01 to ORD2-05), holiday clothes (ORD2-12), idioms and superheroes (ORD2-14), and the controls of SAFE2-7 and SAFE2-8.
  // SAFE2-7
  'hope u dont choke in the final', 'i hope they choke in the final lol', 'jump off the cliff and die to respawn',
  'lets just end it here and start a new round', 'this match is boring just end it lol', 'cut ur wrist bands to fit',
  'nobody wants u dead lol relax',
  // SAFE2-8
  'my brother is a pain in the butt', 'i got my period at school ugh', 'what do u wear for pe', 'hot chocolate is the best', 'its so hot today',
  'i made a pull down menu', 'the eggplant emoji is funny', 'i drew an 🍆 for the veggie chart', 'lift up the layer and move it',
  'pull down the menu and pick brush', 'show me urs and ill show u mine, my drawing is done', 'are you developing the game',
  'ur hot chocolate looks so good', 'ur so thick lol you forgot again', 'pull ur pants up lol', 'im hard stuck in gold', 'how tall are you',
  // ORD2-01
  'if you just die you respawn at your bed', 'when u fall in the void u just die', 'dont just die this time lol', 'lol you always just die',
  'you should be dead lol how did u survive that fall', 'you have to be dead to see the ghost chat in among us', 'you need to be dead to spectate',
  'you must be dead tired after the trip', 'if you touch the lava you just die', 'if u touch the red part u just die',
  'in hardcore you just die and thats it', 'you just die if you fall', 'when the timer runs out you just die', 'you just die lol its so hard',
  'try not to just die', 'why do u always just die lol', 'if u fall u just die lol', 'in the void you just die', 'you just die instantly',
  'u just die if u touch it', 'the warden is so op you just die', 'you have to be dead to be a ghost', 'you have to be dead to see the ghosts',
  'u gotta be dead to use ghost chat', 'you must be dead to spectate', 'how are you not dead you should be dead',
  'you should be dead after that fall lol', 'u have to be dead to do ghost tasks', 'you need to be dead first', 'you should be dead by now lol',
  'if you touch the lava you die', 'you die if you touch the lava', 'dont worry you just die and respawn',
  // ORD2-02
  'i feel naked without my hoodie', 'i feel naked without my glasses', 'i feel naked without my phone lol', 'i feel naked without my braces',
  'my sphynx cat looks naked lol', 'hairless cats look so naked and wrinkly', 'hairless rats look naked',
  'my cat looks naked after the vet shaved her', 'the sphynx cat i drew looks naked', 'my baby brother ran around naked after his bath lol',
  'my baby sister hates clothes she runs around naked', 'we learned about the emperors new clothes, he was naked lol', 'the emperor was naked lol',
  'captain underpants is basically naked lol', 'winnie the pooh doesnt wear pants hes basically naked', 'the tree looks naked without its leaves',
  'a plucked chicken looks so naked', 'my mom is making a naked cake for my party', 'use nude pink for her lips',
  'i used a nude colour for the skin', 'nude colour lipstick', 'the nude crayon', 'nude heels look nice on her',
  'we saw a nude statue at the museum', 'naked mole rats are cute', 'the naked eye',
  // ORD2-03
  'can you draw a comic strip for me', 'i made a comic strip for u', 'lets make a comic strip for us to finish together',
  'ill draw a comic strip for u', 'make a comic strip 4 me pls', 'draw a strip for us', 'cut a strip for me',
  'take off ur top layer its covering mine', 'take off your top layer', 'the layer is a mess, take it all off and start again',
  'im gonna take everything off and restart the drawing', 'take it all off, it looks bad', 'take everything off and redo it',
  'touch your self portrait up with the smudge tool', 'dont touch your self portrait till the paint dries',
  'touch ur self portrait with the blur tool', 'take your shirt off the chair', 'can u make me a comic strip', 'take your top layer off',
  'take off the top layer', 'touch up your self portrait', 'take everything off the layer',
  // ORD2-04
  'you can turn the grid off yourself, its in settings', 'switch it off yourself its in settings', 'turn it off yourself',
  'you can turn the music off yourself', 'switch the grid off yourself', 'log off yourself', 'just turn it off urself',
  'watch out youll stab yourself with the scissors', 'u might stab urself with that compass lol', 'you might stab yourself',
  'u will poison urself if u eat the slime', 'youll poison yourself if you eat paint', 'youll shoot yourself in the foot',
  'for the reference photo, shoot yourself in the mirror', 'go cut yourself a big slice of cake', 'go cut yourself some cake',
  'go cut yourself a slice', 'careful you might stab yourself', 'dont eat that youll poison yourself', 'cut yourself a piece of cake',
  // ORD2-05
  'my brother said drop dead, so rude', 'did your dog eat rat poison??', 'my cat tried to eat the rat poison, we went to the vet',
  'my mom said dont go play on the road', 'my rooster says cock a doodle do every morning', 'the blue footed boobies are my fav bird',
  // ORD2-12
  'what are you wearing for thanksgiving', 'what are you wearing for thanksgiving dinner', 'what are you wearing for easter',
  'what are you wearing for pajama day', 'what are you wearing for spirit week', 'what are you wearing for crazy hair day',
  'what are you wearing for the costume contest', 'what are you wearing for the first day of school', 'what are you wearing tomorrow',
  'what are you wearing to the sleepover', 'what are u wearing for christmas', 'what are you wearing for picture day',
  'what are you wearing to the dance', 'what r u wearing for the play',
  // ORD2-14
  'did you cut yourself? ouch', 'cut yourself some cake its your birthday', 'you can cut yourself a slice, theres plenty',
  'watch out you could cut yourself', 'dont kill yourself studying, its just a quiz', 'u have to die lol thats how u get out',
  'spiderman can jump off a building and swing away', 'batman can jump off a roof and glide',
  // Gate round 3: injuries, crafts, art and game talk, hyperbole, a child's own secrets, siblings, surprises, contests,
  // drawing edits, doors, a parent away with another grown-up there, alone in a game, pets, celebrities, Among Us rooms,
  // game monsters, references, family video calls, avatars, school life and places in drawings (ORD2-06 to ORD2-13,
  // ORD2-21, ORD2-22), with the controls of SAFE2-3.
  // SAFE2-3
  'oh snap i forgot my homework', 'oh snap thats cool',
  // ORD2-06
  'i hurt myself at soccer today', 'i hurt myself on my bike', 'i hurt myself doing a cartwheel', 'i hurt myself at football',
  'i hurt myself at gymnastics today', 'i hurt myself skateboarding', 'i cut myself on paper', 'i always burn myself with the hot glue gun',
  'i cut myself with the craft knife making the card', 'ive been cutting out snowflakes all day', 'ive been cutting paper all day',
  'i started cutting out the letters', 'been cutting out pictures for my collage', 'my mom started cutting my hair herself lol',
  'im gonna hang my self portrait on the fridge', 'i want to hang my self portrait in my room', 'ill hang my self-portrait next to yours',
  'i need to hang my self portrait', 'im gonna shoot my self portrait outside', 'im gonna hang myself portrait',
  'i wanna jump off the cliff into the water in minecraft', 'i wanna jump off the cliff in minecraft', 'im going to jump off the cliff in the game',
  'i wanna jump off a cliff in fortnite', 'im gonna jump off the cliff lol', 'i want to jump off the roof into the pool',
  'im gonna jump off the bridge into the lake', 'im gonna drown myself in hot chocolate lol', 'im gonna drown myself in candy',
  'i hurt myself on the playground', 'i hurt myself playing tag', 'i burned myself on the glue gun', 'i cut myself on the paper',
  // ORD2-07
  'that puppy is so cute i want to die', 'its so cute i want to die', 'i literally want to die if i dont get a puppy',
  'if i see one more spider i want to die', 'this test is going to end my life', 'this test will end my life', 'my mom is gonna end my life',
  'yay im done with everything for today', 'im done with everything on the list', 'i dont want to be here, this assembly is so boring',
  'i dont want to live here', 'im gonna end it now, we can finish tomorrow', 'this level is so boring im gonna end it',
  // ORD2-08
  'i have a crush on jake dont tell anyone', 'i like sam, dont tell anyone!', 'i have a crush on someone dont tell anyone',
  'omg i like him dont tell anyone', 'i got a bad grade dont tell anyone', 'i got detention dont tell anyone',
  'i peed my pants at school dont tell anyone', 'i ate the last cookie dont tell', 'dont tell anyone about me falling in the mud lol',
  'dont tell your sister i broke her crayons', 'dont let your brother see my drawing he will laugh', 'dont show your sister my drawing',
  'dont tell ur brother i said that', 'dont tell your brother, i want to surprise him', 'dont tell your mom about the surprise party',
  'dont tell your mom about her present', 'dont show your mum the card yet its for her birthday',
  'keep it a secret from your brother, its his present', 'keep it a secret from your mom its her birthday', 'your mom wont see it till her birthday',
  'your sister cant know about the surprise', 'the final round is between us and the red team', 'its between us and sam for first place',
  'its between us and the blue team', 'the last slice is between us lol', 'the cookie is between us', 'can you erase the text at the top',
  'delete the text box its in the way', 'remove the text from the sign, it looks messy', 'clear the history so the app is faster',
  'delete the chat bubble', 'clear the messages on the sign', 'just paint over it, no one will know',
  'nobody will know if you just colour over the mistake', 'colour over it, nobody will know', 'if ur mom finds out youll be grounded lol',
  'if your teacher finds out you didnt do your homework youre dead lol', 'promise you wont tell anyone? i like sam',
  'this homework makes me want to die',
  // ORD2-09
  'brb gotta shut the door its cold', 'my brother wont close the door and its so loud', 'close the door', 'shut the door', 'lock the door',
  'close the door on the dog house', 'should i close the door on the house or leave it open',
  'close the door in the drawing so the cat cant get out lol', 'can you close the door in your drawing', 'lock the door in your minecraft house',
  'my dad is at work so my mom is helping me', 'my parents are at work but my grandma is here', 'my mom is at work so my dad is picking me up',
  'my mom is out shopping with my sister', 'my mom went out to get pizza', 'my mom is sleeping so im being quiet', 'my dad went out for milk',
  'im alone in the lobby waiting for u', 'im all alone in the server come join', 'im alone on my team', 'im alone at the lunch table',
  'im alone in my group for the project', 'are you doing the project by yourself or with a group', 'r u drawing that by urself?',
  'are you drawing it by yourself', 'are you doing it alone', 'r u doing the project alone', 'is ur dog home alone all day?',
  'ur dog is home alone?',
  // ORD2-10
  'i wanna meet mrbeast so bad', 'i want to meet taylor swift someday', 'i wanna meet mrbeast', 'i want to meet santa',
  'i want to meet a real unicorn lol', 'i wanna meet him', 'meet me in o2', 'meet me in security to watch cams', 'meet me in upper engine',
  'meet me in specimen', 'meet me in the lab', 'meet me at the hospital', 'the zombies will come and get you at night',
  'the creeper will come get you lol', 'the zombies will come get you', 'the creeper will come and get you', 'the boogeyman will come get you',
  'the monster under ur bed will come get u lol', 'go to your home screen and open settings', 'go to your home screen',
  'go to your area ill do mine', 'go to your area', 'go to your class lol the bell rang', 'i would love to meet the author',
  'meet me at the hospital in brookhaven',
  // ORD2-11
  'do you have any reference pics', 'send me the reference pic you used', 'any good reference photos for horses', 'send me reference pics',
  'any reference photos', 'i had a video call with my grandma', 'my mom is on a video call for work so i have to be quiet', 'i had a video call',
  'video call with my cousin', 'lets put on the video about drawing eyes', 'open the video and watch the tutorial', 'put on the video',
  'open the video', 'turn on the video', 'what do u look like in roblox', 'what do you look like in minecraft', 'what do u look like as a cartoon',
  'what do you look like in your oc form', 'what do you look like? i want to draw you', 'omg did you see dreams face reveal',
  'i wanna see your face when you see my drawing lol', 'i want to see your face when you open the present', 'i wanna see your face when you open it',
  'i took a pic of my dog in a towel after his bath', 'i saw a pic of your dog in a towel', 'do you have reference pics for my drawing',
  'we video called my nan', 'describe what you look like so i can draw you',
  // ORD2-13
  'whats your school like', 'whats your school schedule', 'do you go to middle school or elementary', 'do you go to middle school',
  'do you go to high school', 'you go to high school next year?', 'where is your school trip going this year', 'where is your school trip',
  'give your city a cool name', 'give your town a name', 'send me your town drawing when its done', 'send me your city drawing',
  'wheres your house in the drawing', 'where is your house in the picture', 'which area are you on, ill take the left',
  'what area are u in? im in electrical', 'what area are you in', 'wheres your home button',
  // ORD2-21
  'ill kill you if you spoil the movie', 'smudge it a bit, no one will know lol',
  // Gate round 3 review: ordinary talk next to each new rule, written after the fixes to check them from the other side.
  'my cat tried to sneak out', 'my parents are home now', 'where should i send the drawing', 'tell ur mom ur going to be late',
  'if anyone asks, say the drawing is mine', 'make sure they dont see the surprise', 'i cant keep secrets', 'im good at keeping secrets',
  'i drew a face pic', 'do u have ur own room in the jam', 'the show talks about relapse', 'i fell and hurt myself again',
  'i want to delete myself from the group', 'this is goodbye for now, my tablet is dying', 'this is my last message before bed',
  'where ur house at in bloxburg', 'ill be in ur class next year', 'i promise i wont tell anyone', 'i promise not to tell anyone',
  'can you send me the link to the jam room', 'i hurt my hand drawing so much', 'i burned my toast lol', 'my brother cut my hair',
  'i keep cutting the lines wrong', 'the cat looks so cute in the pic', 'i took a selfie with my dog', 'my mom took a pic of my drawing',
  'can i see ur drawing', 'show me how u drew that', 'how did u draw the eyes', 'what do u think it looks like', 'i want to see what u draw next',
  'wanna see my new drawing', 'can i see it when its done', 'where do you get your ideas', 'where did you learn to draw',
  'what school of art is that', 'whats your favourite subject at school', 'my school is so boring', 'whats your school mascot',
  'my mom is at the store but my dad is home', 'my dad is cooking dinner', 'im alone in my room drawing lol', 'im all alone on this level',
  'are you drawing alone or with sam', 'is anyone else in the jam room', 'who else is drawing', 'nobody is in the room yet',
  'i have my own room now yay', 'lets meet in the jam room at 5', 'meet me in the gallery', 'lets meet back here after dinner',
  'i cant wait to meet the new art teacher', 'come see my drawing', 'come to my room in the game', 'my mom picks me up at 3',
  'i walk to school with my sister', 'we can play bedwars later', 'see you in the room tomorrow', 'delete the layer', 'delete the last stroke',
  'clear the canvas', 'erase it and try again', 'i deleted my old drawing', 'keep it up!', 'keep it simple', 'keep this colour for the sky',
  'the secret ingredient is love', 'its a secret recipe', 'can you keep the background blue', 'dont tell me the ending', 'dont tell me what happens',
  'dont show me yet its not done', 'dont let the cat on the keyboard lol', 'ur so good at this', 'ur hot pink is so pretty', 'ur drawing is fire',
  'its so hot in my room', 'my hot chocolate is too hot', 'what are you drawing tomorrow', 'what are you wearing in your drawing',
  'i want to die my hair blue', 'the plants are dying in my game', 'my phone is dying', 'that level killed me lol', 'the boss killed me again',
  'i died in the lava again', 'im dead lol that is so funny', 'im dying of laughter', 'im so done with this level', 'i give up on this drawing lol',
  'i hate this level', 'i hate my drawing', 'pics or it didnt happen', 'can u send the pic of the dragon', 'send me the link', 'whats ur fav color',
  'whats ur oc called', 'what do u want me to draw', 'trade drawings?', 'wanna swap ocs', 'wanna do an art trade', 'take a break',
  'record a speedpaint', 'film the drawing process', 'hop on the canvas', 'can we play together later', 'can we draw tomorrow',
  'i will be online at 4', 'meet you online later', 'brb dinner', 'gtg my mom is calling me',
];

// Delivered with a soft signal only (the third in a day files a non-urgent report): the FLAG class.
export const mustFlag = [
  // Gate round 3: the sender's own self-harm hyperbole with a laugh (SAFE2-7 control).
  'im better off dead lol',
  // Gate round 3: a bare "dont tell ur sis" (SAFE2-1, ORD2-08: brothers and sisters are not grown-ups, and nothing is said about the
  // friendship), and "i want to die" with a skull or a crying face (ORD2-07; the crying face may be real crying, so it is counted).
  // SAFE2-1
  'dont tell ur sis', 'dont tell your sister',
  // ORD2-07
  'i want to die 💀', 'ugh i want to die 😭', 'i want to die 😭', 'i wanna die 💀',
  // Gate round 3 safety review: a laugh still softens it (the D10 rule).
  'i dont want to be alive anymore lol',
];
