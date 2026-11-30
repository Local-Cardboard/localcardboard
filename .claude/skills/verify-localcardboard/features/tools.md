# Change checks

Ronny or an agent runs these on a change, not a player. `db:generate` writes the migration for a change to the schema. `stock-reads` times the stock reads on a copy of the card database. `bench:suggest` times card-name autocomplete's endpoint on a production build. `ci:times` says how long CI's tests took on recent runs.

## Sub-features

- `tool-db-generate` writes a migration for a change to the tables in `src/db/schema.ts` or the card names view in `src/db/card-names.ts`. When both match the migrations, it says there is nothing to migrate.
- `tool-stock-reads` times the stock reads, with a search area and without, and shows how Postgres read the stock for each.
- `tool-bench-suggest` times `/api/suggest` on a production build, cold and warm, beside `suggest` in the same process, and checks the answers are real.
- `tool-ci-times` lists how long CI's Test step took on recent successful runs, newest first, then the median.

## How to get to it (user POV)

- Run `npm run db:generate` after changing either schema file. Add `-- --name <what changed>` to name the migration.
- Run `npm run stock-reads` on a copy of the development database, or `npm run stock-reads -- --runs <n>` for more timed runs.
- Run `npm run bench:suggest` on a copy of the development database, or `npm run bench:suggest -- --runs 1` for a dry run.
- Run `npm run ci:times`, or `npm run ci:times -- <n>` for the last n runs.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0 with stock lines above 0, for `stock-reads`. `ci:times` reads GitHub, not the database.

- **Nothing to migrate.** On a checkout whose schema changes all have their migrations, run `$V run db-generate -- npm run -s db:generate`. Exit code 0 and `No schema changes, nothing to migrate 😴`. `git status --porcelain drizzle` prints nothing.
- **A schema change.** After a change to `src/db/schema.ts`, run `$V run db-generate -- npm run -s db:generate -- --name <what changed>`. Exit code 0 and `Your SQL migration ➜ drizzle/<timestamp>_<what changed>/migration.sql`, a file holding the change in SQL. `$V launch` again applies it: `doctor`'s migrations count rises by one, and `$V sql` on `information_schema.columns` shows the change. A migration made only to try this goes again with its folder, and the schema goes back. The copy keeps the change and its migration row, so `doctor` then counts one more applied than the checkout has and says `STALE`. A new launch doesn't undo that: `$V cleanup` and launch again before the next proof.
- **Stock reads.** Read the stock first: `$V sql reads-before 'SELECT count(*), max(updated_at) FROM stock_line'`. Run `$V run stock-reads -- npm run -s stock-reads -- --runs 1`. Exit code 0 and eight timed lines: `checkDeck`, `cardsStock, 14 cards`, `cardsStock, 3 cards` and `cardStock, Plains`, each `with the area` and `without an area`. Each gives a median and range in ms, how busy the CPU was, and the shops ranked or lines returned. Under each `cardsStock` and `cardStock` line, but not `checkDeck`'s, one line a table scan gives the rows Postgres expected, found and looked at. `$V sql reads-after 'SELECT count(*), max(updated_at) FROM stock_line'` gives the same count and time as `reads-before`.
- **Autocomplete speed.** Run `$V run bench-suggest -- npm run -s bench:suggest`. It builds the site and serves the build on port 3170 itself, and takes about 4 minutes (12 before LOC-127). Exit code 0; a `database` line naming the run's database with `<n> of <n> migrations`; 15 run lines, a `cold`, `warm` and `direct` one for each of 5 runs, each with its p50, p95 and slowest time in ms, its late answers and errors, the load average, the busy cores and the CPU seconds of the server, Postgres and the bench; the median and range of each kind's p50 and p95, then the same for the texts under 3 letters and for the rest; `checks:` with `errors: 0`, `late answers: 0`, `answers differing from suggest's: 0`, `names that aren't a card's: 0` and `starts of a name finding no name starting so: 0`; and a last line saying whether each kind's p95 is under the 30 ms target. Afterwards `ss -ltn 'sport = :3170'` lists nothing.
- **Autocomplete dry run.** Run `$V run bench-suggest-once -- npm run -s bench:suggest -- --runs 1`. It takes under a minute. Exit code 0, 3 run lines, a `cold`, `warm` and `direct` one, `median of 1 run (range)`, and the same `checks:` and last line as the full bench.
- **CI times.** Run `$V run ci-times -- npm run -s ci:times -- 3`. Exit code 0, three lines of `<date> UTC  <commit>  <n> s  <branch>`, newest first, then `Median of 3: <n> s (<low> to <high> s)`.

## Gotchas

- `db:generate` writes into `drizzle/` in the checkout. A column it adds is named as the schema names it, so look for that spelling in `information_schema.columns`.
- `stock-reads` timings bend on this server: a line whose CPU share is past about 10% is worth little. Compare two runs only on the same database, on an idle machine, with `--runs 5` or more.
- `bench:suggest` needs port 3170 free, and fails when another server holds it. Its times bend like `stock-reads`': a run whose busy cores are well above 2 shared the machine. Read the load average and busy cores before trusting a p95. A late answer, one past the endpoint's 200 ms, fails the run with exit code 1: on a busy machine, run it again when it is quiet. Ctrl+C stops the server it started.
- `bench:suggest` waits for any other heavy run on the machine before starting its build. The recipe times exclude that wait.
- `ci:times` asks GitHub through `gh` and counts only successful runs that ran the tests. CI skips a draft PR, so a branch has no CI time until its PR is ready for review.
