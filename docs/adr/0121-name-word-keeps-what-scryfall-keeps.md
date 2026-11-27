---
status: accepted
date: Nov 24, 2026
---

# A name word keeps what Scryfall keeps, matched with the name folded at search time

A typed name word is composed, each letter's accents are folded, and it drops the characters Scryfall was measured dropping, with U+0085 and U+200B, which Scryfall reads as a space (#633, not followed). Since LOC-31 the reader ends a plain word at U+200B as at a space, as Scryfall does, so a plain word never holds one. It keeps every other one, a mark that stands apart from a letter among them, and a colon typed beside another (#651; `nameWordAsMatched` in `src/db/fold.ts`, research note §2, "Marks in a name word"). Before its accents are folded, a letter that Unicode's decomposition leaves whole is read as Scryfall reads it, `ø` as `o`, `þ` as `th` and `ß` as `ss` (`nameLettersAsRead`, #652). A word left with only the letters a to z and the digits is matched with the folded name and folded flavour name, as before. A word that keeps anything else, such as `+2`, `#` or `ガルク`, is matched first on its letters a to z and digits, and then with the name and the flavour name folded the same way when the search runs (`nameAsMatched`), with no column or index of its own (#615, #620).

**Why:**

- Folding the stored names so in a column would add a generated column to `card_printing`, which rewrites every printing in one statement (decision 120).
- Words that keep such a character are rare, and so are the names that could match one: of the names in the full card database, two hold one, +2 Mace and Bosses + Events, each a `+`, and no flavour name in a Latin script does. A word with three of the letters a to z and the digits is looked up through the folded name index first, as `+2mace` and `drag·on` are. One with fewer has no trigram, and Postgres reads every printing for it: for `+2` the plan is a sequential scan of all 110,861 printings on a copy of the full card database (Nov 24, 2026).
- Scryfall keeps the characters it wasn't measured dropping. Of the characters outside ASCII it was asked about, it drops only `… « » ¿ ¡ ® ꞉`, an en or em dash, the curly quote marks, a non-breaking hyphen, which it reads as a hyphen (#616), and U+037E and U+1FEF, which compose into `;` and `` ` ``; it reads U+0085, U+200B and U+FEFF as a space. It keeps U+2010, U+2012 and U+2212 inside a word (#643) and a mark that stands apart from a letter (a lone U+0301, ≮), and a word in Japanese finds the printing whose flavour name holds it (#637). So the list holds what is dropped, and a character found dropped later joins it.

**Considered options:**

- Rejected: a generated column holding each name folded so, for the rewrite above.
- Rejected: a trigram index on the name folded so. It would be a second index over every printing's name, for searches that can match two names today.
- Rejected: a list of the characters Scryfall keeps, dropping every other one. That drops what #637 and #643 measured Scryfall keeping, and a word in Japanese would then be nothing, which matches every name.

The costs:

- A word with fewer than three of the letters a to z and the digits reads every printing, and one with none, as `+`, `#`, `ガルク` and a lone mark have, folds every printing's name when the search runs. On a copy of the full card database each of those four took 1.1 to 1.2 s, as `…`, which lists every card, does, where `+2`, whose digit rules out most names before the fold, took 0.16 s and `bolt` 0.02 s (7 warm runs each, Nov 24, 2026, with the server 75 to 100% busy).
- The typed word is folded in TypeScript and the names in SQL, from one list in `src/db/fold.ts`, so the two folds must drop the same characters. Names hold no space but the plain one, so of the spaces the SQL fold drops only that one. The TypeScript fold composes the word and folds only its letters, where the SQL one decomposes the whole name; they agree, as no stored name or flavour name holds a combining mark or a symbol that decomposes into one (Nov 24, 2026). The TypeScript fold also keeps two colons typed together, where the SQL one drops every colon; they agree, as no stored name or flavour name holds two colons together (Nov 27, 2026). Both read `ø`, `þ`, `ß` and the other letters of `nameLettersAsRead` as other letters, the SQL one through `nameLowered` since LOC-84, so a card named Bjørn would be found by `bjørn` and `bjorn`; a change to those letters needs a migration building the folded name column, the exact names and folded flavour name indexes and `card_name` again, as LOC-84's did (decision 123).
