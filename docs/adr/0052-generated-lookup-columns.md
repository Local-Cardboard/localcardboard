---
status: accepted
date: Oct 29, 2026
---

# Lookup columns are generated columns

Lookup columns on printings, sets and card symbols are generated columns: Postgres works each one out from the stored Scryfall object with its built-in functions, so the import saves only the object and a changed formula reaches every stored row. Finishes are kept as Scryfall's JSON list. The import's shape check stays the gatekeeper and is at least as strict as the formulas (decision 39). drizzle-kit drops NOT NULL from a generated column it adds or changes, so a hand-written migration restores it, and a test fails whenever the database and the schema disagree

**Why:**

- “The lookup columns on printings, sets and card symbols (oracle ID, set code, collector number, finishes, TCGplayer product IDs and so on) are each written in three places that nothing keeps in step: the table definition, a SQL formula in the Scryfall merge, and the import's shape check.” ([issue #26](https://github.com/healingpro/localcardboard/issues/26))
- “The merge works a column out only when a row's Scryfall object changes. So a changed formula reaches only the rows whose object happens to change later; the rest quietly keep the old value.” ([issue #26](https://github.com/healingpro/localcardboard/issues/26))
- “A TCGplayer product ID above 2,147,483,647 passes the shape check but doesn't fit its column, so one such printing would fail the whole night instead of being skipped as an odd record (decision 39).” ([issue #26](https://github.com/healingpro/localcardboard/issues/26))
- “No helper SQL functions of our own: a helper changed later does not refresh stored rows (checked in PGlite), and its body wouldn't be visible in the schema.” ([issue #26](https://github.com/healingpro/localcardboard/issues/26))
- “stored as jsonb, Scryfall's own list (no built-in formula gives a text[])” ([issue #26](https://github.com/healingpro/localcardboard/issues/26))
- “drizzle-kit leaves NOT NULL off every generated column it adds, and its snapshot still records NOT NULL, so a later generate reports no changes.” ([issue #26](https://github.com/healingpro/localcardboard/issues/26))
- “A new test compares the migrated database with the schema, so forgetting that step can't merge.” ([issue #26](https://github.com/healingpro/localcardboard/issues/26))
