# Decklist text formats players paste: research for issue #207

Checked on 2026-11-05. Moxfield's exports read on 2026-11-24. Nothing here is a decision. Map: #205.

## Summary for Ronny

Players paste decklists from six places (Moxfield, Archidekt, MTGGoldfish, TappedOut, MTG Arena, Magic Online). There is no single standard, but the lines look alike. The common core is `quantity, card name, optional "(SET) number"`, with section names on their own line.

1. **The official sources are thin.** Moxfield's and Archidekt's help pages do not describe their text format in writing (Moxfield's help is a JavaScript app that cannot be read as a page, and Archidekt shows its examples inside the import dialog). MTGGoldfish, TappedOut's paste page and Wizards' Arena help refused our automated requests (403, a Cloudflare check). We did not work around that. Section 2 says which facts have a primary source and which do not.
2. **Quantity** comes as `1` or `1x` (Archidekt and TappedOut write `1x`). Cockatrice's docs, a first-party importer, accept `2`, `2x` and `2X`, and a missing quantity means one copy.
3. **Printing hint** `(SET) 123` is Arena's own form and is common elsewhere. Archidekt staff say its text import "doesn't recognize collector numbers" (for the collection importer), so set and number cannot be trusted as present or exact.
4. **Foil marker** `*F*` appears in a pasted Archidekt line (`1x Card Name (code) *F* [Category] ^Label,#000000^`). `*E*` for etched is used by third-party importers; no primary source confirmed it.
5. **Sections** are written two ways: a header word on its own line (Arena: `Commander`, `Companion`, `Deck`, `Sideboard`), or only a blank line before the sideboard (Magic Online, Cockatrice). Some sources write nothing and the site must guess.
6. **Double-faced and split cards** are `Front // Back` in Scryfall, but many exports give only the front face, and Magic Online has used `Life/Death` for split cards.
7. **Set codes differ**: Scryfall records separate Arena and Magic Online codes for sets, "which may differ from the regular code".

## 1. Scryfall's own rules (checked through Context7, library `/websites/scryfall_api`)

- Set object: "`mtgo_code`: The unique code for this set on MTGO, which may differ from the regular code. `arena_code`: The unique code for this set on Arena, which may differ from the regular code." Example in the docs: Mercadian Masques is `mmq` on Scryfall and `mm` for both Arena and MTGO. Source: https://scryfall.com/docs/api/sets (read via Context7, 2026-11-05).
- `GET /sets/:code`: "The code can be either the `code` or the `mtgo_code` for the set." The `arena_code` is not accepted there. Source: https://scryfall.com/docs/api/sets/code.
- Multi-face cards: the card's `name` joins the faces with ` // `, e.g. `Wear // Tear` (split), `Extus, Oriq Overlord // Awaken the Blood Avatar` (modal_dfc), `Arlinn Kord // Arlinn, Embraced by the Moon` (transform), `Erayo, Soratami Ascendant // Erayo's Essence` (flip). Each face also has its own name in `card_faces`. Source: https://scryfall.com/docs/api/layouts.
- Collector numbers are strings in Scryfall (the layouts page shows `"collector_number": "456"`); a paste parser must read `(SET) 123` as text, not a number.
- The local Default Cards file holds set code and collector number per printing, so `(SET) 123` can match exactly when the pasted code is Scryfall's, or an `arena_code` or `mtgo_code` mapped to it.

## 2. Format by source

"Primary" means the source's own documentation, forum staff reply or official sample. "Third party" means another site's description of that source; treat it as unconfirmed.

### MTG Arena

- Primary (Wizards): Arena's help says copy the decklist to the clipboard, open the Decks tab, press Import (https://mtgarena-support.wizards.com/hc/en-us/articles/360049857771-Importing-a-Deck, from a search snippet; the page itself returned 403 to us). It gives no line grammar.
- Primary (Wizards): rebalanced Alchemy cards: "In exported decklists, these cards will appear with "A-" at the beginning of the card name." "If you want to import a deck that uses these rebalanced cards, be sure to include the "A-" before the card name as well." https://magic.wizards.com/en/news/mtg-arena/mtg-arena-announcements-june-30-2021 (fetched 2026-11-05).
- Format description (a community gist by George Stephanis with sample `.arena.txt` exports; not Wizards): "There are four possible sections, that appear in the following sequence: Commander, Companion, Deck, Sideboard." "The section title is the first line of each section." "Blank lines are inserted after each section." "If a line begins with an integer, it's a card. If it begins with anything else, it's a Section title." "The Companion section ... is DUPLICATED and also is included in the Sideboard section." "Card lines are formatted as follows: `[qty] [name] ([set]) [collectors number]`". https://gist.github.com/georgestephanis/f09859213064246ee3fc647fa0238876 (fetched 2026-11-05).
- Sample lines from that gist: `1 Daxos, Blessed by the Sun (THB) 9` (Commander), `1 Lurrus of the Dream Den (IKO) 226` (in both Companion and Sideboard), `1 Stonecoil Serpent (ELD) 235` (Deck).
- A MTGAZone article shows the same shape: `Companion` / `1 Zirda, the Dawnwaker (IKO) 233`, repeated under `Sideboard`; it says the companion must be set from the sideboard by hand after import. https://mtgazone.com/importing-decklists-with-companions-and-lurrus-of-the-dream-den/ (third party, fetched 2026-11-05).
- No foil marker was seen in any Arena sample. A Moxfield feedback thread mentions `About` / `Name` lines before `Deck` in Arena-style files (search snippet only; page returned 403).

### Magic Online (MTGO)

- Primary (DBG): "Import a downloaded decklist (as a text file or in our game-specific .dek file format) or even a list copied from your clipboard", and "Export a deck to your local drive in either text format or Magic Online's unique .DEK file format." https://www.mtgo.com/getting-started/getting-started-deckbuilding (fetched 2026-11-05, paraphrased by the fetch tool). No line grammar is given.
- Primary (MTGO forum, user report in a thread staff marked "Implemented"): the importer needs an empty line before the word `Sideboard`; without it, MTGO imports every card into the main deck and none into the sideboard. https://forums.mtgo.com/index.php?threads/quick-win-fix-the-import-deck-feature.721/ (fetched 2026-11-05). So an MTGO text file is `1 Name` lines, a blank line, then an optional `Sideboard` heading and the sideboard lines.
- Primary (MTGO forum): Magic Online exports split cards as `Life/Death` while other sites write `Life // Death`; importing both-face names for double-faced cards "can fail"; a developer noted that most downloadable files now list only the front face. https://forums.mtgo.com/index.php?threads/txt-file-import-improvements.1315/ (fetched 2026-11-05, summarised by the fetch tool).
- The `.dek` file is XML, not text, so out of scope for a paste box.

### Archidekt

- Primary (Archidekt FAQ): "Paste any list of cards into the text area ... The currently accepted formats are listed at the top under 'Formatting Examples'." That examples panel is inside the app, so we could not read it. https://archidekt.com/faq (fetched 2026-11-05).
- Primary (Archidekt forum thread by staff): the Import menu text box shows the "full Archidekt syntax", and Ctrl+Shift+C copies it. https://archidekt.com/forum/thread/3223199.
- Primary (Archidekt forum, a user showing the export-format field): `1x Card Name (code) *F* [Category] ^Label,#000000^`. So: `1x` quantity, set code in parentheses, `*F*` foil, `[Category]` in square brackets, `^Label,#colour^` for a label. https://archidekt.com/forum/thread/6024990/1 (fetched 2026-11-05). A report of a deck tagged `[Commander{top}]` appeared in search snippets (https://archidekt.com/forum/thread/865742/1; not fetched).
- Primary (Archidekt forum, staff): "The text import is a little more limited than file upload in that it doesn't recognize collector numbers." That thread is about the collection importer, so it may not apply to deck paste. https://archidekt.com/forum/thread/2946960.

### Moxfield

- Moxfield's help pages are a JavaScript app (the server returns "In order to use it, you need to have JavaScript enabled") and its feedback board returned 403. No primary description of the text format could be read.
- Primary (two real exports, 2026-11-24): an unlisted test deck on Ronny's Moxfield account (described in [`moxfield-api.md`](moxfield-api.md#the-unlisted-test-deck)) was exported with Copy Plain Text, Copy for MTGO and the MTG Arena export, and the text was pasted to us. Plain Text and MTGO gave the same text. The deck holds a commander, a companion, a maybeboard card, an attraction, a sticker sheet, three printings of Plains (one foil), an etched card, a Japanese card, and split, adventure, flip and meld cards.
- **Plain Text and MTGO export:**
  - The main deck comes first, with no header, its lines in A to Z order.
  - Every line is `qty Name`, with no `(SET) 123`, no `*F*` and no `*E*`, the foil Plains and the etched Path to Exile included.
  - Each printing of one card is a line of its own: `2 Plains`, `1 Plains`, `1 Plains`. A reader adds them up.
  - A split card has one slash and no spaces: `1 Revival/Revenge`. An adventure card and a flip card give the front face only: `1 Order of Midnight`, `1 Nezumi Graverobber`. The meld card is `1 Graf Rats`.
  - The other boards follow, each after a blank line under a header in capitals with a colon: `SIDEBOARD:`, `ATTRACTIONS:`, `STICKERS:`. The companion is under `SIDEBOARD:` (`1 Lurrus of the Dream-Den`) and nowhere else.
  - The commander comes last, after a blank line, with no header: `1 Ayli, Eternal Pilgrim`.
  - The maybeboard card is left out.
- **MTG Arena export:**
  - It opens with `About` and `Name <deck name>`, then a blank line.
  - Then come `Companion`, `Commander`, `Deck` and `Sideboard`, in that order, each a header line and its cards, with a blank line between them. The companion is not repeated under `Sideboard`, unlike the gist's Arena files above.
  - Every line is `qty Name`, with no set or number. The split card is `1 Revival // Revenge`, and the adventure card `1 Order of Midnight`.
  - The flip card, the attraction, the sticker sheet and the maybeboard card are left out.
- Third party (TableCommander): export via More, Export, Plain Text; the export "includes sideboard and commander sections" (from search snippets), and its importer "recognises Moxfield, Archidekt, MTGO and TappedOut exports as well as plain text". https://tablecommander.com/docs/decks/importing (fetched 2026-11-05).
- Third party (MythicHub, snippet only): `qty Card Name (SET) NUMBER` with optional `*F*` or `*E*`, and a `SIDEBOARD:` line starting the sideboard. The exports above write no set, number or finish. Whether another Moxfield export option does was not checked.

### MTGGoldfish

- `https://www.mtggoldfish.com` returned 403 for every page we tried, including `https://www.mtggoldfish.com/deck/arena_download/166314`. No primary text was read.
- Third party (search results): MTGGoldfish has an "Export to Magic Arena" option that yields the Arena layout above. Other importers accept `Sideboard`, `Sideboard:`, `Side Board`, `SB` and `SB:` headings (Decklist.gg, https://decklist.gg/docs/deck-import, snippet only).

### TappedOut

- TappedOut's paste page returned 403. Its help desk (https://tappedout.net/help-desk/deck/, fetched 2026-11-05) says the deck form has separate fields: "Mainboard & Sideboard: List the cards in your deck and sideboard here", "Maybeboard", "Acquireboard". It gives no line grammar.
- Primary (TappedOut forum, a user answering): "Numberx cardname." Example `1x black lotus`, "No brackets." Not all printings are supported because the database lacks images. https://tappedout.net/mtg-forum/tappedout/deck-list-formatting/ (fetched 2026-11-05; old thread, possibly stale).
- The asterisk on TappedOut deck pages means the deck "isn't legal" or "is prototype"; it is not a foil marker (help desk page above).
- Third party (forum snippet): people hand-edit TappedOut text into Cockatrice by removing the `x` and adding `SB:` before sideboard cards.

### Cockatrice (not on the ticket's list; a first-party importer with written rules, useful as a model of a tolerant parser)

"quantity is the number of copies and can be written as 2, 2x or 2X. If omitted, a single copy is imported." Set: `Card Name (SET) 123` or `Card Name (SET) 123-1`; a bracketed set prefix is also accepted. "The first empty line between two blocks of cards will be considered as the divider between mainboard and sideboard." Lines can carry an `SB:` prefix. https://cockatrice.github.io/docs/db/d91/importing_decks.html (fetched 2026-11-05, paraphrased by the fetch tool).

## 3. Which source writes what

"P" = primary source; "3" = third party only; "?" = not found. MTGGoldfish and TappedOut cells are mostly unconfirmed. The Moxfield column is its Plain Text and MTGO export (P, 2026-11-24); its Arena export is in §2.

| Form | Arena | MTGO | Archidekt | Moxfield | MTGGoldfish | TappedOut |
|---|---|---|---|---|---|---|
| `4 Name` | P (gist) | P (forum) | ? | P | 3 | ? |
| `4x Name` | no | ? | P | no | ? | P (forum) |
| `Name (SET) 123` | P (gist) | ? | `(code)` P; number unclear | no (P); 3 says yes | 3 (Arena style) | ? |
| Foil `*F*` | none seen | none seen | P | no (P); 3 says yes | ? | ? |
| Etched `*E*` | none seen | none seen | ? | no (P); 3 says yes | ? | ? |
| Header lines | `Commander`, `Companion`, `Deck`, `Sideboard` (P, gist) | optional `Sideboard` after a blank line (P, forum) | `[Category]` per line (P) | none for the main deck; `SIDEBOARD:`, `ATTRACTIONS:`, `STICKERS:`; commander last with no header (P) | 3 | ? |
| Blank line between sections | yes, after each (gist) | required before sideboard (P, forum) | ? | yes (P) | ? | ? |
| Comments or tags | ? | ? | `^Label,#hex^` (P) | none (P) | ? | ? |
| Double-faced / split name | `A-` prefix for rebalanced (P); face naming ? | front only mostly; `Life/Death` for split (P, forum) | ? | `Revival/Revenge` for split; front face for adventure and flip (P) | ? | ? |

## 4. Example lines by form

```
4 Lightning Bolt                                   plain quantity (Arena, MTGO, Cockatrice)
4x Lightning Bolt                                  "x" form (Archidekt, TappedOut)
1 Lurrus of the Dream Den (IKO) 226                Arena: set code and collector number
1x Card Name (code) *F* [Category] ^Label,#000000^ Archidekt: foil, category, label
Companion                                          Arena header on its own line
Sideboard                                          header (Arena, MTGO)
(blank line)                                       MTGO and Cockatrice: starts the sideboard
SB: 2 Negate                                       Cockatrice prefix
A-Some Rebalanced Card                             Arena: rebalanced cards keep the "A-" prefix
Life/Death   versus   Life // Death                split card, MTGO versus Scryfall style
Growing Rites of Itlimoc                           front face only (most downloadable MTGO files)
```

## 5. What this suggests for a tolerant parser (input for the build ticket; not a decision)

- Accept `N`, `Nx`, `NX`, and a missing quantity as 1; sum duplicate lines.
- Treat `(SET) 123` as a hint: match the pasted code against Scryfall `code`, then `arena_code`, then `mtgo_code`; fall back to name-only when set or number does not match.
- Read trailing `*F*` and `*E*` as finish hints; strip `[Category]` and `^Label^` suffixes; keep the category text as a possible section.
- Treat a line with no leading number as a header when it matches a known word (`Deck`, `Mainboard`, `Sideboard`, `Maybeboard`, `Commander`, `Companion`, optional colon, any case, optional count in parentheses); treat a blank line after the main block as the sideboard divider; handle `SB:` prefixes.
- Read Moxfield's Plain Text export as it is written (§2): `ATTRACTIONS:` and `STICKERS:` are sections, and a last block with no header, after headed boards, is the commander. Skip Arena's `About` and `Name <deck name>` lines.
- Match names by the whole name, `Front // Back`, the front face alone, and `Front/Back`; allow an `A-` prefix on Arena lines.
- Everything else goes to the flagged-lines list.

## Uncertain

- Moxfield's export text was read from one deck's exports on 2026-11-24 (§2), not from a page that describes it. Whether its other export options write set codes, collector numbers or finishes was not checked, and nor was a deck without a commander.
- MTGGoldfish's and TappedOut's own text and import rules were not readable (403). Table cells for them come from third-party snippets or are blank.
- Arena's grammar comes from a community gist, not Wizards' help (Wizards' page returned 403). Whether the `A-` prefix and `About`/`Name` lines still appear in 2026 is unconfirmed.
- Whether any of the six sources writes `*E*` for etched is unconfirmed. Moxfield's Plain Text, MTGO and Arena exports don't.
- Archidekt's "Formatting Examples" list, whether deck paste reads collector numbers, and how a commander is marked in plain exports (`[Commander{top}]` is only in a user report) are unconfirmed.
- MTGO's current text export (heading word, blank lines, set codes) rests on 2023 forum posts and the fetch tool's summaries.
- How each source writes adventure, meld, reversible and other multi-face names was not checked, apart from Moxfield's split, adventure, flip and meld cards (§2).
- Custom section names beyond Archidekt's `[Category]` were not seen in any primary source.
