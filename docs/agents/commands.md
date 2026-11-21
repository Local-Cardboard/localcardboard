# Commands, tests and CI

For any agent about to run or change a test, a migration, an import, a one-off script or CI. `package.json` lists the scripts; this page holds what it doesn't say.

## Commands

- Installing: `bun install --frozen-lockfile`, from `bun.lock`; add or change a dependency with `bun add` (decision 86). Bun only installs: scripts still run on Node, with `npm run` and `npx`. Don't run `npm install` or `npm ci`. The files in `node_modules` are hard links into Bun's cache, shared by every worktree, so never edit one in place.
- `build`: runs in GitHub Actions, not on the server. Needs no database.
- `lint`: ESLint keeps each file's result in `node_modules/.cache/eslint/` and lints a file again only when that file or the config changes (decision 87). So a change to one file's types can leave a new error in another file unreported here; CI starts with no cache and reports it. For a full local run, `npx eslint . --max-warnings 0`. After upgrading an ESLint plugin, delete that folder. It also runs Knip (`knip.jsonc`), which fails on an unused file, export, dependency or binary. A file that only something outside TypeScript and `package.json` runs, such as a hook `.claude/settings.json` names, goes in its `entry`; each other exception says why beside it.
- `test`: `vitest.config.ts` picks the database once (`test/test-database.ts`). With `DATABASE_URL` set (CI), tests run on that database. Otherwise, where this machine's Postgres socket `/var/run/postgresql/.s.PGSQL.5432` exists, a bare `npm test` makes a base database named for the checkout folder (`lcb_test_<folder>`) and drops it when the run ends; if that Postgres refuses, the run stops and names `TEST_DATABASE=pglite`. With `TEST_DATABASE=pglite`, or no socket, they run on an in-process PGlite with PostGIS and `pg_trgm`. On Postgres each Vitest worker gets a database of its own, the base's name with `_w1`, `_w2` and so on added, made at its first file and dropped when the run ends, or at the next run's start in that checkout after a killed one (`test/worker-databases.ts`). Two runs at once on one base drop each other's databases, so a second run in the same checkout needs its own `DATABASE_URL`. Tests reset the tables they touch, so point `DATABASE_URL` only at a throwaway database, never `localcardboard`. A full PGlite run takes about 10.5 GB of memory and about 4 times as long, so it runs alone. CI is the source of truth; gate tests that need multiple PostgreSQL sessions or streaming `COPY` on `hasRealPostgres` from `test/db.ts`.
- `db:generate`: extensions and other hand-written SQL go in `drizzle-kit generate --custom --name <name>`.
- `ci:times`: how long CI's Test step took on recent runs, and the median; usage at the top of `src/tools/ci-times.ts`.
- `prove:search-text`: checks the reader, writer, and display-option edits on every text in a bound. It needs no database. CI runs it separately from `test` when a change touches the code it loads. The `prove-search-text` skill (`.claude/skills/prove-search-text/SKILL.md`) says when to run it and how to read it.
- `web:guidance`: Chrome's Modern Web Guidance at the pinned version, with its reporting to Google off (decision 90). `npm run -s web:guidance -- search "<two to five words>"`, then `-- retrieve <id>`; the `modern-web-guidance` skill (`.claude/skills/modern-web-guidance/SKILL.md`) says when to look a guide up and what outranks it. Never `npx modern-web-guidance@latest`.
- `import:*`: before running or changing an import, read the usage comment at the top of its `src/imports/<name>.ts`.

## One-off scripts

- A `tsx -e` script with top-level `await` needs `--input-type=module`: `npx tsx --input-type=module -e '…'`. Without it tsx compiles the snippet as CommonJS, though `package.json` says `"type": "module"`.

## CI

- CI runs on Blacksmith's runners (decision 21), on every push to `main` and to a PR that is marked ready. It skips a draft PR and a branch with no PR, so work in progress costs no CI minutes.
- The bar (decision 21): a PR's CI answers in under 5 minutes at p90, and a month stays inside Blacksmith's 3,000 free minutes, which are counted in 2-CPU minutes. Measure a change to CI against it. Nov 12 to 18, 2026 used 694 minutes over 246 jobs (23% of the month's in seven days), and the job's p90 was 254 s.
- It stays one job. Each job is billed rounded up to a whole minute, so a second job for lint, typecheck and build would save about 30 s of wall time and add about a minute of billed time a run.
- It runs on the 2-CPU runner, with test files two at a time, one per CPU (`vitest.config.ts`). One trial on the 4-CPU runner took 111 s against 119 s for the whole job, and its minutes count double, so it stays (decision 21).
- After installing, it runs `bun audit`, which fails on a known vulnerability in any installed package (decision 86). When it fails on a PR that changed no dependency, a new advisory was published: `bun audit fix` in a PR of its own.
- No path filter on the workflow: a required check that a filter skips never reports. The detect step chooses steps from the changed files instead. A change to only `*.md` or `docs/` runs `npm run test:docs`, the tests that read Markdown and `docs/` (`test/glossary.test.ts`, `test/decision-references.test.ts`, `test/skills.test.ts`); a new test that reads them goes in that script. Changes to `src/lib/search/`, `src/lib/scryfall/languages.ts`, or either `src/tools/prove-search-text` file (`.mjs` or `.ts`) also run the prover.
