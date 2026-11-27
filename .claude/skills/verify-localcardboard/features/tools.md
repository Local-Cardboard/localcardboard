# Change checks

Ronny or an agent runs these on a change, not a player. `db:generate` writes the migration for a change to the schema. `stock-reads` times the stock reads on a copy of the card database. `ci:times` says how long CI's tests took on recent runs.

## Sub-features

- `tool-db-generate` writes a migration for a change to `src/db/schema.ts`, or says there is nothing to migrate.
- `tool-stock-reads` times the stock reads, with a search area and without, and shows how Postgres read the stock for each.
- `tool-ci-times` lists how long CI's Test step took on recent successful runs, newest first, then the median.

## How to get to it (user POV)

- Run `npm run db:generate` after changing `src/db/schema.ts`, with `-- --name <what changed>` to name the migration.
- Run `npm run stock-reads` on a copy of the development database, or `npm run stock-reads -- --runs <n>` for more timed runs.
- Run `npm run ci:times`, or `npm run ci:times -- <n>` for the last n runs.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0 with stock lines above 0, for `stock-reads`. `ci:times` reads GitHub, not the database.

- **Nothing to migrate.** On a checkout whose schema changes all have their migrations, run `$V run db-generate -- npm run -s db:generate`. Exit code 0 and `No schema changes, nothing to migrate 😴`. `git status --porcelain drizzle` prints nothing.
- **A schema change.** After a change to `src/db/schema.ts`, run `$V run db-generate -- npm run -s db:generate -- --name <what changed>`. Exit code 0 and `Your SQL migration ➜ drizzle/<timestamp>_<what changed>/migration.sql`, a file holding the change in SQL. `$V launch` again applies it: `doctor`'s migrations count rises by one, and `$V sql` on `information_schema.columns` shows the change. A migration made only to try this goes again with its folder, and the schema goes back. The copy keeps the change and its migration row, so `doctor` then counts one more applied than the checkout has and says `STALE`. A new launch doesn't undo that: `$V cleanup` and launch again before the next proof.
- **Stock reads.** Read the stock first: `$V sql reads-before 'SELECT count(*), max(updated_at) FROM stock_line'`. Run `$V run stock-reads -- npm run -s stock-reads -- --runs 1`. Exit code 0 and eight timed lines: `checkDeck`, `cardsStock, 14 cards`, `cardsStock, 3 cards` and `cardStock, Plains`, each `with the area` and `without an area`. Each gives a median and range in ms, how busy the CPU was, and the shops ranked or lines returned. Under each `cardsStock` and `cardStock` line, but not `checkDeck`'s, one line a table scan gives the rows Postgres expected, found and looked at. `$V sql reads-after 'SELECT count(*), max(updated_at) FROM stock_line'` gives the same count and time as `reads-before`.
- **CI times.** Run `$V run ci-times -- npm run -s ci:times -- 3`. Exit code 0, three lines of `<date> UTC  <commit>  <n> s  <branch>`, newest first, then `Median of 3: <n> s (<low> to <high> s)`.

## Gotchas

- `db:generate` writes into `drizzle/` in the checkout. A column it adds is named as the schema names it, so look for that spelling in `information_schema.columns`.
- `stock-reads` timings bend on this server: a line whose CPU share is past about 10% is worth little. Compare two runs only on the same database, on an idle machine, with `--runs 5` or more.
- `ci:times` asks GitHub through `gh` and counts only successful runs that ran the tests. CI skips a draft PR, so a branch has no CI time until its PR is ready for review.
