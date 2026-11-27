---
status: accepted
date: Nov 27, 2026
---

# Search refuses a search whose brackets don't pair, as the reader reads them

Search refuses a search with a `)` that closes nothing or a `(` left open at the end, as Scryfall does, with the refusal `unpaired-bracket` and a message naming which: "This search has a ) that closes no bracket." or "This search has a ( that no ) closes.". The brackets are those the reader reads (`unpairedBracket` in `src/lib/search/reader.ts`): a `(` a name word runs on through is none (`dra(gon`), nor is a bracket inside quotes or a pattern, and the readings the research note records as not followed decide too: an em dash right before a bracket (Ronny's ruling on #610) and a `"` with no `"` after it (#165). A display option inside brackets is refused first, as on Scryfall, and brackets that don't pair before "all ignored". The refusal is the search engine's (`src/db/search/engine.ts`), not `readSearch`'s: the reader still reads such a text, skipping the `)` with its warning `has no opening bracket` and keeping the `(` in `unclosed`, so the display options module closes it before a term it writes at the end, and autocomplete reads the text as before.

**Why:**

- Ronny, Nov 27, 2026, 7:52 AM CT, relayed by Foreman (Linear LOC-122): "follow scryfall", for LOC-69 and LOC-122. Until then a `)` that closes nothing was ignored with a warning and a `(` left open closed without one, under his Nov 1 rule that what Scryfall answers with nothing is ignored here with a warning.
- Scryfall refuses every such search, "Your search contains unclosed parentheses.", and answers a search whose brackets pair; its syntax guide says only that conditions may be nested inside parentheses (research note §2, "Brackets that don't pair", 39 searches measured Nov 27, 2026). Of those, 33 give Scryfall's answer here, against 12 before.
- The reader's own reading keeps one rule for every search. A `"` with no `"` after it runs to the end of the text here (#165, not followed), so a `)` typed after one closes nothing: `(o:"flying)` is refused here, where Scryfall, reading the `"` as part of its word, finds nothing. The em dash ruling (#610, not followed) works the same way the other side round: `t:pest —(blex)` pairs here and gives Blex, where Scryfall refuses it.
- The display options module already closes what a text leaves open before a term it writes at the end, so setting the sort on a refused `(t:instant` gives `(t:instant) order:usd`, which runs. Writing over a term already there leaves the rest as typed: `order:name (t:instant` gives `order:usd (t:instant`, still refused. Setting or clearing never leaves brackets that don't pair where they paired: `test/prove-search-text.test.ts` checks every text of two of the proof's pieces, and every text of up to 4 held on LOC-122's branch.
- Autocomplete gives no names for a text search refuses in `readSearch`. Leaving the refusal to the engine keeps its answer for `(t:drag` as it was.

**Considered options:**

- Rejected: keep reading these searches, ignoring the `)` with a warning and closing the `(`. That is what Ronny overturned.
- Rejected: refuse in `readSearch`, beside the length limit and a NUL. Autocomplete and its endpoint call it too, and would start answering such a text as a name with no names. The engine's refusal also keeps the warning that marks where the `)` is.
- Rejected: count brackets as Scryfall reads a `"` with no `"` after it. That needs a second reading of the text beside the one search runs, and a search would be refused or run by a reading it doesn't search.
- Rejected: no refusal for a `(` left open while a `"` is open too, as the search may still be being typed. `(o:"flying`, which Scryfall refuses, would run here, and that exception follows neither Scryfall nor the reader.
