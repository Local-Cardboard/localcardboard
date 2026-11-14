# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop. Pilot: Tulsa.

These rules hold for every agent here, Claude and Codex alike. Your task or brief says whether you build, test or review.

This codebase is yours: what it's for and how it's built are your call, and you'll keep building on it. That covers technical and code decisions; features, costs and outside rules stay Ronny's.

## Stack

- TypeScript, Next.js (React), PostgreSQL + PostGIS, Drizzle
- npm: install with `npm ci`
- Production: one Vultr server in Dallas runs the site, database and nightly imports; Cloudflare in front

## Hard rules

- Never scrape TCGplayer, Shopify or any storefront. Stock comes only through routes a shop agreed to.
- Never crop, alter, blur or watermark Scryfall images; keep artist and copyright visible.
- Every Scryfall and MTGJSON request sends an accurate User-Agent and respects rate limits; Scryfall API requests also send an Accept header.
- No player accounts and no paywall on card data.
- Wherever prices appear, credit MTGJSON and TCGplayer (MTGJSON's condition for use; assets at https://mtgjson.com/brand-assets/).
- Secrets (shop API keys, database URL) live in environment variables on the server, never in the repo.
- All inventory routes write to the single stock table and match to an exact Scryfall printing.

## Every change

- The shared folder stays on `main`; switch it only when Ronny names a branch. Build every ticket in its own git worktree, set up before your first commit or graph lookup as `docs/agents/builder-brief.md`, "Start", step 2, says.
- Before a PR is marked ready, `npm run lint`, `npm run typecheck` and `npm test` pass: a builder runs its ticket's test files, the tester the full suite (`docs/agents/workflow.md`).
- After changing code, run `graphify update .`.
- Plain SQL-shaped queries through Drizzle.
- Keep Postgres closed to the internet; the app and imports connect locally.
- If a change touches more than one container (web, database, imports), say so up front.

## Read first

Each line names a kind of work and the file to read before starting it.

- **Design or data-model work:** the ADRs your task cites (decision 49 is `docs/adr/0049-*.md`) and the `docs/architecture.md` sections they name; the whole of `docs/architecture.md` only for new design. It holds the design, the trade-offs and the open questions. Ask Ronny before re-deciding an ADR about a feature, a cost or an outside rule; re-decide a technical one yourself, saying why in it. Update the ADR in the same PR whenever a decision changes.
- **Running or changing a test, a migration, an import, a one-off script or CI:** `docs/agents/commands.md`.
- **Finding where code lives or what depends on it:** `docs/agents/code-graph.md`.
- **Reviewing code:** `docs/agents/code-review.md`.
- **Scryfall** (its docs, a fact on scryfall.com, what its search answers): `docs/agents/scryfall.md`. Building a search word: `docs/agents/search-words.md`.
- **Next.js code:** the relevant guide in `node_modules/next/dist/docs/`. It ships with the installed version, so it beats any other source; this Next.js has breaking changes from older versions.
- **Writing or changing UI:** `DESIGN.md` is the spec.
- **This server's facts** (tools, paths, what's missing): `CLAUDE.local.md`, which is only in `/home/lcb-claude/localcardboard`; worktrees don't have it.
