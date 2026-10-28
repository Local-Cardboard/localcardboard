# Milestone 0: Scaffold

| | |
| --- | --- |
| **Status** | Agreed with Ronny on Oct 27, 2026. Built on this branch. |
| **Branch** | `m0-scaffold` (this file is its first commit) |
| **Source** | Grilling session of Oct 27, 2026, based on [`docs/architecture.md`](docs/architecture.md) |
| **Containers touched** | Web app, database, CI. The import jobs get stub entry points only. |

## Summary

Milestone 0 lays the foundation every later milestone builds on. It covers four things. A Next.js app that serves one text-only "coming soon" page. A Drizzle setup whose first migration turns on the `postgis` and `pg_trgm` extensions, with a smoke test that proves both work. All the `package.json` scripts named in CLAUDE.md. One GitHub Actions job that runs lint, typecheck, migrations, tests and build against a real Postgres 18 + PostGIS 3.6 database on every ready pull request.

It does **not** cover: the real schema (card printing, shop, stock item); any importer (the `import:*` scripts are stubs); deploying to Vultr or setting up the server; any real UI or styling framework; the Cloudflare setup or the live coming-soon page at localcardboard.com.

In plain terms, M0 is the framing of the house. It proves the website starts, the database and its map add-on work, and GitHub checks every pull request on its own. Nobody can use it yet.

## Decisions

