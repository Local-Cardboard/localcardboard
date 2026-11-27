---
status: accepted
date: Nov 27, 2026
---

# Card-name autocomplete ranks names by how they match first, and marks the first name confident only when it is surely the card meant

Card-name autocomplete (`suggest` in `src/db/search/suggest.ts`) lists up to 10 names for a plain name text, ordered by how each name matches before anything else: the whole name or a face's is the text, then the name starts with it, then each typed word starts one of the name's words in order, then the name holds it, then the name is near it as a typo (pg_trgm's `word_similarity` at least 0.5). Inside a match, a typo by its similarity; then popularity, the card's best EDHREC rank, breaks ties, then the shorter name, then A to Z. Popularity never moves a name past a better match. A card Commander bans for its strength, legal or restricted in Vintage, has no EDHREC rank and ranks first in its place instead (`dockside` gives Dockside Extortionist, then Dockside Chef). Each card is listed once, and each face once, by the card whose whole name or front face it is (Lightning Bolt, not Emeritus of Conflict // Lightning Bolt). The first name is marked confident when it is the text and no other name, or a more popular one, goes on from it; when it is the only name matching by more than a typo; or when it is a typo match of at least 0.6 that is 0.1 ahead of the next name, or 0.2 nearer to its whole name than any other listed name (pg_trgm's `similarity`), with something of each typed word in it. Nothing under 3 letters and digits is confident. Only a confident first name will be highlighted, and Enter takes it; otherwise Enter searches the text typed. The backend only reports the flag.

**Why:** Ronny decided the order (Nov 27, 2026, about 12:20 AM CT): "the first result the player sees in the search results is a high confidence match". A name that matches the way the player typed it comes before a more popular one that matches less well. Linear LOC-73 sets the rest, and the starting numbers (0.5, 0.6, 0.1) held on the golden list (`test/fixtures/suggest-golden.json`, LOC-72): measured with `npm run eval:suggest` on the full card database, tuned on its tuning entries alone.

- The tuning entries: top-1 96.1%, recall@5 100%, MRR 0.977, 80 answers confident with precision 100%, coverage 88.8%. The held-out entries: 100% on each, 27 confident.
- The three additions to LOC-73's confident rule each keep a wrong answer off Enter that the plain rule gives: `goblin` is exactly _____ Goblin, while Goblin Bombardment and hundreds more go on from it; `zq` is in Itzquinth, Firstborn of Gishath alone; `ajani steadfast emblem` is 0.70 from Ajani Steadfast, though the emblem is an extra. With LOC-73's rule alone, precision was 96.4% on the tuning entries (81 of 84) and 96.3% on the held-out ones (26 of 27). The held-out `elesh norn`, exactly a face of Elesh Norn // The Argent Etchings, is not confident because the more popular Elesh Norn, Grand Cenobite goes on from it.
- The whole-name lead catches typos `word_similarity` can't tell apart, because the next name shares a word: `thoughtsize` is 0.67 from Thoughtseize and from Wall of Lost Thoughts, but 0.67 from all of Thoughtseize and at most 0.44 from any other listed name's whole. At 0.1 it let `eldrazi spawn` go confident to Eldrazi Skyspawner; 0.2 is the smallest lead with no wrong answer on the tuning entries. It raised coverage from 86.5% to 88.8% there, and from 96.2% to 100% on the held-out entries (`necropotnce`).

**Considered options:**

- Rejected: Scryfall's own order, shortest name first (`/cards/autocomplete`: `lightn` lists Lightning Axe first and Lightning Bolt fifth, Nov 27, 2026). Ronny chose how a name matches first.
- Rejected: popularity first. `lightn` would lead with Lightning Greaves, EDHREC's 13th, over names that match better elsewhere.
- Rejected: the whole name's similarity as a tie-break before popularity in the typo tier. It puts Tarmogoyf before Tarmogoyf Nest for `tarmogyf` but Rashmi and Ragavan before Ragavan, Nimble Pilferer for `ragavn`, one more first name right in 101 (98 against 97), against Ronny's "popularity only breaks ties". `tarmogyf` and `tarmogoyd` give Tarmogoyf Nest first, which EDHREC ranks above Tarmogoyf.
- Rejected: exactly the text being always confident. It would send Enter to _____ Goblin for `goblin`.
- Rejected: the only name in the best tier being confident, as `sol r` would be. `goyf` would then be confident for Altar of the Goyf, the only name with a word starting goyf, though Tarmogoyf and the rest hold it.

The costs:

- A card's name with `or` in it, such as Fact or Fiction, reads as search syntax and gets no names, as LOC-73 asks.
- The names come from a materialized view, `card_name` (`src/db/card-names.ts`), built from the shown printings and extras rules as they were at its migration. A change to either rule needs a migration building it again, which `test/schema.test.ts` asks for, and drizzle-kit's rebuild drops its indexes, which the migration must make again (`test/card-names.test.ts` checks them).
