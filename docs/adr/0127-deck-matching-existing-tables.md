---
status: accepted
date: Nov 25, 2026
---

# A deck list's cards are found in the printing tables we have, and shops are ranked by the copies they cover

A deck list's cards are found in one batched query, each through the first of four rungs that answers: its Scryfall id in `card_printing`; its Scryfall id in `digital_printing`, taken through its oracle ID to the card's paper printings; its set code and collector number, with its name confirmed; and its name, through the names `exactNamesOf` in `src/db/schema.ts` folds (decision 123) and then the flavour name `flavorNameOf` reads (decision 120), among shown printings (`isShown` in `src/db/shown-printings.ts`), the whole name before a face's name, and leaving extras out except in the tokens, planes and schemes boards. No table of Scryfall's id migrations is kept until missed cards show that one is needed. By default any printing of a card counts, cheapest copy first. When the player asks for exact printings, only the printing with the deck's set code and collector number counts, and a card found by name has none; its finish is shown as a note, never used to filter. The main deck, commander, companion, signature spells, sideboard, attractions, stickers and contraptions count by default, and the player can add the maybeboard, tokens, planes and schemes. Stock is read for the deck's cards through `src/db/stock.ts`, which knows nothing of decks, and code with no database ranks the counted shops by how many of the deck's copies they cover, most first, then by distance, nearest first.

**Why:**

- The ids already reach almost every printing. In the first three decks, 476 of 480 distinct ids are in `card_printing` and two more in `digital_printing`. The other two were merged by Scryfall in 2024, and their names find the card. In the test deck, 18 of 19 expanded entries (16 of 17 distinct ids) are in `card_printing`, and the Japanese `sta` 10 is found by set code and collector number (`docs/research/moxfield-api.md`, measured Nov 24 and 25, 2026).
- A table of migrations would need an import of its own, run nightly under decisions 33 to 39, for two ids in about 500 that a name finds anyway. Exact mode's misses will show whether it earns its place.
- `tcgplayer_id` does not find the merged printings: Moxfield sends other numbers than ours (`docs/research/moxfield-api.md`).
- The exact names index already answers a name in one index scan, folded as search folds it (decision 123), so a deck list's name is folded and looked up as a typed `!name` is. The results differ in one way: `!name` returns every card with that whole name or face name, while a deck list's name takes a card with that whole name first and falls back to a face's name only when none has it.
- The whole name comes first because `swords to plowshares` is a face of Emeritus of Truce // Swords to Plowshares too. Extras are left out because Plains alone has 23 art-series printings (measured on the local card database, Nov 25, 2026). Unfinity's attractions and sticker sheets are not extras, so they are found anyway.
- Moxfield's finish is not reliable enough to filter on: the one etched printing in the first three decks came with `finish: "foil"` (`docs/research/moxfield-api.md`, "Board entry").
- Ronny chose the default boards, the optional ones, exact printings with the finish as a note, and the order of shops (Nov 24, 2026).
- One stock module writes stock lines and serves narrow reads of them (decision 62). A read for a set of cards keeps it that way, and ranking in code with no database is fast to test on every edge: unknown quantities, missing shop prices, ties.

**Considered options:**

- Rejected: a table of Scryfall's migrations, read nightly. It is premature for two ids in about 500.
- Rejected: matching by TCGplayer product ID. It missed both merged printings.
- Rejected: the finish as a filter in exact mode. A foil copy of an etched printing Moxfield calls foil would hide the copy the player wants.
- Rejected: ranking shops in SQL inside the stock module. It puts decks into the module decision 62 keeps narrow.

The costs:

- A merged id finds its card but not its printing, so in exact mode that card shows as missed until a migrations table exists.
- A name shared by several cards, such as The Superlatorium's six, can't pick one from pasted text; the player sees it as a name with several matches.
