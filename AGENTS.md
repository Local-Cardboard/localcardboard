# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop. Pilot: Tulsa.

## Hosting

- Production, once it is built: one Vultr server in Dallas for the site, database and nightly imports; Cloudflare in front

## Hard rules

- Never scrape TCGplayer, Shopify or any storefront. Stock comes only through routes a shop agreed to.
- Never crop, alter, blur or watermark Scryfall images; keep artist and copyright visible.
- Every Scryfall and MTGJSON request goes through `createHttpClient` (`src/lib/http-client/index.ts`), which sends our User-Agent and an Accept header and respects rate limits.
- Every Scryfall request, from code or by hand, waits for the machine's turn in `src/lib/http-client/scryfall-pace.ts`: at most one a second from all processes together (decision 139). By hand, send it with `npm run scryfall:get` or `npm run scryfall:search` (`docs/agents/scryfall.md`), never curl.
- Every Moxfield request goes through `getMoxfieldDeck` (`src/lib/moxfield/deck.ts`), which keeps calls more than a second apart and stops after a refusal. The user-agent Moxfield issued us is a server secret in `MOXFIELD_USER_AGENT`, which only `src/lib/http-client/moxfield.ts` reads.
- Secrets (shop API keys, database URL) live in environment variables on the server, never in the repo.
- Never kill processes by name or pattern across the machine (`pkill`, `killall`, `kill $(pgrep …)`): other agents' runs share it. Kill only a pid you started, or a process whose working folder or arguments are inside your own worktree.

## Where facts live

