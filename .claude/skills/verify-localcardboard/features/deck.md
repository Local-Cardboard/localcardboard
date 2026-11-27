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
- **Refusals.** `--mode both`, `--place` without `--miles`, `--miles 0`, and `--saved` with `--paste` each exit 1 with a `deck:` message and no shop lines.

Pasted deck lists. Write each to a file outside the repository, such as `/tmp/pr-plain.txt`. A player's own export can carry an unlisted deck's name: keep it out of the repository and the evidence you share.

- **Moxfield's Plain Text.** Paste Moxfield's Copy Plain Text of a commander deck: the main deck with no header, then `SIDEBOARD:`, `ATTRACTIONS:` and `STICKERS:` each after a blank line, then the commander alone after one more (the research note for #207, "Moxfield"). Run `$V run deck-paste-plain -- npm run -s deck -- --paste /tmp/pr-plain.txt`. Expect the commander under `commander:`, not `stickers:`; `1 Revival/Revenge: by name, as Revival // Revenge`; `1 Swords to Plowshares: by name`, never as Emeritus of Truce; `1 The Superlatorium: 6 cards have this name`; and no `Left out:` line.
- **MTG Arena.** Paste its export of the same deck, which opens with `About` and `Name <deck name>`. Run `$V run deck-paste-arena -- npm run -s deck -- --paste /tmp/pr-arena.txt`. Expect `companion:`, `commander:`, `main:` and `sideboard:` sections, every entry found, and no `Left out:` line for `About` or `Name`.
- **Flavour names, rebalanced cards and set codes.** Paste `1 Godzilla, King of the Monsters`, `1 Dracula, Lord of Bats`, `1 A-Sorcerer Class`, `1 Wirewood Lodge (EVG) 26`, `1 Elvish Eulogist (EVG) 3` and `1 Llanowar Elves (DAR) 168`. Expect `by flavour name, as Zilortha, Strength Incarnate`, `by flavour name, as Voldaren Bloodcaster // Bloodbat Summoner` (a flavour name on the back face alone), `by the paper card's name, Arena's A- marking it rebalanced, as Sorcerer Class`, and `by set and number, as dd1 26`, `as evg 3` and `as dom 168`: a set's own code comes before another set's Arena or Magic Online code (dd1's are evg).
- **Lines it can't read.** Add `Creatures (20)` and `Lightning Bolt` with no count: each is a `Left out: line N, …` line, and the rest is checked.
- **Standard input.** `cat /tmp/pr-plain.txt | npm run -s deck -- --paste - --parse-only` prints the same deck list by board, with no `Found:` line. So does a pipe that waits first, as a slow program does: `(sleep 1.5; cat /tmp/pr-plain.txt) | npm run -s deck -- --paste - --parse-only`.

## Gotchas

- Use `npm run -s deck`: without `-s`, npm's own lines come before the deck's.
- Nothing here asks Moxfield. Never fetch a deck to make a file; use a saved one.
- A player's saved deck can be unlisted: keep it, and its Moxfield ID, out of the repository, PRs and evidence you share.
- The made-up stock differs between databases, so read the shop counts back with `$V sql` rather than expecting fixed numbers.
- The development database can lag this checkout's migrations; `$V launch` applies them to the copy. A name found slowly (seconds) means the exact names index is missing; a flavour name found slowly, the folded flavour name index.
