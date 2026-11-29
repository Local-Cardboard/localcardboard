---
status: accepted
date: Nov 29, 2026
---

# A set code names the set Scryfall still lists, and a printing's set is the one its set ID names

The set table keeps every set Scryfall has listed. A set Scryfall drops is marked missing, as before (decision 33), and keeps its row and its code. A new set may then take that code. At most one set that isn't missing holds a code: `card_set_current_code_idx`, a unique index over the sets that aren't missing, replaces the code's unique constraint. A code or set name that a player types names that one set. That covers `s:`, `e:`, `b:`, `g:`, `in:`, a set code in `date:`, and a deck entry's MTG Arena or Magic Online code. The set words then find every printing that carries that set's code, the dropped set's included, as a printing keeps its code when its set is dropped. A printing's own set is the one its `set_id` names, missing or not. Every rule that reads a printing's set type reads that set: `st:`, the extras hidden by default, `is:funny`, `in:` with a rarity, `is:default`, `cheapest:`, the representative pick's promo sets, and card-name autocomplete's names. A set list that gives one code to two sets fails the run before the card file is downloaded, and nothing changes. The Scryfall import now marks rows missing before it changes, brings back, and adds rows. So a set gives up its code before another set takes it in the same run, and a set that comes back takes its code back from the set that took it. The safety brake still measures against the rows present before the run.

**Why:**

- Ronny, Nov 29, 2026, 9:32 AM CT, in the invariant audit thread: "your recommendation on all 4. Land them". For a set that returns with a new ID (D2 in the audit's repair plan), the recommendation was to keep both IDs and at most one current meaning for a code, after checking every reader that looks a set up by its code. The brief for this change, from that thread, added that a set list with two sets of one code is refused as a whole.
- The audit imported a set with code `trk`, dropped it, then imported a new set with the same code. The run failed on `card_set_code_key`, and every later run would fail the same way, so no newer card file could load. `test/import-scryfall.test.ts` runs that sequence, the same change in one run, and the old set coming back.
- With two rows for one code, `date>=trk` reads the release date from a subquery that returns two rows, and the search fails. A join by code gives the new set's printings the old set's type as well. `test/replaced-set.test.ts` checks each reader against both sets.
- Every printing in Scryfall's card file carries `set_id`: 110,861 of 110,861 in the development database, and joined by code each one names the same set by ID (Nov 29, 2026). The new `set_id` column rewrites `card_printing` once: 10.8 s, with a 2.2 GB peak for the Postgres process, on the 825 MB development copy.

**Considered options:**

- Rejected: delete or overwrite the dropped set's row when a new set takes its code. Its missing printings, and a shop's copy of one, still name it.
- Rejected: read a printing's set type from the set that holds its code now. A printing of a dropped set that no set replaced would lose the type it has today. A printing that the card file still lists under the old set would take the new set's type.
- Rejected: keep both sets of a set list that gives one code to two sets, or keep the newer. Neither set can be preferred, and the set list has no room for odd entries.
- Not done: digital-only printings keep no set ID (`digital_printing`), so `paperprints` and `papersets` still ask whether a digital-only printing's code is held by a paper set that isn't missing.
- Not done: a run in which two sets that aren't missing trade codes, or pass a code along, still fails on the index, as it failed on the constraint before. Postgres can't defer a partial unique index to the end of a statement.