All agreed on Oct 27, 2026. Each becomes a row in the architecture decision log (see [Documentation changes](#documentation-changes)).

| Q | Area | Decision |
| --- | --- | --- |
| 1 | Scope | As in the summary above |
| 2 | Layout | One npm package at the repo root. Split into npm workspaces only when an iOS app actually starts. |
| 3 | Driver | postgres.js (`postgres`) under Drizzle, chosen for its built-in `COPY` for bulk imports |
| 4 | Lint / format | ESLint with Next.js's config, plus Prettier |
| 5 | Tests | Vitest. Playwright waits for the first UI milestone. |
| 6 | Node | Node 24 LTS pinned everywhere |
| 7 | TypeScript | 6.0.x. TS 7 has no compiler API yet, so typescript-eslint can't support it. Move to 7 later. |
| 8 | Drizzle | `drizzle-orm` and `drizzle-kit` pinned exactly to `1.0.0-rc.5`. Starting on 1.0 avoids the 0.x → 1.0 migration-folder conversion entirely. Move to 1.0 final when released. |
| 9 | Database | PostgreSQL 18 + PostGIS 3.6 everywhere. The server will run Ubuntu 26.04 LTS (see [Notes for later milestones](#notes-for-later-milestones)). |
| 10 | Local DB tests | Database tests run locally on PGlite (dev-only). CI runs them against real Postgres + PostGIS, and CI is the source of truth. |
| 11 | Config | Environment variables only. Commit `.env.example`, git-ignore the real `.env*` files, and validate with zod. |
| 12 | CI | One workflow, one job, with cost guardrails (see [CI](#ci)). Required on `main` after merge, with an Actions budget of $0 and stop usage on. |
| 13 | Dependencies | Dependabot security alerts and security-update PRs only. No routine version-update PRs and no `dependabot.yml`. |
| 14 | Styling | No styling framework in M0; one small plain CSS file. Choose the framework in the first UI milestone, once Paper designs exist. |
| 15 | Records | Decision-log rows 11–22 and three open questions go into `docs/architecture.md` in this PR |
| 16 | This file | `SPEC.md` at the repo root. Later milestones overwrite it, and git history keeps the old versions. |

## What gets built

### Repository layout

```
.github/workflows/ci.yml
drizzle/                     # migrations (drizzle-kit 1.0 folder-per-migration format)
src/
  app/                       # Next.js App Router: layout.tsx, page.tsx, globals.css
  db/
    schema.ts                # empty in M0 apart from what drizzle-kit needs
    client.ts                # postgres.js + Drizzle client, created on first use
  imports/
    scryfall.ts              # stubs: print "not implemented yet", exit 1
    prices.ts
    stock.ts
  lib/
    env.ts                   # zod schema for environment variables
test/
  db.ts                      # test-database helper: PGlite locally, real Postgres in CI
  *.test.ts
.env.example
.nvmrc                       # 24
drizzle.config.ts
eslint.config.mjs
.prettierrc.json / .prettierignore
next.config.ts
tsconfig.json
vitest.config.ts
package.json / package-lock.json
```

Shared logic goes in `src/lib` so a later split into workspaces is mechanical.

### Versions

Pin exact versions in `package.json`, with no `^` or `~`. Commit `package-lock.json`. Use the versions current at build time, within these constraints:

- `next` 16.4.x, `react` / `react-dom` 19.x, with `eslint-config-next` matching `next`
- `typescript` 6.0.x (6.0.3 is the newest that typescript-eslint accepts)
- `drizzle-orm` and `drizzle-kit` at exactly `1.0.0-rc.5`
- `postgres` (postgres.js) 3.x, `zod` 4.x, `vitest` 5.x, `prettier` 3.x
- `@electric-sql/pglite` and `@electric-sql/pglite-postgis` as devDependencies only. Never import them from `src/`.
- `eslint` 10. It installs with three "overriding peer dependency" warnings, because `eslint-plugin-react`, `eslint-plugin-import` and `eslint-plugin-jsx-a11y` haven't widened their peer ranges yet (vercel/next.js#99628). Next.js 16.4 supports ESLint 10, and a probe confirmed the React hooks, Next.js, accessibility and TypeScript rules all fire. ESLint 9 was the planned fallback, but npm now marks it unsupported, so it was rejected. Needs no `--legacy-peer-deps` or `overrides`.
- Install scripts: `esbuild` and `unrs-resolver` work without their postinstall scripts, so `package.json` `allowScripts` records both as denied, and no dependency runs an install script.
- `"engines": { "node": ">=24 <25" }` and `.nvmrc` containing `24`

### `package.json` scripts

| Script | Does |
| --- | --- |
| `dev` | `next dev` |
| `build` | `next build`. Must not need `DATABASE_URL`. |
| `start` | `next start` |
| `lint` | `eslint . --max-warnings 0` and `prettier --check .` (ESLint CLI directly; `next lint` no longer exists). Markdown is left out of Prettier so doc diffs show only real changes. |
| `format` | `prettier --write .` |
| `typecheck` | `next typegen && tsc --noEmit` (the bundled Next.js docs' CI recipe: generates `next-env.d.ts` and route types first) |
| `test` | `vitest run` |
| `db:generate` | `drizzle-kit generate` |
| `db:migrate` | `drizzle-kit migrate` (needs `DATABASE_URL`) |
| `import:scryfall`, `import:prices`, `import:stock` | Run the matching stub in `src/imports/` with `tsx`. Each prints `not implemented yet` and exits 1. |

### Web app

- Next.js App Router under `src/app`, with TypeScript strict mode on.
- One page at `/` showing text only: the name "Local Cardboard" and a line saying it's coming soon. No card images and no prices, so the Scryfall and MTGJSON credit rules don't apply yet.
- One plain `globals.css`. No Tailwind or any other styling framework.
- The page never touches the database. `npm run dev` and `npm run build` work without `DATABASE_URL`.
- `next.config.ts` sets `agentRules: false`. Otherwise `next dev` writes an `AGENTS.md` telling agents to read the version-matched docs in `node_modules/next/dist/docs/`. That instruction lives in CLAUDE.md instead, keeping one instructions file.

### Database

- `drizzle.config.ts` reads `DATABASE_URL`, with schema at `src/db/schema.ts` and migrations in `drizzle/`.
- **First migration:** a custom migration (`drizzle-kit generate --custom`; drizzle-kit can't generate extension statements) containing:
  ```sql
  CREATE EXTENSION IF NOT EXISTS postgis;
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  ```
  It adds no tables.
- `src/db/client.ts` exports a function that builds the postgres.js + Drizzle client the first time it is called. Importing the module must not connect or read the environment.

### Configuration

- `src/lib/env.ts` defines a zod schema. In M0 the only variable is `DATABASE_URL` (required, a `postgres://` or `postgresql://` URL).
- Validation runs when database code or an import job first needs the variable, not when the web app starts. A missing or invalid variable stops the process with a message naming it, e.g. `DATABASE_URL is missing`.
- `.env.example` lists every variable with a fake value and a one-line comment. `.gitignore` covers `.env`, `.env.*` and `!.env.example`, plus `node_modules/`, `.next/` and `coverage/`.
- `.claude/settings.json` already denies reading `.env` and `.env.local`. Leave it unchanged.

### Tests

- `test/db.ts` returns a Drizzle database for tests:
  - With `DATABASE_URL` set (CI): postgres.js against that database, after migrations have run.
  - Without it (this machine): an in-process PGlite with the PostGIS and `pg_trgm` extensions loaded and the `drizzle/` migrations applied.
- Smoke tests, all of which must pass on both backends:
  1. `postgis` and `pg_trgm` are installed (`pg_extension`).
  2. A PostGIS distance query works: `ST_DWithin` on `geography` returns a known nearby point and leaves out a known far one. Use two real Tulsa-area coordinates.
  3. `pg_trgm` fuzzy matching works: `similarity('lightning blot', 'lightning bolt')` exceeds a threshold.
  4. The environment check stops with a clear message when `DATABASE_URL` is missing.
- Tests that need postgres.js-only features (`COPY`) are tagged to run only when `DATABASE_URL` is set. M0 has none, but the helper supports it.

### CI

One file, `.github/workflows/ci.yml`, with **one job**. The old attempt at this project used about 11,500 Actions minutes in October 2026, around $48 billed. That came from many jobs per push, a 13–17-minute test suite, Docker image builds and several sessions pushing at once. Every rule below exists to stop that happening again.

- **Triggers:** `pull_request` (types `opened`, `synchronize`, `reopened`, `ready_for_review`) and `push` to `main`. The job is skipped while a PR is a draft. No `schedule`.
- **Work-in-progress:** push to the branch with no PR, or open the PR as a draft. CI runs only once the PR is ready.
- **No workflow-level path filter.** A required check that a filter skips waits forever, which would block docs-only PRs. Instead, an early step diffs against the base, and if only `**/*.md` or `docs/**` changed, every later step is skipped and the job passes.
- `concurrency`: one group per workflow and ref, with `cancel-in-progress: true`.
- `runs-on: ubuntu-latest`, no matrix, `timeout-minutes: 10`, `permissions: contents: read`.
- **Service:** `postgis/postgis:18-3.6` with a health check. `DATABASE_URL` points at it with throwaway credentials, defined only in the workflow.
- **Steps:** checkout → `actions/setup-node` (Node from `.nvmrc`, npm cache) → `npm ci` → `npm run lint` → `npm run typecheck` → `npm run db:migrate` → `npm test` → restore `.next/cache` → `npm run build`.
- **Target:** about 5 minutes per run.
- **Never add without asking Ronny first:** more workflows or jobs, scheduled runs, Docker builds, scanners, or review bots. Each request comes with an estimated monthly cost.

### Documentation changes

- **CLAUDE.md:** replace the Commands section with the real commands and what each needs (for example, `db:migrate` needs `DATABASE_URL`, and local tests use PGlite automatically). Add one line under Conventions: read library and framework docs through the Context7 tools, and use web search only for what Context7 doesn't cover (requested by Ronny on Oct 27, 2026). Change nothing else.
- **README.md:** one short paragraph saying what Local Cardboard is, plus links to CLAUDE.md and `docs/architecture.md`.
- **docs/architecture.md §8:** add these rows, dated Oct 27, 2026, all with status Accepted:

  | # | Decision |
  | --- | --- |
  | 11 | One npm package at the repo root (`src/app`, `src/db`, `src/imports`, `src/lib`); split into workspaces when an iOS app starts |
  | 12 | postgres.js as the Postgres driver under Drizzle (built-in `COPY` for bulk imports) |
  | 13 | ESLint (Next.js config) + Prettier for lint and formatting |
  | 14 | Vitest for tests; Playwright deferred to the first UI milestone |
  | 15 | Node 24 LTS pinned everywhere |
  | 16 | TypeScript 6.0.x until typescript-eslint supports TS 7 |
  | 17 | Drizzle 1.0 RC, pinned exactly (`1.0.0-rc.5`); move to 1.0 final when released |
  | 18 | PostgreSQL 18 + PostGIS 3.6 everywhere; server on Ubuntu 26.04 LTS |
  | 19 | Database tests run locally on PGlite; CI runs them against real Postgres + PostGIS and is the source of truth |
  | 20 | Config only from environment variables, `.env.example` committed, validated when first used |
  | 21 | CI: one workflow and one job with cost guardrails, required on `main`, Actions budget $0 with stop usage |
  | 22 | Dependabot security alerts and security-update PRs only; no routine version-update PRs |

- **docs/architecture.md §9:** add three open questions:
  - Styling approach (e.g. Tailwind or plain CSS): decide in the first UI milestone, once Paper designs exist.
  - Move to TypeScript 7: once typescript-eslint supports it (expected with TS 7.1).
  - Move to Drizzle 1.0 final: once released, in its own small PR.
- Update the "Last updated" field. Change nothing else in architecture.md.

## Done when

- [ ] `npm ci`, `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass on this machine, with tests on PGlite.
- [ ] The CI job is green on the PR against real Postgres 18 + PostGIS 3.6.
- [ ] `npm run dev` serves the coming-soon page with no `DATABASE_URL` set.
- [ ] `npm run import:scryfall` prints `not implemented yet` and exits 1, and so do the other two import scripts.
- [ ] A CI run takes about 5 minutes or less.
- [ ] CLAUDE.md, README.md and `docs/architecture.md` are updated as above.
- [ ] The PR body includes Ronny's after-merge checklist below.

## Ronny's after-merge checklist

About five minutes total, all in GitHub's web UI. The PR repeats these steps in detail.

1. **Make the check required:** repo Settings → Branches (or Rules) → `main` → require status checks → select the CI job.
2. **Cap Actions spending** (once the included minutes reset, about Nov 1, 2026): profile → Settings → Billing and licensing → Budgets → Actions budget of **$0** with **stop usage** on.
3. **Turn on Dependabot:** repo Settings → Advanced Security (or Code security) → turn on **Dependabot alerts** and **Dependabot security updates**.

## Follow-ups (not in M0)

- Move to TypeScript 7 once typescript-eslint supports it.
- Move `drizzle-orm` and `drizzle-kit` to 1.0 final once released.
- Choose a styling approach in the first UI milestone.
- Add Playwright browser tests in the first UI milestone.

## Notes for later milestones

- **Server OS:** create the Vultr server with **Ubuntu 26.04 LTS x64**, not Vultr's pre-selected Ubuntu 26.10 (a short-term release supported only until about July 2027). 26.04 ships postgresql-18 and PostGIS 3.6.2 in its standard packages, matching CI. The server-setup milestone confirms this.
- **Cloudflare as of Oct 27, 2026:**
  - The coming-soon page is a Cloudflare Worker/Pages custom domain on the apex, so it doesn't appear in the DNS export.
  - `www` redirects to the apex through a Redirect Rule, which uses the placeholder record `192.0.2.1`.
  - CAA allows `letsencrypt.org` only.
  - The Google Workspace email records (MX, SPF, DKIM, DMARC) must be kept.
  - Nothing points at the destroyed Vultr servers.
  - M0 changes none of this. Review the Cloudflare setup left by the previous attempt in the deploy milestone.
- **Server address:** once the real server exists, treat its IP as semi-private. Cloudflare hides it. It may be shared in conversation, but never committed to the repo.
