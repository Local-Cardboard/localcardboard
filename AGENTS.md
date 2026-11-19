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
- **Anything a player or shop sees** (a colour, a type size, a gap, a component, a Paper board): `DESIGN.md` for what is decided and what is not; `docs/agents/design.md` for working in Paper. Centring something by eye: the `optical-alignment` skill (`.claude/skills/optical-alignment/SKILL.md`). Which of Emil Kowalski's design skills to load for a design step: the `design-router` skill (`.claude/skills/design-router/SKILL.md`). A three-vendor review with scores: the `council` skill (`.claude/skills/council/SKILL.md`).
- **The product's words** (player, shop, printing, stock line, and the words to avoid): `GLOSSARY.md`. Adding a term or recording a decision: `docs/agents/domain.md`.
- **Installing dependencies, tests, migrations, imports, one-off scripts and CI:** `docs/agents/commands.md`.
- **Where code lives and what depends on it:** `docs/agents/code-graph.md`.
- **Scryfall** (its docs, a fact on scryfall.com, what its search answers): `docs/agents/scryfall.md`. Building a search word: `docs/agents/search-words.md`.
- **ui-sdk** (`@ui-sdk/react` components): before using it, follow the `ui-sdk` skill if it is installed, and read `node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `node_modules/@ui-sdk/react/docs/core.md` by heading, and read `rendering.md` beside it.
- **Next.js:** the guides in `node_modules/next/dist/docs/`. They ship with the installed version, which has breaking changes from older ones.
- **This server** (tools, paths, what's missing): `/home/lcb-claude/localcardboard/SERVER.local.md`. A worktree has no copy.

## Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| Server code's HTTP goes through `createHttpClient` | lint |
| An import's command line, connection and exit go through `runImportCommand` | lint |
| Staging tables and `COPY` live in `src/db/staging.ts` | lint |
| An import reuses `OddRecordList`, `parseOrThrow`, `runImport` and `safetyBrake` instead of its own | reviewer |
| Imports follow decisions 33, 34, 35, 36, 39 and 46 (`docs/adr/`); code that departs from one cites it | reviewer |
| Each import's usage comment names its script and every flag it takes | `test/import-command.test.ts` |
| That comment is accurate about what the import loads, when it runs and when each flag is used | reviewer |
| Name a piece before putting it in a query or template literal | lint for a call nested in a `sql` call or a list joined in place; reviewer for other inline building |
| A claim that a failure (git, GitHub, file system, database) is harmless has a test making that call fail, as #346's turned-down finding lacked | reviewer |
| Code, tests, comments and `docs/agents` use `GLOSSARY.md`'s words | `test/glossary.test.ts`; reviewer for the words its `UNCHECKED` lists |
| A term settled with Ronny goes into `GLOSSARY.md`, and a decision with a real trade-off into `docs/adr/`, in the same PR (`docs/agents/domain.md`) | reviewer; `test/decision-references.test.ts` for an ADR's layout and citations |
| Motion inspector code avoids the four mistakes in `src/dev/motion-inspector/README.md` | reviewer |
| Where a design skill the `design-router` names and `DESIGN.md` disagree, the skill wins and `DESIGN.md` changes to match | reviewer; every Paper builder and council reviewer loads the router |
| An icon beside a label is cropped to its drawing and its side padded one step less (`DESIGN.md`, "Icons") | `test/icon-balance.test.ts` for the check; `npm run icon:balance` on each Paper button, in the board audit (`docs/agents/design.md`) |
| A thing centred by eye follows Ronny's picks; a case with no rule is put to him, never guessed (the `optical-alignment` skill) | `test/optical-alignment.test.ts` and `npm run optical:align -- picks` for the picks against their rules; reviewer for the rest |
| CI considers both paths of a renamed file when choosing checks | `test/ci-change-detection.test.ts` |
| A PR that changes product code (`drizzle`, or `src` outside `src/dev` and `src/tools`) gets one Greptile review when it is ready: comment `@greptileai review this at plus` on it. Docs-only and dev-tooling PRs are not sent (decision 84) | reviewer |
