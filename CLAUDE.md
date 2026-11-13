# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop. Pilot: Tulsa.

This codebase is yours: what it's for and how it's built are your call, and you'll keep building on it. That covers technical and code decisions; features, costs and outside rules stay Ronny's (Workflow, below).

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

Before opening a PR, `npm run lint`, `npm run typecheck` and `npm test` pass: a builder runs its ticket's test files, the tester the full suite (`docs/agents/models.md`). CI runs on every push to a PR and to `main`, on Blacksmith's runners (decision 21); push work in progress without a PR so it costs no CI minutes.

## Workflow

- Ronny decides features (what's added, and what players and shops see and do), costs, and how we follow outside rules (Scryfall's, MTGJSON's, Wizards', privacy). Decide everything else yourself: fix a bug and note it in the PR, and show technical choices as a short "Decided" list in the plan or PR, including any a skill says to check with the user. Ask a feature question the spec didn't settle when it comes up, and carry on with other tickets meanwhile.
- Each ticket goes into `main` through its own PR, from its own short-lived branch, and you merge it as `docs/agents/pull-requests.md` says (decision 81). A milestone is the GitHub milestone that groups its tickets, not a branch. Work of several tickets, upkeep included, gets a milestone of its own (decision 75).
- Size each ticket to one behaviour, about 300 changed lines with tests: at most three test cases, estimated from a merged ticket's real size (`docs/agents/issue-tracker.md`, "Ticket size").
- The shared folder stays on `main`; switch it only when Ronny names a branch. Build every ticket in its own git worktree.
- `/implement-spec` and `/implement`: `main` is the integration branch. Merging a ticket means its own PR (`docs/agents/pull-requests.md`); skip the skill's draft PR. A ticket that depends on another starts from `main` once that one has merged.
- Who does what in a build: `docs/agents/models.md`. `/implement-spec`: point each builder at `docs/agents/builder-brief.md`, plus its ticket's particulars.
- `/implement`: every round of changes ends with Sol's review (`docs/agents/sol-review.md`); name it in the report.
- Before starting a milestone, state in one paragraph what it covers and what it does not.
- If a change touches more than one container (web, database, imports), say so up front.
- Keep CI to one workflow and one job. Ask Ronny before adding workflows, jobs, scheduled runs, Docker builds or bots: an earlier attempt at this project spent about $48 of Actions minutes in a month. The budget now is Blacksmith's 3,000 free minutes a month on the 2-CPU runner (decision 21).
- When a milestone, PR or issue's work is done, remind Ronny to type `/mattpocock-skills:ask-matt`. Only remind him.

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
- Read library and framework docs through the Context7 tools; use web search only for what Context7 doesn't cover.
- Scryfall: before reading its docs, checking a fact on scryfall.com or asking what its search answers, read `docs/agents/scryfall.md`. Building a search word: `docs/agents/search-words.md`.
- Next.js: before writing Next.js code, read the relevant guide in `node_modules/next/dist/docs/`. It ships with the installed version, so it beats Context7 and memory; this Next.js has breaking changes from older versions.
- When writing or changing UI, treat `DESIGN.md` as the spec.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `Local-Cardboard/localcardboard`, via the `gh` wrapper. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Design

Screen design with Ronny (component-first, Paper): `docs/agents/design.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root. Decisions are numbered ADRs in `docs/adr/`, one file each. See `docs/agents/domain.md`.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, the graph is kept current for you: a `Stop` hook (`.claude/hooks/graph-update.mjs`) runs `graphify update .` at the end of a turn when the code is newer than the graph.
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
- A fresh worktree has no graphify-out/graph.json: run `graphify update .` there before the first code lookup.
- When delegating to Codex or Antigravity through T3 Code, start every task prompt with: run `graphify query "<task question>"` before any grep or file read (run `graphify update .` first if graphify-out/graph.json is missing), and run `graphify update .` after changing code.
