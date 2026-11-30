# Deck check

`npm run deck` reads a saved Moxfield deck or a pasted deck list, says how each counted entry's card was found, and lists the counted shops by how many of the deck's copies each covers, with what the priced copies cost. It never asks Moxfield: the input is a file holding the JSON body of Moxfield's deck call (`--saved`), or a deck list as text (`--paste`, read by `readPastedDeck` in `src/lib/deck/read-paste.ts`).

## Sub-features

- `deck-parse` prints the deck list by board without the database (`--parse-only`).
- `deck-found` finds each counted entry by ID, by a digital-only printing's ID, by set and number, by name, by flavour name, or by the paper card's name for an Arena `A-` name, and says which on the entry's line.
- `deck-paste` reads a pasted deck list: Moxfield's Plain Text and MTGO export, MTG Arena's, Archidekt's, Magic Online's and Cockatrice's. A line it can't read is printed as `Left out: line N, <the line>`.
- `deck-any` counts any printing, cheapest copies first: each shop line gives copies covered, the priced copies' cost, copies with no shop price, and what is short.
- `deck-exact` counts only the printing an entry names (`--mode exact`), and says how many copies name no printing we hold.
- `deck-include` counts the optional boards `--include` names: maybe, tokens, planes, schemes.
- `deck-area` keeps the shops inside a search area (`--place`, `--miles`), most copies covered first, then nearest.

## How to get to it (user POV)

- Run `npm run deck -- --saved <file>` on a saved Moxfield deck.
- Add `--mode exact`, `--include <boards>`, or `--place <latitude>,<longitude> --miles <n>`.
- Run `npm run deck -- --saved <file> --parse-only` to read the deck list alone.
- Run `npm run deck -- --paste <file>` on a deck list saved as text, or `--paste -` to read it from standard input. The other flags work as with `--saved`.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0 with printings, shops and stock lines above 0.
- A saved deck file. `test/fixtures/moxfield-deck.json` is a scrubbed one whose cards are real printings; a player's own saved deck stays outside the repository.

- **Check a deck.** Run `$V run deck-any -- npm run -s deck -- --saved test/fixtures/moxfield-deck.json`. Expect `Found: N of N copies` with N the `Counted:` line's copies, each entry line ending with how it was found, `Any printing counts, cheapest copies first.`, and shop lines whose covered counts never rise down the list.
- **Set and number.** In the same output, the Japanese `sta 10` Swords to Plowshares ends `by set and number, as sta 10 <id>`. Run `$V sql sta-10 "SELECT scryfall_id, lang FROM card_printing WHERE set_code = 'sta' AND collector_number = '10'"`: the ID is the one printed, in English.
- **Top shop agrees with stored stock.** For a card the top shop is not short of, run `$V sql top-shop "SELECT sum(coalesce(l.quantity, 1)) FROM stock_line l JOIN shop s ON s.id = l.shop_id JOIN card_printing p ON p.scryfall_id = l.scryfall_id WHERE s.slug = '<slug>' AND p.oracle_id = '<oracle id>' AND l.in_stock AND s.listed AND NOT p.content_warning AND p.missing_since IS NULL"`. It is at least the entry's quantity. For a card on its `short:` line, it is the covered part, or a null sum (one empty row) when the shop has none.
- **Exact printings.** Run `$V run deck-exact -- npm run -s deck -- --saved test/fixtures/moxfield-deck.json --mode exact --include maybe`. Expect `Vindicate` in a `maybe:` section, `Exact printings only: M copies name no printing we hold.`, and each shop's covered count no higher than in the first run with `--include maybe`.
- **Search area.** Add `--place 36.154,-95.9928 --miles 15`. Every shop line ends `<n.n> mi` at most 15.0, and shops with the same covered count come nearest first.
- **Parse only.** Run `$V run deck-parse -- npm run -s deck -- --saved test/fixtures/moxfield-deck.json --parse-only`. The deck list by board, with no `Found:` line.
- **Refusals.** `--mode both`, `--place 36.154,-95.9928` without `--miles`, and `--saved` with `--paste` each exit 1 with a `deck:` message and no shop lines. With a valid saved deck, `--place 36.154,-95.9928 --miles 0` exits 1 with `deck: --miles takes a distance above 0, not 0`. With no deck argument, `$V run deck-no-input -- npm run -s deck` exits 1 with `deck: --saved or --paste names the deck to read`.

Pasted deck lists. Write each to a file outside the repository, such as `/tmp/pr-plain.txt`. A player's own export can carry an unlisted deck's name: keep it out of the repository and the evidence you share.

