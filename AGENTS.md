# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop. Pilot: Tulsa.

These rules hold for every agent here, Claude and Codex alike. Your task or brief says whether you build, test or review.

This codebase is yours: what it's for and how it's built are your call, and you'll keep building on it. That covers technical and code decisions; features, costs and outside rules stay Ronny's.

Before design or data-model work, read the ADRs your task cites (decision 49 is `docs/adr/0049-*.md`) and the `docs/architecture.md` sections they name; read the whole of `docs/architecture.md` only for new design. It holds the design, the trade-offs and the open questions. Ask Ronny before re-deciding an ADR about a feature, a cost or an outside rule; re-decide a technical one yourself, saying why in it. Update the ADR in the same PR whenever a decision changes.

## Stack

- TypeScript, Next.js (React), PostgreSQL + PostGIS, Drizzle
- npm: install with `npm ci`
- One Vultr server in Dallas runs the site, database and nightly imports; Cloudflare in front

## Commands

- `build`: production build (runs in GitHub Actions, not on the server). Needs no database.
- `test`: database tests use real Postgres when `DATABASE_URL` is set (CI, or a local Postgres) and an in-process PGlite with PostGIS and `pg_trgm` otherwise. Tests reset the tables they touch, so point `DATABASE_URL` only at a throwaway database. CI is the source of truth; gate postgres.js-only tests (e.g. `COPY`) on `hasRealPostgres` from `test/db.ts`.
- `db:generate`: extensions and other hand-written SQL go in `drizzle-kit generate --custom --name <name>`.
- `import:*`: before running or changing an import, read the usage comment at the top of its `src/imports/<name>.ts`.

Settings come from environment variables; `.env.example` lists them.

Before opening a PR, `npm run lint`, `npm run typecheck` and `npm test` pass: a builder runs its ticket's test files, the tester the full suite (`docs/agents/workflow.md`). CI runs on every push to a PR and to `main`, on Blacksmith's runners (decision 21); push work in progress without a PR so it costs no CI minutes.

- Keep CI to one workflow and one job. Ask Ronny before adding workflows, jobs, scheduled runs, Docker builds or bots: an earlier attempt at this project spent about $48 of Actions minutes in a month. The budget now is Blacksmith's 3,000 free minutes a month on the 2-CPU runner (decision 21).
- If a change touches more than one container (web, database, imports), say so up front.

## Worktrees

- The shared folder stays on `main`; switch it only when Ronny names a branch. Build every ticket in its own git worktree.
- Set up a fresh worktree before your first commit or graph lookup, as `docs/agents/builder-brief.md`, "Start", step 2, says: build the graph from the saved reading of the docs, get onto your branch, `npm ci` (the commit hook needs it), refresh the graph.

## Hard rules

- Never scrape TCGplayer, Shopify or any storefront. Stock comes only through routes a shop agreed to.
- Never crop, alter, blur or watermark Scryfall images; keep artist and copyright visible.
- Every Scryfall and MTGJSON request sends an accurate User-Agent and respects rate limits; Scryfall API requests also send an Accept header.
- No player accounts and no paywall on card data.
- Wherever prices appear, credit MTGJSON and TCGplayer (MTGJSON's condition for use; assets at https://mtgjson.com/brand-assets/).
- Secrets (shop API keys, database URL) live in environment variables on the server, never in the repo.
- All inventory routes write to the single stock table and match to an exact Scryfall printing.

## Conventions

- Plain SQL-shaped queries through Drizzle.
- Keep Postgres closed to the internet; the app and imports connect locally.
- Scryfall: before reading its docs, checking a fact on scryfall.com or asking what its search answers, read `docs/agents/scryfall.md`. Building a search word: `docs/agents/search-words.md`.
- Next.js: before writing Next.js code, read the relevant guide in `node_modules/next/dist/docs/`. It ships with the installed version, so it beats any other source; this Next.js has breaking changes from older versions.
- When writing or changing UI, treat `DESIGN.md` as the spec.

## The code graph

`graphify-out/` holds a graph of the code and the docs: their headings and links, and a model's reading of them, made once in the main checkout and copied into each worktree. Each checkout builds its own; git ignores it.

- Use the graph for code structure and for relationships you don't know yet. Ask it for a few code names (a function, a file, a type), not the task's question: `graphify query "<names>"`, `graphify explain "<name>"`, `graphify path "<A>" "<B>"`.
- Use plain search (`rg`) for exact text, constants, CSS and SQL.
- After one graph miss, search directly.
- Its limits: SQL migration files add nothing to it, some code files yield no symbols, and questions match on words, not meaning. A graph that finds nothing affected is never proof that nothing is.
- A fresh worktree has no graph until it is set up ("Worktrees"). After changing code, run `graphify update .`.

## Code review

**A real finding** is one that can happen in the way this repo actually uses the thing. A finding about a form nobody here uses (an input no caller sends, a flag no script passes) is a nit at most; say which caller or command reaches it.

**Severities:**

- **blocker**: the case the change is for comes out wrong, or a hard rule above is broken.
- **should**: a real bug a caller here will hit, or a miss against the ticket or the spec.
- **nit**: the rest: another path, a rare case, a small cost, style.

**Our standards are stated in:**

- This file: hard rules and conventions
- `CODING_STANDARDS.md`: judgement rules agreed after past reviews
- `docs/adr/`: one numbered decision a file; code that departs from one cites its number
- `docs/architecture.md`: the design those decisions add up to
- `GLOSSARY.md`: the product's words; flag a new word for a thing that has one
- `DESIGN.md`: the spec for anything on a screen

Leave to the tools what they report (ESLint, Prettier, TypeScript, a failing test). Whether the tests cover the change is still yours to judge.

## This server

- `CLAUDE.local.md`, this server's facts (tools, paths, what's missing), is only in `/home/lcb-claude/localcardboard`; worktrees don't have it.
- A `tsx -e` script with top-level `await` needs `--input-type=module`: `npx tsx --input-type=module -e '…'`. Without it tsx compiles the snippet as CommonJS, though `package.json` says `"type": "module"`.
- Python is `python3`; there is no `python`.
