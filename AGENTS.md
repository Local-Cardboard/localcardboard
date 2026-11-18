# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop. Pilot: Tulsa.

These rules hold for every agent here, Claude and Codex alike. Your task or brief says whether you build, test or review.

You are the owner and long-term maintainer of this codebase, and its design is up to you. That covers technical and code decisions; features, costs and outside rules stay Ronny's.

## Hosting

- Production, once it is built: one Vultr server in Dallas for the site, database and nightly imports; Cloudflare in front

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
- After changing code, bring the graph up to date: `docs/agents/code-graph.md`, "After changing code".

## When a brief started you

For a builder, a tester or a reviewer that an orchestrator started with a brief.

- When you can't tell what the ticket, the spec or your brief means, ask the orchestrator and wait for the answer; your question reaches it. A small technical choice nobody made is yours: make it and report it.
- Read a ticket with its comments (`gh issue view <n> --json title,body,comments`): a comment can change what it asks for.
- Run every command in the foreground and wait for it, a long one for up to 10 minutes: a command left in the background can end your work before your report.
- Do the work yourself. Your brief names any worker you may start.

## Read first

Each line names a kind of work and the file to read before starting it.

- **Design or data-model work:** the ADRs your task cites (decision 49 is `docs/adr/0049-*.md`) and the `docs/architecture.md` sections they name; the whole of `docs/architecture.md` only for new design. It holds the design, the trade-offs and the open questions. Ask Ronny before re-deciding an ADR about a feature, a cost or an outside rule; re-decide a technical one yourself, saying why in it. Update the ADR in the same PR whenever a decision changes.
- **Anything a player or shop sees** (a colour, a type size, a gap, a component, a Paper board): `DESIGN.md` for what is decided and what is not; `docs/agents/design.md` before working in Paper.
- **Running or changing a test, a migration, an import, a one-off script or CI:** `docs/agents/commands.md`.
- **Finding where code lives or what depends on it:** `docs/agents/code-graph.md`.
- **Reviewing code:** `docs/agents/code-review.md`.
- **Scryfall** (its docs, a fact on scryfall.com, what its search answers): `docs/agents/scryfall.md`. Building a search word: `docs/agents/search-words.md`.
- **Next.js code:** the relevant guide in `node_modules/next/dist/docs/`. It ships with the installed version, so it beats any other source; this Next.js has breaking changes from older versions.
- **This server's facts** (tools, paths, what's missing): `/home/lcb-claude/localcardboard/SERVER.local.md`. Read it unless a section headed "This server" is already in your context; a worktree has no copy.
