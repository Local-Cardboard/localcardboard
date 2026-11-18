# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop. Pilot: Tulsa.

## Hosting

- Production, once it is built: one Vultr server in Dallas for the site, database and nightly imports; Cloudflare in front

## Hard rules

- Never scrape TCGplayer, Shopify or any storefront. Stock comes only through routes a shop agreed to.
- Never crop, alter, blur or watermark Scryfall images; keep artist and copyright visible.
- Every Scryfall and MTGJSON request goes through `createHttpClient` (`src/lib/http-client.ts`), which sends our User-Agent and an Accept header and respects rate limits.
- Secrets (shop API keys, database URL) live in environment variables on the server, never in the repo.

## Where facts live

- **The design, the data model and their trade-offs:** `docs/architecture.md`; each decision with its reasons is one file in `docs/adr/` (decision 49 is `docs/adr/0049-*.md`).
- **Anything a player or shop sees** (a colour, a type size, a gap, a component, a Paper board): `DESIGN.md` for what is decided and what is not; `docs/agents/design.md` for working in Paper.
- **Tests, migrations, imports, one-off scripts and CI:** `docs/agents/commands.md`.
- **Where code lives and what depends on it:** `docs/agents/code-graph.md`.
- **Scryfall** (its docs, a fact on scryfall.com, what its search answers): `docs/agents/scryfall.md`. Building a search word: `docs/agents/search-words.md`.
- **Next.js:** the guides in `node_modules/next/dist/docs/`. They ship with the installed version, which has breaking changes from older ones.
- **This server** (tools, paths, what's missing): `/home/lcb-claude/localcardboard/SERVER.local.md`. A worktree has no copy.
