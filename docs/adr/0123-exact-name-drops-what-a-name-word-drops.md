---
status: accepted
date: Nov 24, 2026
---

# An exact name drops what a name word drops, through an index on the names folded so, and a quoted phrase keeps its marks

An exact name (`!`) is matched as Scryfall matches it: the typed name is read as a name word is (`nameWordAsMatched` in `src/db/fold.ts`), and so are each face's name, the whole name and the whole flavour name (`nameAsMatched`), so spaces and the marks a name word drops are left out on both sides and the marks it keeps stay (research note §2, "Exact names and quoted phrases"; #617). The exact names index, `card_printing_exact_names_idx`, holds each printing's names folded so, as an expression of its name (`exactNamesOf` in `src/db/schema.ts`). The generated column `exact_names` that the index was built on before, which held the names in small letters without accents, is dropped. A quoted phrase is matched inside the whole name and the front face's flavour name after reading escapes, composing characters, folding capitals and Æ, and reading each run of spaces as one space (`phraseAsMatched` and `phraseCaseFolded`). The folded name indexes first find the names holding its letters a to z and digits. A quoted phrase of only spaces, including U+200B, matches every name.

**Why:**

- Measured on Nov 24, 2026, with 423 searches asked of Scryfall. There `!"Lim Dûl's Hex"`, `!"LimDûlsHex"`, `!"Lim,Dûl's Hex"` and `!"Lim&Dûl's Hex"` find Lim-Dûl's Hex, and `!"Lim#Dûl's Hex"` and `!"Lim+Dûl's Hex"` nothing; with extras, `!"Monster Mashup"` finds Monster Mashup and Monster Mash-Up, and `!wasteland` Wasteland, Waste Land and Wasteland // Wasteland. A quoted phrase keeps what an exact name drops: `"lim-dûl"` finds the 8 Lim-Dûl cards, and `"lim-dul"`, `"lim dûl"` and `"limdûl"` nothing.
- Adding a generated column to `card_printing`, or changing one's expression, rewrites every printing in one statement (decision 120). Building an index on an expression reads every printing once and writes only the index, and dropping a column changes only the catalogue: the migration took 1.5 s on a copy of the full card database, and the index is 3,824 kB against the old one's 4,000 kB (Nov 24, 2026).
- Every exact name is still looked up through an index: on that copy, `!"Lightning Bolt"`, `!"Lim Dûl's Hex"`, `!"+2 Mace"` and `!x` are each a bitmap scan of the exact names index.

**Considered options:**

- Rejected: a second generated column holding the names folded so, for the rewrite above.
- Rejected: no index of its own, finding the names first through the folded name index and folding each when the search runs. An exact name with fewer than three of the letters a to z and the digits, such as `!x` or `!"+2"`, has no trigram there, and would read every printing.
- Rejected: looking the typed name up as written first, and folding it only when no name matches, which would follow `!"_____"` (below). On Scryfall `!"Monster Mashup"` finds Monster Mash-Up as well as the card named so, so Scryfall doesn't do that.

The costs:

- The list of what a name word drops is written into the index, so a change to it needs a migration that builds the index again, which `npm run db:generate` writes from the changed list. Until that migration has run, an exact name is answered without the index.
- An exact name, like a name word, matches every name when it is nothing but what a name word drops. On Scryfall `!"_____"` finds _____ alone, where `!"_"` and `!"______"` match every name; ours matches every name for all three (We differ, #661).

**Changes:**

- Nov 27, 2026, clarified the existing space rule. `goblin "<U+200B>"` finds the same 259 cards as `goblin` on both sides (LOC-151).
