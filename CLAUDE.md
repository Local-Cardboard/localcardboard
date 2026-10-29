# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop. Pilot: Tulsa.

Read `docs/architecture.md` before any design or data-model work. It holds the decisions, the trade-offs, and the open questions. Do not re-decide anything listed in its decision log without asking.

## Stack

- TypeScript, Next.js (React), PostgreSQL + PostGIS, Drizzle
- npm is the package manager (commit `package-lock.json`; no pnpm, yarn or bun)
- One Vultr server in Dallas runs the site, database and nightly imports; Cloudflare in front
- Data: Scryfall bulk files (cards, images linked directly), MTGJSON (prices), shop stock via agreed routes only

## Commands

Run with `npm run <name>`. Node 24 (`.nvmrc`); install with `npm ci`.

- `dev`: local dev server. Needs no database.
- `build`: production build (runs in GitHub Actions, not on the server). Needs no database.
- `test`: Vitest. Database tests use real Postgres when `DATABASE_URL` is set (CI) and an in-process PGlite with PostGIS and `pg_trgm` otherwise (this machine). CI is the source of truth; gate postgres.js-only tests (e.g. `COPY`) on `hasRealPostgres` from `test/db.ts`.
- `lint`: ESLint (no warnings allowed), then `prettier --check`. `format` rewrites with Prettier. Markdown is not Prettier-formatted.
- `typecheck`: `next typegen` (generates `next-env.d.ts` and route types, both git-ignored) then `tsc --noEmit`
- `db:generate`: Drizzle migration from `src/db/schema.ts` into `drizzle/`. Extensions and other hand-written SQL go in `drizzle-kit generate --custom --name <name>`. drizzle-kit leaves NOT NULL off a generated column it adds or changes, so follow such a migration with a custom one that restores it; `test/schema.test.ts` names each column and its `SET NOT NULL` line.
- `db:migrate`: apply migrations. Needs `DATABASE_URL`.
- `import:scryfall`: loads Scryfall's cards, sets and symbols. Needs `DATABASE_URL`. `-- --check` runs everything except the database (no `DATABASE_URL` needed); `-- --force` loads a card file that isn't newer; `-- --allow-missing` lets one run past the safety brake after a person has checked the removals.
- `import:prices`: loads TCGplayer's prices from MTGJSON onto printings. Needs `DATABASE_URL`. `-- --check` runs everything except the database; `-- --force` loads when MTGJSON's date isn't newer; `-- --allow-missing` lets one run past the safety brake after a person has checked the drop.
- `import:stock`: nightly stock import (a stub until M4; it exits 1).
- `import:shops`: validates `data/shops.json` and loads it into the database. Run by hand after the file changes. Needs `DATABASE_URL`.

Settings come from environment variables; `.env.example` lists them. Dependency versions are pinned exactly.

Before opening a PR, run `npm run lint`, `npm run typecheck` and `npm test`. CI runs on ready (non-draft) PRs and pushes to `main`: lint, typecheck, migrate, test and build against Postgres 18 + PostGIS 3.6 in one job. Push work in progress without a PR, or as a draft, so it costs no CI minutes.

## Workflow

- One milestone per branch. Open a PR; Ronny reviews and approves before merge. Never merge or push to main yourself.
- Before starting a milestone, state in one paragraph what it covers and what it does not.
- Prefer small diffs. If a change touches more than one container (web, database, imports), say so up front.
- GitHub Actions runs tests, builds and deploys. Do not run production builds on the server.
- Keep CI to one workflow and one job. Ask Ronny before adding workflows, jobs, scheduled runs, Docker builds or bots: an earlier attempt at this project spent about $48 of Actions minutes in a month.
- Update `docs/architecture.md` in the same PR whenever a decision changes.

## Hard rules

- Never scrape TCGplayer, Shopify or any storefront. Stock comes only through routes a shop agreed to.
- Never crop, alter, blur or watermark Scryfall images; keep artist and copyright visible.
- Every Scryfall request sends an accurate User-Agent and Accept header and respects rate limits.
- No player accounts and no paywall on card data.
- Wherever prices appear, credit MTGJSON and TCGplayer (MTGJSON's condition for use; assets at https://mtgjson.com/brand-assets/).
- Secrets (shop API keys, database URL) live in environment variables on the server, never in the repo.
- All inventory routes write to the single stock table and match to an exact Scryfall printing.

## Conventions

- Plain SQL-shaped queries through Drizzle; no Prisma.
- Keep Postgres closed to the internet; the app and imports connect locally.
- Commands for the server are bash.
- Read library and framework docs through the Context7 tools, Scryfall's API docs included (`/websites/scryfall_api`); use web search only for what Context7 doesn't cover. Confirm Scryfall's rules, numbers and dates on scryfall.com itself with curl, sending our User-Agent and an Accept header: scryfall.com refuses WebFetch.
- Next.js: before writing Next.js code, read the relevant guide in `node_modules/next/dist/docs/`. It ships with the installed version, so it beats Context7 and memory; this Next.js has breaking changes from older versions. (`next.config.ts` sets `agentRules: false` so `next dev` doesn't write an `AGENTS.md` saying the same thing.)

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `healingpro/localcardboard`, via the `gh` wrapper. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root. Decisions live in the decision log, `docs/architecture.md` §8, in place of `docs/adr/`: record new ones there as numbered rows. See `docs/agents/domain.md`.

### Running skills

`grill-with-docs`, `implement`, `improve-codebase-architecture`, `to-spec`, `to-tickets`, `handoff`, `retro` and the other user-only `mattpocock-skills` start only when Ronny types them. At each phase boundary, give him the exact command to type next, with what goes after it on the same line (the scope, or his answers), and say whether to continue, compact or start a fresh session.
