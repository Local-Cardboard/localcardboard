---
status: accepted
date: Nov 24, 2026
---

# A printing's flavour name is searched through an index on the stored card, not a lookup column

A name word reads a printing's flavour name (#614) from the stored card, `data`, through one expression, `flavorNameOf` in `src/db/schema.ts`. A partial trigram index, `card_printing_folded_flavor_name_idx`, holds that expression folded as plain name words fold, for the printings whose present fields name `flavor_name`. Each condition on the flavour name tests first that the printing has one and that its folded flavour name holds the folded typed word, which the index answers; a quoted phrase then tests the front face's flavour name, and an exact name the whole of it. This departs from decision 52, under which a lookup column is a generated column.

**Why:**

- Adding a generated column to `card_printing` rewrites every printing in one statement. Decision 92's storage change, which did that, took about three minutes on the full card database. The index is built in about 80 ms on a copy of it (77, 78 and 82 ms, Nov 24, 2026), as it unpacks the stored card of only the 711 printings with a flavour name, and takes 264 kB.
- The Scryfall import still saves only the stored card, and Postgres keeps the index up to date, as it does decision 52's columns.
- `present_fields` stays in the row (decision 92), so a search that tests every printing, as a negated name word does, unpacks the stored card of only those 711 printings.

**Considered options:**

- Rejected: a generated column holding the folded flavour name, for the rewrite above.
- Rejected: a column or a table of flavour names that the Scryfall import fills. It is a second copy of the stored card's flavour names that an import has to keep right, as decision 92 found for a table of joke cards.

The costs:

- The expression is written once, in `flavorNameOf`. A condition that spells the flavour name any other way would miss the index, so every search that reads it builds from that function.
- A name word of one or two letters has no trigram for the index to look up, so it reads the stored card of every printing with a flavour name.