- **The design, the data model and their trade-offs:** `docs/architecture.md`; each decision with its reasons is one file in `docs/adr/` (decision 49 is `docs/adr/0049-*.md`).
- **Anything a player or shop sees** (a colour, a type size, a gap, a component, a Paper board): `DESIGN.md` for what is decided and what is not; `docs/agents/design.md` for working in Paper. A three-vendor review with scores: the `council` skill (`.claude/skills/council/SKILL.md`).
- **The product's words** (player, shop, printing, stock line, and the words to avoid): `GLOSSARY.md`. Adding a term or recording a decision: `docs/agents/domain.md`.
- **What Ronny has told agents, and project state the repo doesn't record:** the shared memory in Mem0 (decision 146). Its plugin's hooks search it at a session's first prompt of 20 characters or more. Before the first edit in an area those memories don't cover, or when there are none, search it with `search_memories`. Keeping and correcting a fact, and where a ruled-out approach goes: `docs/agents/memory.md`.
- **What this thread did before a compaction, a handoff or a switch of provider:** T3's record of the thread. Read it with `t3_thread_read` before the next edit, as a handoff carries at most 64 KB and drops attachments, tool state and reasoning.
- **Installing dependencies, tests, migrations, imports, one-off scripts and CI:** `docs/agents/commands.md`.
- **Where code lives and what depends on it:** `docs/agents/code-graph.md`.
- **Scryfall** (its docs, a fact on scryfall.com, what its search answers): `docs/agents/scryfall.md`. Building a search word: `docs/agents/search-words.md`.
- **shadcn/ui** (components in `src/components/ui/`, shadcn's first, decision 89): add one with `npx shadcn add <name>`; its docs are on Context7 (`/shadcn-ui/ui`).
- **ui-sdk** (`@ui-sdk/react` components, for what shadcn doesn't ship): before using it, follow the `ui-sdk` skill if it is installed, and read `node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `node_modules/@ui-sdk/react/docs/core.md` by heading, and read `rendering.md` beside it.
- **Page code** (HTML, CSS, client-side JavaScript): look up Modern Web Guidance before writing it, through the `modern-web-guidance` skill (`.claude/skills/modern-web-guidance/SKILL.md`). shadcn, `DESIGN.md`, the transitions.dev skills and Emil Kowalski's skills (`choreograph`, `gestures`, `mobile-native` and the ones on how a thing looks, is used and performs) outrank a guide (decision 90).
- **Browser support** (decision 91): the site works in Safari 16.4, Chrome 111 and Firefox 128 and later. A feature that is Baseline Widely available is used freely. One that is only Newly available is an extra: the page still does its job without it. Nothing only one browser supports.
- **Next.js:** the guides in `node_modules/next/dist/docs/`. They ship with the installed version, which has breaking changes from older ones.
- **This server** (tools, paths, what's missing): `/home/lcb-claude/localcardboard/SERVER.local.md`. A worktree has no copy.
- **The shell guard** (what it stops in Claude's shell calls, and in Codex's and Antigravity's once it is installed for them, why, and what to do when it stops one): `docs/agents/agent-guard.md`.
- **Linear** (what deserves an issue, how to file and work one, and how a PR links it): `docs/agents/linear.md` (decision 150).

## Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| Server code's HTTP goes through `createHttpClient`, and Moxfield's through `getMoxfieldDeck`, the one caller of `src/lib/http-client/moxfield.ts`; only the two transports, that module and `src/lib/http-client/scryfall-transport.ts`, import Node's network modules | lint; `test/moxfield-fences.test.ts` |
| Every Scryfall request takes the machine's turn, at most one a second, and goes out once, through a transport that never sends it again by itself; a Scryfall address is written only in the modules that build its requests, code runs neither curl nor wget, only tests give `createHttpClient` a fake network, stand-in server or pace, and no test sends to Scryfall | `test/scryfall-pace.test.ts`; `test/scryfall-transport.test.ts`; `test/scryfall-fences.test.ts`; `test/refuse-scryfall.ts` in every test worker; `test/refuse-scryfall-lookups.ts` in every Node process a test starts; `src/lib/http-client/scryfall-refusal.ts` in each command a test runs; lint for the global `fetch` |
| An import's command line, connection and exit go through `runImportCommand` | lint |
| Staging tables and `COPY` live in `src/db/staging.ts` | lint |
| Migrated columns (types, defaults, `NOT NULL`, `STORAGE MAIN`, generated expressions), enums, indexes, constraints and `numeric` `CHECK` constraints refusing `'NaN'` match `src/db/schema.ts` | `test/schema.test.ts` |
| Search conditions never evaluate to SQL `NULL` (except `NEEDS_A_COPY` on unstocked printings) | `test/search-negation.test.ts` |
| Single-owner database tables (`import_run` -> `src/db/import-run.ts`, `card_price` -> `src/db/prices.ts`, `stock_line`, `stock_arrival` and `dropped_stock_line` -> `src/db/stock.ts`, `moxfield_pace` -> `src/lib/moxfield/pace.ts`) and `src/db/search/` filters (`isShown` -> `src/db/shown-printings.ts`, `countedShops` -> `src/db/shops.ts`) go through their owning module | lint |
| Imports follow decisions 33, 34, 35, 36, 39 and 46 (`docs/adr/`); code that departs from one cites it | reviewer; `test/version-bump.test.ts` for decision 36's version bump |
| Each import's usage comment names its script and every flag it takes | `test/import-command.test.ts` |
| That comment is accurate about what the import loads, when it runs and when each flag is used | reviewer |
| A `sql` template holds no call nested in another call, and no template literal joins a list built in place: name the piece as a const first. One call to a named helper may stay | lint |
| A claim that a failure (git, GitHub, file system, database) is harmless has a test making that call fail, as #346's turned-down finding lacked | reviewer |
| Code, tests, comments and `docs/agents` use `GLOSSARY.md`'s words | `test/glossary.test.ts`; reviewer for the words its `UNCHECKED` lists |
| A term settled with Ronny goes into `GLOSSARY.md`, and a decision with a real trade-off into `docs/adr/`, in the same PR (`docs/agents/domain.md`) | reviewer; `test/decision-references.test.ts` for an ADR's layout and citations; `test/doc-names.test.ts` for paths and code names in `AGENTS.md`, `DESIGN.md`, `docs/architecture.md`, `docs/agents/`, repo skills other than vendor ones and each accepted ADR's decision, and for `npm run` scripts in all of them but ADRs |
| A test file restores the environment variables, globals, spies and connections it changes, as files share their worker's modules (decision 93); a failure in a shuffled order is fixed in the file that leaked, never by a retry or a longer timeout | `test/worker-database-setup.ts` for env, argv, cwd, exitCode, added/deleted globals, spies on watched global/console/process members, and fake timers; Vitest's shuffled order, new each run; reviewer for connections and other module state |
| A full test run on this server is a bare `npm test`: it starts at most 6 workers, and fewer when other sessions hold Postgres connections, so they keep theirs. `--maxWorkers` replaces that count: pass one only to go lower | `vitest.config.ts` sizes a bare run (`test/local-postgres-workers.ts`); `test/worker-databases.ts` refuses a larger `--maxWorkers` |
| Tests never run on `localcardboard`, `lcb_verify` or an `lcb_verify_*` copy, as they reset the tables they touch | `test/test-database.ts` when a run starts; `test/db.ts` when a test connects |
| Nothing kills a process by name or pattern (`pkill`, `killall`, `kill $(pgrep …)`) or pauses one with `kill -STOP` | `test/process-kill-fence.test.ts` for repo code and scripts; the shell guard's rule K1 for Claude's shell calls, and for Codex's and Antigravity's once `npm run guard:install` registers it (`.claude/hooks/agent-guard.mjs`, decision 147) |
| A push stops before it leaves when a check its changed paths need fails | `src/tools/pre-push.ts`, the pre-push hook, which checks the formatting of the changed files, adds Oxlint when a TypeScript file, a JavaScript file or a lint setting changed, one under `docs/` included, and adds `next typegen`, the typecheck and both Knip passes when code (a file outside `docs/` that isn't Markdown) changed (its usage comment lists which); `test/pre-push.test.ts` fails when the hook leaves out a step of `package.json`'s `lint` on a TypeScript change or on a push it checks in full |
| CI considers both paths of a renamed file when choosing checks | `test/ci-change-detection.test.ts` |
| CI runs the search text prover whenever a file it loads changes | `test/ci-change-detection.test.ts` |
| A change reaches `main` only through a PR whose current head, up to date with current `main` (merged or rebased), has a green CI run (no merge queue, decision 21) | reviewer |
| Greptile reviews ready product-code PRs once at Plus within the [Decision 84 budget](docs/adr/0084-greptile-reviews-product-code-once-when-asked.md#december-review-procedure). Read the decision before requesting a review or handling a cap, silence, or a credit refusal. | reviewer |
| File side findings that meet the bar in `docs/agents/linear.md` (decision 150) as Linear issues in team LCB of the Local Cardboard workspace through the Linear connector, never as GitHub issues. Do not fix side findings in the same thread. If a thread has no Linear tools, list each finding in the finish report | reviewer |
