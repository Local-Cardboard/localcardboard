---
status: accepted
date: Nov 26, 2026
---

# The shop import warns about shops that lost hours, weekly events or their listing, and loads anyway

When a run of `npm run import:shops` leaves a shop already in the database without the hours, weekly events or listing it had before the run, the import prints one warning line per kind of loss, with how many shops lost it and each shop's slug, such as `1 shop lost weekly events: board-wipe-owasso`. The run still loads the whole file and succeeds. No safety brake stops it, and no flag lets it through. `loadShops` in `src/db/shops.ts` records the slugs as the run's `lost` counts, which `import_run` keeps with the rest, and `describeShopLosses` in `src/lib/shop-import.ts` writes the lines. A shop added in this run, a shop that already lacked them, a shop whose hours or weekly events changed but are still there, and a shop missing from the file are not losses.

**Why:** Ronny chose this on Nov 26, 2026 as option 2 of GitHub issue #587 (Linear LOC-17, [Notion issue](https://www.notion.so/424ec07c4d71813aa722eec7420f3bce)). A run replaces each shop's stored hours and weekly events with its entry's, and both are optional in the shop file, so a file that drops them empties them without an error. Review of the PR that changes `data/shops.json` catches that for the file itself (decision 23), but `npm run import:shops -- <file>` loads any file by hand, which no review covers. Someone runs it and reads its output, so a warning line in that output is enough for the pilot. Slugs name the shops because the import's other lines (`added`, `updated` and the warning for a shop not in the file) already use them, and a slug stays unique when a shop is renamed or has more than one location.

**Considered options:**

- Rejected: leaving it with no warning, the issue's first recommendation for the pilot. Recovery is one run on the last good file, but only once someone notices, and nothing in the output says a run emptied anything.
- Rejected: a safety brake that stops a run losing more than some share of shops' hours, weekly events or listings unless a flag lets it through, as the Scryfall, price and tag imports have (`src/lib/safety-brake.ts`). A share is awkward at 16 shops. One shop dropping 3 of 35 weekly events is 8.6%. A hard stop with a flag also adds a step to every intended unlisting.
- Revisit when shops can edit their own details. The file then stops being ours alone, and a warning a shop never reads guards nothing.