- **Moxfield's Plain Text.** Paste Moxfield's Copy Plain Text of a commander deck: the main deck with no header, then `SIDEBOARD:`, `ATTRACTIONS:` and `STICKERS:` each after a blank line, then the commander alone after one more (the research note for #207, "Moxfield"). Run `$V run deck-paste-plain -- npm run -s deck -- --paste /tmp/pr-plain.txt`. Expect the commander under `commander:`, not `stickers:`; `1 Revival/Revenge: by name, as Revival // Revenge`; `1 Swords to Plowshares: by name`, never as Emeritus of Truce; `1 The Superlatorium: 6 cards have this name`; and no `Left out:` line.
- **MTG Arena.** Paste its export of the same deck, which opens with `About` and `Name <deck name>`. Run `$V run deck-paste-arena -- npm run -s deck -- --paste /tmp/pr-arena.txt`. Expect `companion:`, `commander:`, `main:` and `sideboard:` sections, every entry found, and no `Left out:` line for `About` or `Name`.
- **Flavour names, rebalanced cards and set codes.** Paste `1 Godzilla, King of the Monsters`, `1 Dracula, Lord of Bats`, `1 A-Sorcerer Class`, `1 Wirewood Lodge (EVG) 26`, `1 Elvish Eulogist (EVG) 3` and `1 Llanowar Elves (DAR) 168`. Expect `by flavour name, as Zilortha, Strength Incarnate`, `by flavour name, as Voldaren Bloodcaster // Bloodbat Summoner` (a flavour name on the back face alone), `by the paper card's name, Arena's A- marking it rebalanced, as Sorcerer Class`, and `by set and number, as dd1 26`, `as evg 3` and `as dom 168`: a set's own code comes before another set's Arena or Magic Online code (dd1's are evg).
- **Archidekt.** Paste Archidekt's export lines, each with a category in brackets:

  ```text
  1x Ayli, Eternal Pilgrim (ogw) 151 [Commander{top}]
  1x Lurrus of the Dream-Den (iko) 226 [Companion{top}]
  4x Plains (lci) 287 [Land]
  1x Swords to Plowshares (sta) 10 *F* [Removal]
  1x Path to Exile (2xm) 25 [Removal] ^Have,#37d67a^
  1x Duress (m19) 94 [Sideboard{noDeck}]
  1x Vindicate (dmr) 213 [Maybeboard{noDeck}{noPrice}]
  ```

  Run `$V run deck-paste-archidekt -- npm run -s deck -- --paste /tmp/pr-archidekt.txt`. Expect `Counted: 9 copies in 6 entries`. Plains, Swords to Plowshares and Path to Exile are under `main:`: a category that names no board leaves a card in the main deck. Ayli is under `commander:`, Lurrus under `companion:` and Duress under `sideboard:`. Then `Not counted: maybe, 1 copy; add --include maybe`. Swords to Plowshares reads `(sta 10) foil`. Each entry ends `by set and number, as <set> <number> <id>`, and there is no `Left out:` line.
- **Magic Online.** Paste a main deck, a blank line, then the sideboard with no header:

  ```text
  4 Plains
  1 Swords to Plowshares
  1 Path to Exile
  1 Life/Death

  1 Duress
  1 Lurrus of the Dream-Den
  ```

  Run `$V run deck-paste-mtgo -- npm run -s deck -- --paste /tmp/pr-mtgo.txt`. Expect `main: 7 copies in 4 entries` and `sideboard: 2 copies in 2 entries`, with the blank line starting the sideboard. Magic Online's split-card name gives `1 Life/Death: by name, as Life // Death`.
- **Cockatrice.** Paste sideboard lines marked `SB:` and a count written `2X`:

  ```text
  4 Plains
  1 Swords to Plowshares
  2X Path to Exile
  SB: 1 Duress
  SB: 1 Lurrus of the Dream-Den
  ```

  Run `$V run deck-paste-cockatrice -- npm run -s deck -- --paste /tmp/pr-cockatrice.txt`. Expect `main: 7 copies in 3 entries` with `2 Path to Exile: by name`, and `sideboard: 2 copies in 2 entries` holding Duress and Lurrus.
- **Lines it can't read.** Add `Creatures (20)` and `Lightning Bolt` with no count: each is a `Left out: line N, …` line, and the rest is checked.
- **Optional boards.** Paste a deck list with a board of each kind `--include` takes but maybe:

  ```text
  1 Lightning Bolt

  Tokens
  1 Food

  Planes
  1 Tazeem

  Schemes
  1 Your Inescapable Doom
  ```

  Run `$V run deck-boards -- npm run -s deck -- --paste /tmp/pr-boards.txt`. Expect `Counted: 1 copy in 1 entry` and a `Not counted: <board>, 1 copy; add --include <board>` line for tokens, planes and schemes. Run it again with `--include tokens`: `Counted: 2 copies in 2 entries`, a `tokens:` section, and `Not counted:` lines for planes and schemes only. With `--include tokens,planes,schemes`, then with `--include tokens --include planes --include schemes`: both print `Counted: 4 copies in 4 entries`, a `tokens:`, `planes:` and `schemes:` section, and `Found: 4 of 4 copies`. `--include sideboard` exits 1 with `deck: --include takes maybe, tokens, planes, schemes, not "sideboard"`.
- **Standard input.** `cat /tmp/pr-plain.txt | npm run -s deck -- --paste - --parse-only` prints the same deck list by board, with no `Found:` line. So does a pipe that waits first, as a slow program does: `(sleep 1.5; cat /tmp/pr-plain.txt) | npm run -s deck -- --paste - --parse-only`.

## Gotchas

- Use `npm run -s deck`: without `-s`, npm's own lines come before the deck's.
- Nothing here asks Moxfield. Never fetch a deck to make a file; use a saved one.
- A player's saved deck can be unlisted: keep it, and its Moxfield ID, out of the repository, PRs and evidence you share.
- The made-up stock differs between databases, so read the shop counts back with `$V sql` rather than expecting fixed numbers.
- A name in a pasted list can stand for more than one card, as many token names do: `1 Goblin` gives `7 cards have this name`. A set and number that name no printing fall back to `by name`. Read a printing's set and number with `$V sql` before writing one into a recipe's list.
- The development database can lag this checkout's migrations; `$V launch` applies them to the copy. A name found slowly (seconds) means the exact names index is missing; a flavour name found slowly, the folded flavour name index.
