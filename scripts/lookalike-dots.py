# The full-stop look-alikes for server/lookalikes.js (DOT_CLASS; chat focus round 5, FV4-1), from the Unicode 15.0
# character names of Python 3.12's unicodedata. No network. Prints the count and the character class:
#   python3.12 scripts/lookalike-dots.py          (the class)
#   python3.12 scripts/lookalike-dots.py names    (one character a line, with its name)
# server/lookalikes.js keeps the spacing marks (U+302E, U+302F, U+1D16D) out of the class, as alternatives of their own.
# Rule: a character whose name has FULL STOP, DOT, POINT, PERIOD or MIDDLE as a word, or names a single dot ("BRAILLE
# PATTERN DOTS-7": the eight single-dot braille cells; chat focus round 6, FV5-3), plus the tester's list.
# Kept: punctuation, symbols and spacing marks (Mc) - each prints as a mark of its own.
# Left out, with the reason:
#   - letters, digits and modifier letters (alphabets and syllables named DOT: HANGUL SYLLABLE DOT, YI SYLLABLE
#     DOT, MIDDLE-WELSH LL, MALAYALAM LETTER DOT REPH...), except the few that are only a dot (LETTERS below);
#   - nonspacing marks (Mn): a dot on the letter before it, dropped with the other marks (a mark after a space is
#     handled in code);
#   - format characters (Cf): cleanMessage removes them;
#   - characters NFKC already turns into something else (ONE DOT LEADER is '.', DIGIT ONE FULL STOP is '1.');
#   - accents named MIDDLE (MODIFIER LETTER MIDDLE GRAVE ACCENT): an accent, not a dot.
import unicodedata as u, re, sys
WORD = re.compile(r'\b(FULL STOP|DOT|POINT|PERIOD|MIDDLE)\b|\bDOTS-\d\b')
TESTER = [0x660, 0x6f0, 0xa4f8, 0x10a50, 0xa60e, 0x16eb, 0x2e30, 0x970, 0x6d4, 0x589, 0xf0b, 0x1427, 0x2981, 0x25cf,
          0x2218, 0x25e6, 0x10101, 0x1f784, 0x2d9, 0x1d16d,
          0x2801, 0x2802, 0x2804, 0x2808, 0x2810, 0x2820, 0x2840, 0x2880]
# Letters that are only a dot.
LETTERS = [0x0887, 0x1427, 0x18df, 0xa78f, 0x1bc84, 0x1bc94, 0x0971, 0xa4f8]
# Round bullets and small circles a reader takes for a full stop (names without the words above), and the heavy circles
# (HEAVY LARGE CIRCLE, the red ring emoji, HEAVY CIRCLE WITH CIRCLE INSIDE, HEAVY CIRCLE: chat focus round 12, FV11V-2).
EXTRA = [0x2022, 0x2219, 0x25cf, 0x25e6, 0x2218, 0x26ac, 0x2981, 0x16eb, 0x0f0b, 0x0f0c, 0x0970, 0x2e30, 0x1f784,
         0x1f785, 0x1f786, 0x1f787, 0x1f788, 0x2b24, 0x26ab, 0x26aa, 0x25cb, 0x25e6, 0x2e33, 0x2b55, 0x2b57, 0x2b58]
out = set(LETTERS) | set(EXTRA)
for cp in range(0x110000):
    ch = chr(cp)
    name = u.name(ch, '')
    if not name or not WORD.search(name):
        continue
    cat = u.category(ch)
    if cat[0] in 'LN' or cat in ('Mn', 'Me', 'Cf', 'Cc'):
        continue
    if 'ACCENT' in name:
        continue
    if u.normalize('NFKC', ch) != ch:
        continue
    out.add(cp)
# U+0660 and U+06F0 (Arabic-Indic zeros) are handled in code: a dot only when no other Arabic-Indic digit is next to it.
out.discard(0x660); out.discard(0x6f0)
missing = [hex(c) for c in TESTER if c not in out and c not in (0x660, 0x6f0, 0x2d9)]
if missing: sys.exit('missing ' + ' '.join(missing))
cps = sorted(out)
if sys.argv[1:] == ['names']:
    for c in cps: print(f'U+{c:04X} {u.category(chr(c))} {u.name(chr(c), "?")}')
    sys.exit()
# Ranges for a compact character class.
ranges = []
for c in cps:
    if ranges and c == ranges[-1][1] + 1: ranges[-1][1] = c
    else: ranges.append([c, c])
def esc(c): return f'\\u{{{c:X}}}' if c > 0xFFFF else f'\\u{c:04X}'
cls = ''.join(esc(a) if a == b else f'{esc(a)}-{esc(b)}' for a, b in ranges)
print(len(cps)); print(cls)
