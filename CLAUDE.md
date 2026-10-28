# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop. Pilot: Tulsa. The repo holds docs only; no code yet.

Read `docs/architecture.md` before any design or data-model work. It holds the decisions, the trade-offs, and the open questions. Do not re-decide anything listed in its decision log without asking.

## Stack

- TypeScript, Next.js (React), PostgreSQL + PostGIS, Drizzle
- npm is the package manager (commit `package-lock.json`; no pnpm, yarn or bun)
- One Vultr server in Dallas runs the site, database and nightly imports; Cloudflare in front
- Data: Scryfall bulk files (cards, images linked directly), MTGJSON (prices), shop stock via agreed routes only

## Commands

The repo is empty. The first milestone scaffolds the project and replaces this section with the real commands.

Use these `package.json` script names, run with `npm run <name>`:

- `dev`: local dev server
- `build`: production build (runs in GitHub Actions, not on the server)
- `test`: unit and integration tests
- `lint`, `typecheck`: must pass before any PR
- `db:generate`, `db:migrate`: Drizzle migrations
- `import:scryfall`, `import:prices`, `import:stock`: nightly import jobs

Before opening a PR, run `npm run lint`, `npm run typecheck` and `npm test`.

## Workflow

- One milestone per branch. Open a PR; Ronny reviews and approves before merge. Never merge or push to main yourself.
- Before starting a milestone, state in one paragraph what it covers and what it does not.
- Prefer small diffs. If a change touches more than one container (web, database, imports), say so up front.
- GitHub Actions runs tests, builds and deploys. Do not run production builds on the server.
- Update `docs/architecture.md` in the same PR whenever a decision changes.

## Hard rules

- Never scrape TCGplayer, Shopify or any storefront. Stock comes only through routes a shop agreed to.
- Never crop, alter, blur or watermark Scryfall images; keep artist and copyright visible.
- Every Scryfall request sends an accurate User-Agent and Accept header and respects rate limits.
- No player accounts and no paywall on card data.
- Wherever prices appear, credit MTGJSON and TCGplayer (MTGJSON's condition for use; assets at https://mtgjson.com/brand-assets/).
- Secrets (shop API keys, database URL) live in environment variables on the server, never in the repo.
- All stock routes write to the single stock table and match to an exact Scryfall printing.

## Conventions

- Plain SQL-shaped queries through Drizzle; no Prisma.
- Keep Postgres closed to the internet; the app and imports connect locally.
- Commands for the server are bash.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `healingpro/localcardboard`, via the `gh` wrapper. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
