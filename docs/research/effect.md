# Effect, the TypeScript library: research for whether, where and how to adopt it

Checked on 2026-11-14, about 00:45–01:40 Chicago time, by two researchers working apart on the same brief (Claude Opus 5.5 and GPT-6 Astra), then merged by Claude the same night. Where the two disagreed, the merger read the source again; "Where the two researchers differed" lists each point and how it was settled. Read against: the blog post Ronny linked (dated May 11, 2026, by Maxwell Brown), fetched raw with `curl`; effect.website's v4 docs pages, fetched raw as Markdown (the site serves `<page>.md`); the [`Effect-TS/effect`][repo] repository on `main` at commit `f18320b2b8` (2026-11-13) and at tag `effect@4.1.4`, read with `gh`; [`Effect-TS/skills`][skills] at `155c50c911`; GitHub issues and releases; npm registry metadata (`npm view`); the Next.js 16.4.3 docs and Drizzle 1.0.0-rc.5 type declarations installed in our `node_modules`; and our code at `e51b388`. One Context7 query was used, only to confirm that the docs are silent on a point. Nothing was installed, signed up for or configured. Nothing here is a decision.

**Since then:** the same day, Ronny read the summary and chose not to adopt Effect or run the §6 trial for now. Worth another look when Effect's `http` and `sql` modules leave "unstable", when we move to TypeScript 7 (which unlocks Effect's checker), or when the web client needs a real rewrite anyway.

## Summary for Ronny

**What Effect is.** Effect is a large add-on library for TypeScript (the language our site is written in). It changes how a piece of code describes itself: instead of a function that "does something and maybe crashes", an Effect function says, in a form the compiler checks, what it returns, every way it can fail, and what it needs to run (a database, a web client, the clock). It also ships ready-made parts for things we wrote by hand: retrying a request with growing waits, spacing requests to respect a site's rate limit, cleaning up a temporary folder even when something fails. Its own site says the core takes "most developers a few focused days" to learn. It is a different style of writing code, not a drop-in helper.

**What the blog post says.** It isn't about Effect's features. It is advice for getting coding agents (Claude, Codex) to write good code against any library: copy the library's whole source code into our repository, in a folder like `repos/effect`, using a git feature called a _subtree_ (another project's files kept inside ours as an ordinary folder), then tell the agents in `AGENTS.md` to read it as reference and never edit it. "The trade-off" section is two short paragraphs: the project gets bigger and someone has to keep the copy up to date; "It's not free", but in the authors' opinion the better agent output is "well worth it". The post gives no measurements, only the team's experience.

**Four findings that matter most.**

1. **Effect has since shipped a simpler version of the blog's trick.** Effect 4 came out on October 1. Its npm package (what `npm install` downloads) now carries its own readable source code and a guide written for agents. Effect's official agent skill, published after the blog post, tells agents to read that guide inside `node_modules`, with no copy of the repository. Copying the repo into ours would also collide with our tools: the type checker, linter and formatter would each try to check Effect's 2,160 code files unless told not to, Graphify would read its 201 Markdown files (paid model reading), and every worktree would carry about 56 MB more, roughly eight times our own tracked files.
2. **Effect 4 is six weeks old, and the parts we'd most want are marked "unstable".** Version 4 is a long-term support release (at least three years of fixes), but that promise covers the "stable" parts. The web client, the database toolkit and some data-checking extras are labelled unstable, meaning they may change incompatibly in an ordinary update. The core (running code, retries, settings, services) is stable. There have been 13 releases since 4.0.
3. **The database is the expensive place to use it.** Drizzle (the library we use to talk to Postgres) does ship its own bridge to Effect 4, and our version has it. But the bridge runs on Effect's own Postgres driver, not on `postgres.js`, the driver we chose. Switching would touch every import, the search engine and the bulk-loading code, and Effect's driver needs extra setup for PostGIS (our map data type). Effect's docs have no page about Next.js (the framework the site runs on).
4. **Most of our modules have little to gain.** The safety brake, the opening-hours code and the search reader are small, self-contained calculations; Effect would add ceremony there and nothing else. The one clear fit is the web client (`src/lib/http-client.ts`), the code that fetches from Scryfall and MTGJSON with retries, waits and rate limits. The import runner is a distant second.

**Recommendation (ours, not a decision).** Don't copy Effect's repository into ours, and don't adopt Effect across the codebase now. If you want to find out whether it pays off, the smallest real test is one ticket: rewrite the inside of the web client with Effect while keeping exactly the same outside, so nothing else changes and the existing tests prove it still behaves. Then judge it on whether the code got clearer, whether the builder and reviewer agents got it right without much correction, and whether its error messages are easier to act on. Backing out is restoring one file.

**Yours to decide:** whether to spend one ticket on that trial. Both researchers reached the same recommendation independently.

## 1. The blog post

Source: [The One Weird Git Trick That Makes Coding Agents More Effect-ive][blog], dated and last updated May 11, 2026, byline Maxwell Brown. Read raw, in full.

### The technique, step by step

1. **Premise.** "One of the most common questions we get on the Effect team in the era of AI-assisted coding is how to get coding agents to write good, idiomatic Effect code. Our answer is always the same: give your agent real library code to learn from."
2. **Why source over docs or `node_modules`.** Web search gives "isolated code snippets without the surrounding structure … token inefficient and leads to highly fragmented context." Documentation "usually explains what an API or library does but not how it is actually used across a codebase." And: "relying on code in node_modules usually isn't enough. The code is often compiled or flattened … Even if a particular library does publish their uncompiled source, most coding agents are deoptimized from exploring node_modules or other gitignore directories in the first place."
3. **Subtree, not submodule.** Submodules "require explicit initialization when cloning", add "a layer of indirection", and need `.gitmodules`. A subtree "behaves like any other directory in your project."
4. **Add it:** `git subtree add --prefix=repos/effect https://github.com/Effect-TS/effect.git main --squash`. `--squash` collapses the external history "into a single commit".
5. **Update it:** the same with `git subtree pull`; "Each update shows up as a single commit."
6. **Editor:** exclude `repos/**` from VS Code search, file watching and auto-imports.
7. **Tell the agent**, in `AGENTS.md`: use vendored repos "as read-only reference material", "Prefer examples and patterns from the vendored source code over generated guesses or web search results", "Do not edit files under @repos/ unless explicitly asked", "Do not import from @repos/". For Effect v4, "explicitly tell the agent to always read @repos/effect/LLMS.md before writing any Effect code."
8. **Pattern files:** ask the agent to read, say, `Schema` in the vendored repo and write `agent-patterns/effect-schema.md`. "The resulting file does not need to be exhaustive."

### What it claims, and its evidence

The claim is better agent output with external dependencies. **No evidence is given**: no benchmark, comparison, numbers or before-and-after output. The support is the team's stated experience and reasoning about how agents read code.

### "The Trade-Off" (quoted in full)

> Vendoring repositories does increase the size of your project, and you take on a bit of responsibility for keeping them up to date. It's not free.
>
> But the payoff in terms of improved output quality from your coding agents when using external dependencies is, in our opinion, well worth it. Especially in an era where humans are doing less and less of the actual hands-on coding ourselves.

It names two costs (size, upkeep) and none of the tool collisions in the table below.

### Superseded in part by Effect's own later guidance

- The `effect` package's [`package.json`][effect-pkg] publishes `"files": ["src/**/*.ts", "dist/**/*.js", …, "AGENTS.md", "CLAUDE.md", "THIRD_PARTY_NOTICES.md", "ai-docs/**/*"]`. Its build script [`copy-ai-docs.mjs`][copy-ai-docs] copies the repo's `LLMS.md` to each package's `AGENTS.md` and `CLAUDE.md`. So the installed package carries the uncompiled TypeScript source and the agent guide.
- Effect's official skill, [`skills/effect-ts/SKILL.md`][skill-effect-ts] (repo last pushed 2026-10-09), says to add to AGENTS.md / CLAUDE.md: "Before writing any Effect code, first read `node_modules/effect/AGENTS.md` **completely**, and follow the links in the file when required. If you need to learn more about particular Effect apis and concepts that the guide doesn't cover, search through the source code in `node_modules/effect/src`."
- Issue [#5801][i5801] ("Feature request: official Claude Skill for Effect-ts") was answered on 2026-07-30 by maintainer tim-smart: "We have a skills repo here: https://github.com/Effect-TS/skills".

So Effect's team now points agents at `node_modules`, which the blog said "usually isn't enough". The blog's remaining objection is that agents avoid gitignored folders; the skill answers it by naming the exact path. (Inference: ripgrep skips gitignored folders by default, but an agent told the path reads it directly.)

### What setting the blog's version up here would involve

| Our tool | What a committed `repos/effect/` would do | Source |
| --- | --- | --- |
| Size | Effect's `main` tree is 3,182 files, 56 MB; our tracked files total 6.9 MB, 676 files. Every worktree checks out its own copy. `--squash` shrinks history, not the files. | GitHub tree API; `git ls-files` |
| TypeScript | `tsconfig.json` includes `**/*.ts` and excludes only `node_modules` and `.claude/worktrees`: Effect's 2,160 `.ts` files would be type-checked unless `repos` is excluded. An import from it would pull a file back in. | [`tsconfig.json`][tsconfig] |
| ESLint, Prettier | `eslint .` and `prettier --check .` have no `repos/` ignore; `lint-staged` would run on a subtree pull's staged files. | [`package.json`][pkg], [`.prettierignore`][prettierignore] |
| Vitest | `include: ["test/**/*.test.ts"]`: unaffected. | [`vitest.config.ts`][vitest] |
| Graphify | A committed subtree isn't gitignored, so its code and its 201 Markdown files (10.9 MB) would enter the graph and the paid docs reading unless `.graphifyignore` excludes `repos/`. | [`docs/agents/code-graph.md`][code-graph], [Graphify note][graphify-note] |
| CI | `actions/checkout` with `fetch-depth: 0` brings the subtree with every run. Every change runs the full job, a subtree pull included. | [`ci.yml`][ci] |
| Claude and Codex | Both read `AGENTS.md`, so one section there reaches both. | [`CLAUDE.md`][claude-md], [`AGENTS.md`][agents-md] |

The package route (Effect's skill) touches none of these: `node_modules` is already ignored by every tool above.

Two cautions that apply to either route:

- **Match the reference to the installed version.** The blog's command tracks `main`; a subtree should be pinned to the release we install. An agent reading v3 examples (`Effect.Service`, `catchAll`) while compiling v4 (`Context.Service`, renamed error combinators) is a concrete failure ([MIGRATION.md][migration]). The package route gets this for free.
- **Upstream's guide is not our rules.** `LLMS.md` says "All validation and domain modeling in Effect is done with `Schema`" and "use the `DateTime` module instead of `Date`". Any `AGENTS.md` line pointing at it should say it is library reference, below our own instructions, so it doesn't license an unplanned Zod rewrite.

## 2. Effect itself, as of today

### Versions and status

- **npm dist-tags** (`npm view effect dist-tags`): `latest: 4.1.4`, `prev: 3.22.4`, `rc: 4.0.0-rc.118`, `beta: 4.0.0-beta.107`. `4.0.0` was published **2026-10-01**, `4.1.0` 2026-10-29, `4.1.4` 2026-11-11. Thirteen stable 4.x versions in six weeks. [4.0.0's release][release4]: "Effect 4.0 is the first stable release of Effect v4."
- **The rewrite is done and merged.** The v4 work lived in [`Effect-TS/effect-smol`][smol], whose README now says "Effect V4 Has Moved". (That README calls the repository archived; GitHub's API reports `archived: false`.) The [README][readme]: "The Effect v3 source code is available on the `v3` branch". Issue [#5801][i5801]: "Effect v3 is now under a feature freeze". No v5 tag or pre-release was found.
- **LTS** ([README][readme]): "Effect 4.x is a long-term support (LTS) release" with "At least three years of support, including bug and security fixes". Then: "Stable APIs reserve breaking changes for major releases. APIs marked unstable may change in minor releases, and experimental APIs may change in patch releases."
- **What is unstable** ([MIGRATION.md][migration]): "Modules in packages other than `effect` are currently `@stability unstable`." "Unstable modules include: `ai`, `cli`, `cluster`, `devtools`, `eventlog`, `http`, `http-api`, `jsonschema`, `observability`, `persistence`, `process`, `reactivity`, `rpc`, `schema`, `socket`, `sql`, `workflow`, `workers`. Moving these modules does not stabilize their APIs."
- **Checked in the source:** `Effect.ts`, `Layer.ts`, `Context.ts`, `Config.ts`, `Schedule.ts`, `ManagedRuntime.ts`, `Redacted.ts` are `stable`. `http/HttpClient.ts`, `sql/SqlClient.ts` and `@effect/sql-pg`'s `PgClient.ts` are `unstable`. The core `Schema.ts` is mixed, counted on `main`: 464 `stable` tags, 191 `unstable`, 48 `experimental`. The `schema` in MIGRATION.md's list is the `effect/schema/*` folder (`Model`, the compilers), not the core `Schema` module.
- **Breaking changes do arrive in minor and patch releases of unstable parts.** [CHANGELOG][changelog] 4.1.0 has three entries marked breaking (`effect/Crypto`, `McpServer`, custom `FileSystem`); 4.1.4, a patch, has one for generated OpenRouter schemas, and also carries fixes to `TestClock` and finalizer cleanup.

### Licence

MIT, for `effect`, `effect-smol` and `tsgo`.

### Packages for what we use (v4, all at 4.1.4)

| Need | Package | Notes |
| --- | --- | --- |
| Core, Schema, HttpClient, SQL core, CLI, Config | `effect` | No dependencies and no install script. Since v4, `@effect/platform`, `@effect/sql` and others are merged into it. |
| Node services | `@effect/platform-node` | Depends on `undici ^8.12.4`; Node `>=22.19.0`. |
| Postgres | `@effect/sql-pg` | "backed by the native wire protocol client" ([`PgClient.ts`][pgclient]); no dependency on `pg` or `postgres.js`. |
| PGlite (our local tests) | `@effect/sql-pglite` | Depends on `@electric-sql/pglite ^0.5.15`; we pin `0.5.12`. |
| Drizzle | none from Effect; **`drizzle-orm/effect-postgres`, shipped by Drizzle** | See §3. |
| Vitest helpers | `@effect/vitest` | Peers `effect ^4.1.4`, `vitest >=5.0.0 <6.0.0`. |
| React state | `@effect/atom-react` | Peers `react >=19.0.0 <20.0.0`; not something we'd use. |

### Runtime requirements

- [README][readme]: "TypeScript 5.9 or newer. TypeScript 7 is recommended …", "Node.js 22.19 or newer is the general minimum", "the `strict` flag must be enabled". The [installation page][install] says instead "Node.js 18 or newer". We run Node 24 and TypeScript 6.0.3 with `strict: true`, which meets both.
- Schema: "(Optional) The `exactOptionalPropertyTypes` flag" ([Schema introduction][schema-intro]); without it, "there will be a mismatch between the types and the runtime behavior". We don't set it.

### Bundle size, when it reaches the browser

- [MIGRATION.md][migration]: "A minimal Effect program bundles to 7.1 kB (minified + gzipped)." The older [myths page][myths], which the website's source places under v3, says "Effect's minimum cost is about 25k of gzipped code". Treat 7.1 kB as v4's claim for a minimal program.
- No first-party figure for a realistic program. A server-only trial should add nothing to browser chunks; that needs a build inspection, because `schedule.ts` and the search helpers are meant to run in the browser too.

### When not to use it, incremental adoption, learning curve

- **When not to use it:** the docs are silent (the v4 guide index, a Context7 query, and the website repo's code search).
- **Incremental adoption:** [Why Effect?][why]: "You don't have to use all aspects of Effect at once … However, as more and more of your codebase is using Effect, you will probably find yourself wanting to utilize more of the ecosystem!" The mechanism is `ManagedRuntime` ([LLMS.md][llms]): "`ManagedRuntime` bridges Effect programs with non-Effect code." Going the other way, `Effect.tryPromise` wraps Promise code.
- **Learning curve:** [Onboarding][onboarding]: "Following this spine takes most developers a few focused days." The myths page suggests starting with 10–20 functions and not wrapping elementary code.

### What Effect provides for coding agents

- **`LLMS.md`**, shipped as `AGENTS.md` and `CLAUDE.md` in every package, plus `ai-docs/` runnable examples. It is prescriptive ("Prefer `Effect.gen` …", "**NEVER** write your own helper functions like `isRecord`").
- **Agent skills** ([`Effect-TS/skills`][skills]): `effect-ts` and `effect-v3-to-v4`.
- **Markdown docs pages.** No `llms.txt`: `/llms.txt`, `/llms-full.txt`, `/docs/llms.txt` and `/docs/v4/llms.txt` all return 404.
- **Context7** lists `/effect-ts/effect`, `/websites/effect_website_v4` and `/effect-ts/website`.
- **The Effect checker** ([Devtools][devtools]): `@effect/tsgo`, "a build of TypeScript-Go … with the Effect diagnostics layer built in". It catches "Floating Effects" (created but never run), "Layer requirement leaks" and version conflicts, and reports them as ordinary TypeScript errors that agents can read. It "requires a native TypeScript 7 installation" and asks for `"prepare": "effect-tsgo patch"`. We run TypeScript 6.0.3, [architecture.md][arch]'s open questions defer TypeScript 7 until typescript-eslint supports it, and our `prepare` script already runs `simple-git-hooks`. The older `@effect/language-service` exists for earlier TypeScript; its fit with v4 on TypeScript 6 was not established.
- **An MCP server _library_** (`effect/ai` `McpServer`) for building MCP servers. Neither researcher found a hosted Effect docs MCP server.

## 3. Fit with our stack

From [`package.json`][pkg]: `next 16.4.3`, `react 19.3.1`, `drizzle-orm 1.0.0-rc.5`, `postgres 3.4.9`, `zod 4.6.7`, `vitest 5.0.5`, `typescript 6.0.3`, Node `>=24 <25`. "Supports" means a declared version range, not a test run.

| Ours | Effect integration | State | Supports our version? |
| --- | --- | --- | --- |
| Next.js 16 (App Router) | None. The pattern is `ManagedRuntime` | n/a | n/a; see issues below |
| Drizzle 1.0 rc | `drizzle-orm/effect-postgres` and `effect-pglite`, shipped by Drizzle | Drizzle is itself an rc | **Yes**, but only on `@effect/sql-pg` |
| postgres.js | none; `@effect/sql-pg` is its own driver | unstable | would replace it |
| PGlite 0.5.12 | `@effect/sql-pglite` | unstable | wants `^0.5.15` |
| Zod 4 | none; Effect Schema is the alternative | Schema core mostly stable | n/a |
| Vitest 5 | `@effect/vitest` | unstable | **Yes** (`>=5 <6`) |
| TypeScript 6 | core needs ≥5.9 | | **Yes**; the checker needs TS 7 |
| Node 24 | `@effect/platform-node` | unstable | **Yes** |

### Effect Schema and Zod

- Effect's position (LLMS.md): "All validation and domain modeling in Effect is done with `Schema`." Effect's schema-taking functions (HttpClient body decoding, SQL models, Config) take an Effect Schema, so Effect with Zod means two validation libraries where those are used.
- Interop: `Schema.toStandardSchemaV1` exposes an Effect schema through Standard Schema ([standard-schema][std-schema]). Nothing first-party turns a Zod schema into an Effect one; the route is wrapping a Zod parse in `Effect.try`.
- Effect's own benchmark ([SCHEMA.md][schema-md], microseconds per operation): parsing valid data 5.03 against Zod 4.6.2's 7.01; invalid data 7.48 against 19.31; a typed codec decode 0.106 against Zod's 0.043. "Results vary between machines".
- Our Zod use: nine files in `src/lib` (`scryfall/shapes.ts` alone is 327 lines), all through `parseOrThrow`/`describeProblem` in [`parse.ts`][parse], which depends on Zod's `issues` shape. The shapes use loose objects, refinements and transforms; `scryfall/printings.ts` keeps the ids of malformed records and skips a few odd ones rather than failing. A swap would need fixture-by-fixture comparison of defaults, kept extra properties and error text.

### Effect SQL and Drizzle

- **The old bridge is gone.** `@effect/sql-drizzle` (npm `latest` 0.51.0) peers `effect ^3.22.0` and `drizzle-orm >=0.43.1 <0.50`. Effect's own [migration annotation][drizzle-migration]: "The package was removed; import PgDrizzle from drizzle-orm/effect-postgres" and "Use Drizzle's Effect 4 integration; it returns EffectPgDatabase and requires PgClient."
- **Our Drizzle has the new one.** `node_modules/drizzle-orm/` contains `effect-postgres`, `effect-pglite`, `effect-core` and `effect-schema`; its `package.json` lists `effect >=4.0.0` and `@effect/sql-pg >=4.0.0` as optional peers. `effect-postgres/driver.d.ts` declares `makeWithDefaults` returning an `Effect` that requires `PgClient`, imported from `@effect/sql-pg/PgClient`.
- **So the cost is the driver, not the bridge.** `PgClient` is Effect's own Postgres client, which would replace `postgres.js` ([decision 151][adr151]). Our [`client.ts`][dbclient] builds postgres.js clients; [`staging.ts`][staging] uses one connection for temporary tables and streaming COPY ([decision 35][adr35]); stock writes use transactions and row locks; the search engine sets statement timeouts. All of that would move to a driver marked unstable.
- **PostGIS on Effect's driver.** Its [README][pg-readme] says columns "of a binary user-defined type such as a composite, a PostGIS geometry, or a pgvector `vector`" fail to decode by default: "Register a codec for these types, or cast the column to `text` in the query." Issue [#8743][i8743] (interval columns not decoded in 4.0.0, since closed) shows its early edges. COPY support was not checked.
- **Alongside Drizzle, no integration is needed:** wrap Drizzle's promises in `Effect.tryPromise` and keep postgres.js.

### Effect inside Next.js

- No first-party docs. The general pattern is the [Hono example][hono-example]: one module-level `ManagedRuntime.make(layer)`, then `await runtime.runPromise(...)` in each handler; "The same bridge pattern works for Express, Fastify, Koa, and other frameworks."
- [Runtime docs][runtime]: "If the build fails, the runtime keeps the failure. Every later run fails with the same error, and the runtime never rebuilds the layer." A failed first database connection would therefore break a long-lived Next.js process until restarted.
- GitHub issues, all closed:
  - [#5706][i5706] (Effect 3.19.2, Next 16.0.1, `cacheComponents: true`): any effect in a server component fails with Next's "used `Date.now()` before accessing …" error. Maintainer: "It's standard JS, nothing we can do about it". We don't set `cacheComponents` ([`next.config.ts`][nextconfig]). Whether v4 still does this was not checked.
  - [#4922][i4922]: `FetchHttpClient` responses aren't cached by Next's patched `fetch`. Closed as not planned: "Wrapping `fetch` in `Effect.tryPromise` … is the recommended workaround".
  - [#6648][i6648] (v4 beta): importing `@effect/platform-node/NodeHttpClient` loads `undici`, which "breaks Node's built-in `globalThis.fetch` for the whole process" for some POSTs. Closed as completed 2026-09-04; what fixed it was not established.
- What Next.js's own docs (16.4.3, in `node_modules/next/dist/docs/`) imply for a bridge. This is our analysis, not a first-party recipe:
  - **Server Components:** await a server-only function that runs the Effect and returns plain data. "the props of the Client Components must be serializable" (`use-client.md`), so no Effect value, service or Schema class instance crosses to the client.
  - **Server actions:** "Server Function return values are serialized and sent to the client" (`use-server.md`); map expected failures to plain results.
  - **`redirect()` throws** `NEXT_REDIRECT` (`redirect.md`). Call it outside any broad Effect error wrapper, or a redirect becomes a reported failure.
  - **Route handlers:** `runPromise` takes an `AbortSignal`, but wrapping a database Promise that ignores cancellation doesn't stop its SQL; keep Postgres's statement timeout. The unstable `HttpEffect.toWebHandlerWith` runs "uninterruptibly by default" ([source][http-effect]).
- Our app doesn't query the database from `src/app` yet, so there is no page data code to convert today.

## 4. Fit with our modules

Deep-module vocabulary (the `codebase-design` skill): a module is _deep_ when a small interface hides a lot of behaviour; a _seam_ is where behaviour can be swapped without editing callers. Scope words: small is one module behind its interface; medium is several files and their tests; large changes callers or types across an area.

### `src/lib/http-client.ts` (173 lines): the best fit

Today `createHttpClient(options)` returns `{ getJson, getText, download }`, a small interface over a lot: User-Agent and Accept on every request ([decision 36][adr36]); retries with doubling backoff for 5xx and network errors; `Retry-After` honoured up to 60 s and the run stopped beyond that; a 30 s floor after a 429 and a stop on a second 429 in a run ([decision 139][adr139]); per-host spacing; downloads checked by size or SHA-256 and retried; `withDownloadFolder`'s always-clean temp folder. Its seams are injected `fetch` and `sleep`.

Nov 27, 2026: the per-host spacing is now the machine's turns for every Scryfall host, one request a second from all processes together, in `src/lib/http-client/scryfall-pace.ts` (decision 139).

What Effect offers for it:

- `Schedule` for backoff, `Effect.acquireRelease`/`Scope` for the temp folder, tagged errors, `TestClock` for tests without real waits (all stable).
- `HttpClient.retryTransient`: "A `Retry-After` header on a transient response … sets the minimum delay before the next attempt." (unstable)
- `HttpClient.withRateLimiter` (unstable). Its source warns: "Automatic HTTP `429` retries are unlimited unless `times` is specified." Decision 139 forbids that; `times` would have to be set.

Simpler: the hand-written retry loop and `retryAfterMs`. Safer: "gave up", "429 twice" and "HTTP 4xx" would be distinct in the type instead of in message text. Stays ours: the 60 s cap, the 30 s floor, the run-wide second-429 stop, the size/SHA check. A generic retry policy must not reset that run-wide state, and download-integrity retries are a separate loop from HTTP retries today. More complicated: the interface becomes `Effect<…>` unless kept behind the Promise facade. Scope: small outside, medium inside.

### `src/db/import-run.ts` (188 lines) and `src/imports/command.ts` (126): a possible second

`runImport` is already deep: find → maybe skip → stage → read → save in one transaction with the run row → on failure log what was read → always drop staging. It returns failures as values (`RunOutcome`). Effect would model the `finally` as a scope and the `instanceof BrakeError` check as a tagged error. Two things it would make explicit: `dropStaging(...).catch(() => {})` swallows a cleanup failure, and logging a failure can itself reject. Both are policy questions an ordinary refactor could settle too. Cost: every `ImportSource` (`scryfall/import.ts`, `mtgjson/import.ts`, `tag-import.ts`, `shop-import.ts`) follows if the source interface returns Effects; the transaction stays a wrapped Drizzle promise. Tag files share staging names and run in sequence, so Effect's easy concurrency is not automatically safe here. Scope: medium to large.

### Where it would only add ceremony

- **`safety-brake.ts`, `odd-records.ts`, `error-message.ts`:** pure, synchronous, no I/O. A malformed row in `odd-records.ts` is a successful skip, not a failure.
- **`schedule.ts`:** shop opening hours, not a retry scheduler. It takes a `Date`, handles time zones and overnight hours, and runs in the browser; Effect's `DateTime` would add Effect to the browser bundle.
- **`env.ts`** (17 lines): `Config` plus `Redacted` (stable) fits `DATABASE_URL`, but the file reads lazily on purpose so the build works without a database; eager validation at startup would break that.
- **`parse.ts` and the Zod shapes:** a large mechanical rewrite with no behaviour gained (§3).
- **`shop-import.ts`:** its captured mutable `entries` could be tidied by an ordinary refactor; Effect isn't needed for it.
- **`src/lib/search/` and `src/db/search/`** (about 1,750 and 4,600 lines): a synchronous parser and SQL builder with its own `Read<T>` result type ([`read.ts`][read]). Effect's `Result` replacing `Read<T>` is renaming. The SQL is Drizzle `sql` templates.
- **`src/db/` generally:** Drizzle and postgres.js stay (§3). `src/imports/stock.ts` says "not implemented yet"; future shop adapters could share Effect transport code, but adopting a library authorizes no shop route.

### Deeper modules, or wider interfaces?

Our reading (inference, not from a source). Effect's services and layers add seams: any service can be swapped in tests without editing callers ("Services wired through the type system, trivial to swap in tests", [onboarding][onboarding]). We already have seams where we need them: `fetch`/`sleep` injection in the HTTP client, PGlite against Postgres behind `ImportDb.stageRows`. Errors and requirements in the type make an interface more honest and also wider: a signature like `Effect<…, TransportError | SqlError | ParseError, Http | FileSystem | Db>` exposes more than a Promise of our `RunOutcome`, unless callers can act on those distinctions. Used inside a module, with a Promise or a narrow result exported, Effect can deepen it. Used throughout, it widens every signature, and Effect's own guidance leans that way ("Prefer using services to encapsulate behaviour over other approaches", LLMS.md). A service per file, or a wrapper that only forwards a call, earns no depth.

## 5. Costs and risks

- **Lock-in.** Effect code calls Effect code; other code reaches it through `run*`/`ManagedRuntime`. Behind a Promise interface, backing out is restoring one file. Spread across modules, it is rewriting them. The v3→v4 migration guide shows how much a major version changes (services, runtime, errors, Schema, imports).
- **Version churn.** Unstable modules change in minor releases, and v4 has had 13 releases in six weeks. We pin exact versions, so updates are deliberate, but each needs its changelog read.
- **Errors.** Effect separates expected failures, defects (bugs) and interruption. A throw inside ordinary code doesn't become a useful typed error by running in a generator; throwing APIs must be adapted with `try`/`tryPromise`. Our `errorMessage` and `instanceof BrakeError` handling would need checking at the bridge.
- **Stack traces.** LLMS.md: "Pass a string to `Effect.fn`, which will improve stack traces and also attach a tracing span". What a plain Node log of an Effect failure looks like was not verified.
- **Cancellation is cooperative.** Effect interrupts its own fibers and passes `AbortSignal`s to adapted APIs; it can't stop a synchronous loop or a Promise that ignores the signal.
- **Tests.** `@effect/vitest` gives `it.effect` with `TestClock` ([README][effect-vitest]). Our tests already inject `sleep`, so "no real waiting" is not new value. Tests through a Promise interface keep working unchanged.
- **How well agents write Effect.** No first-party source measures it. The blog starts from this being the team's most common question; issue #5801's opener calls the learning curve steep; Effect ships `LLMS.md`, skills and the checker to correct agents. The compiler can check declared errors and requirements; it can't tell whether our 429 policy is right, and agents can still widen errors to `unknown` or catch a defect away.
- **The checker is blocked for now** (TypeScript 7, §2). Without it, nothing flags a floating effect.
- **Install size.** `effect@4.1.4` unpacked: 58,073,105 bytes, 3,058 files (npm), against `zod@4.6.7` 6.1 MB and `drizzle-orm@1.0.0-rc.5` 17.8 MB. `@effect/vitest` 0.3 MB; `@effect/platform-node` 0.7 MB plus `undici`. CI time: not measured.
- **Our machine (no gcc/make, no Docker).** `effect` has no dependencies and no install script; nothing compiles. `@effect/tsgo` ships per-platform binaries as optional dependencies (inferred from the package layout; not installed).

## 6. A sensible first step

Both researchers proposed the same one.

1. One ticket: rewrite the inside of `src/lib/http-client.ts` with Effect 4.1.4, **keeping `createHttpClient`, its three operations and its injected `fetch`/`sleep` unchanged**, so no caller changes and `test/scryfall-client.test.ts` is the proof. Start with stable modules (Effect, Schedule, Scope, tagged errors) over our existing `fetch`; `effect/http`'s `HttpClient` is the bigger test but puts unstable APIs under our rate-limit rules. Leave download hashing and streaming as ordinary code.
2. Add `effect`, exact-pinned; `@effect/vitest` only if new tests use it.
3. Agent guidance: one `AGENTS.md` line per Effect's skill (read `node_modules/effect/AGENTS.md` before writing Effect code; search `node_modules/effect/src`), saying it ranks below our own rules. No subtree.

What to measure:

| Measure | A useful result |
| --- | --- |
| Behaviour | Existing client and import tests pass untouched: headers, run-wide 429 state, wait limits, permanent failures, checksum retries. |
| Interface depth | No production caller changes; no `Effect`, layer or low-level error type leaks into another module. |
| Agent work | First-pass type and test failures, review findings about Effect idiom, whether the reviewer caught a floating effect without the checker. One trial is an impression, not a benchmark. |
| Diagnostics | The emitted message for a 429 stop, a bad download and an I/O failure names the cause without reading runtime internals. |
| Cost | `npm ci` and CI job time before and after, against the ~5-minute target; no Effect in browser chunks. |
| Exit | Removing it restores one file and one dependency. |

If it only swaps readable loops for more concepts, stop there. If it helps, the next candidate is the import runner, still keeping Drizzle, Zod and postgres.js.

## Recommendation (ours)

- Don't vendor Effect's repository. Effect's own skill now does the job through the installed package; the subtree needs ignores in TypeScript, ESLint, Prettier and Graphify, adds about 56 MB to each worktree, and runs full CI on every update.
- Don't adopt Effect broadly now: v4 is six weeks old, the modules we'd use most (HTTP, SQL) are unstable, the database route means changing driver, there is no Next.js guidance, and the checker that catches the commonest mistake needs a TypeScript major we've deferred.
- If Ronny wants to find out, run the §6 trial. It is where Effect replaces the most hand-written logic, it is server-only, and it can be undone in one PR.

## Where the two researchers differed

Each point was checked again by the merger on 2026-11-14.

| Point | Opus | Astra | Settled as |
| --- | --- | --- | --- |
| Drizzle and Effect 4 | "No bridge for v4" | Drizzle 1.0 rc ships `drizzle-orm/effect-postgres` | **Astra.** The folder and optional peers are in our `node_modules`, and Effect's migration annotation names it. It still requires `@effect/sql-pg`, so Opus's conclusion (not on postgres.js) holds. |
| The package ships source and an agent guide; Effect's skill points at `node_modules` | Found | Missed; proposed a pinned subtree as a separate tooling proposal | **Opus.** Confirmed in `packages/effect/package.json` and `skills/effect-ts/SKILL.md`. |
| Subtree's size and file counts | Measured (56 MB, 2,160 `.ts`, 201 `.md`) | Not measured | Opus's figures, not re-measured. |
| `@effect/sql-drizzle` latest | 0.51.1 | 0.51.0 | **Astra.** `latest` is 0.51.0; 0.51.1 carries the `prev` tag. |
| Core `Schema` stability | Mixed tags, counted | "explicitly marks itself stable" | **Opus.** 464 stable, 191 unstable, 48 experimental tags. |
| PostGIS on `@effect/sql-pg` | Not checked | README says binary user-defined types need a codec or a text cast | **Astra.** Confirmed in the README. |
| `withRateLimiter` retries 429 without limit by default | Found | Missed | **Opus.** Confirmed in `HttpClient.ts`. |
| Next.js GitHub issues (#5706, #4922, #6648) | Found | Missed | Opus's; not re-read. |
| What Next.js's own docs require of a bridge (`redirect`, serializable props) | Missed | Found | Astra's; from the installed docs. |
| v3's 25 kB bundle figure against v4's 7.1 kB | Missed | Found | Astra's. |
| `runImport` swallows a cleanup failure | Missed | Found | Astra's; not re-read. |
| Context7 | Used once | Not available to it | Codex helpers have no Context7 here. |

## Not verified

- Any measurement of agent accuracy with Effect, with or without vendored source: none exists in first-party sources.
- Whether the blog's subtree advice still reflects the team's view after the skills repo; the post hasn't changed since May 11.
- No compatibility test was run. Node, TypeScript, React and Vitest fit are declared ranges only.
- What an Effect failure's stack trace looks like in plain Node logs.
- Whether Effect v4 still calls `Date.now()` on fiber start (#5706), and what fixed #6648.
- A realistic browser bundle size, `npm ci` time and CI time with `effect` added.
- Whether `@effect/sql-pg` supports COPY streaming, and whether `drizzle-orm/effect-pglite` works with our pinned PGlite 0.5.12 and PostGIS.
- Whether `@effect/tsgo` works beside Next.js's TypeScript plugin, and whether `@effect/language-service` covers v4 on TypeScript 6.
- That Effect has no hosted docs MCP server: inferred from its GitHub organisation's repositories and site.
- The Node minimum: the README says 22.19, the installation page 18.
- Graphify's exact ignore syntax for a subtree was not tried.
- Every paragraph marked inference or "our reading", including the Next.js bridge analysis and §4's depth judgment.

[blog]: https://effect.website/blog/the-one-weird-git-trick-that-makes-coding-agents-more-effect-ive
[repo]: https://github.com/Effect-TS/effect
[readme]: https://github.com/Effect-TS/effect/blob/f18320b2b8/README.md
[llms]: https://github.com/Effect-TS/effect/blob/f18320b2b8/LLMS.md
[migration]: https://github.com/Effect-TS/effect/blob/f18320b2b8/MIGRATION.md
[changelog]: https://github.com/Effect-TS/effect/blob/f18320b2b8/packages/effect/CHANGELOG.md
[schema-md]: https://github.com/Effect-TS/effect/blob/f18320b2b8/packages/effect/SCHEMA.md
[effect-pkg]: https://github.com/Effect-TS/effect/blob/f18320b2b8/packages/effect/package.json
[copy-ai-docs]: https://github.com/Effect-TS/effect/blob/f18320b2b8/scripts/copy-ai-docs.mjs
[pgclient]: https://github.com/Effect-TS/effect/blob/f18320b2b8/packages/sql/pg/src/PgClient.ts
[pg-readme]: https://github.com/Effect-TS/effect/blob/effect%404.1.4/packages/sql/pg/README.md
[http-effect]: https://github.com/Effect-TS/effect/blob/effect%404.1.4/packages/effect/src/http/HttpEffect.ts
[hono-example]: https://github.com/Effect-TS/effect/blob/f18320b2b8/ai-docs/src/04_integration/10_managed-runtime.ts
[drizzle-migration]: https://github.com/Effect-TS/effect/blob/main/migration/annotations/effect__sql-drizzle__Pg.yaml
[effect-vitest]: https://github.com/Effect-TS/effect/blob/main/packages/vitest/README.md
[release4]: https://github.com/Effect-TS/effect/releases/tag/effect%404.0.0
[smol]: https://github.com/Effect-TS/effect-smol
[skills]: https://github.com/Effect-TS/skills
[skill-effect-ts]: https://github.com/Effect-TS/skills/blob/155c50c911/skills/effect-ts/SKILL.md
[i5801]: https://github.com/Effect-TS/effect/issues/5801
[i5706]: https://github.com/Effect-TS/effect/issues/5706
[i4922]: https://github.com/Effect-TS/effect/issues/4922
[i6648]: https://github.com/Effect-TS/effect/issues/6648
[i8743]: https://github.com/Effect-TS/effect/issues/8743
[onboarding]: https://effect.website/docs/v4/onboarding
[why]: https://effect.website/docs/v4/getting-started/why-effect
[install]: https://effect.website/docs/v4/getting-started/installation
[devtools]: https://effect.website/docs/v4/getting-started/devtools
[runtime]: https://effect.website/docs/v4/runtime
[schema-intro]: https://effect.website/docs/v4/schema/introduction
[std-schema]: https://effect.website/docs/v4/schema/standard-schema
[myths]: https://effect.website/docs/additional-resources/myths/
[pkg]: ../../package.json
[tsconfig]: ../../tsconfig.json
[prettierignore]: https://github.com/Local-Cardboard/localcardboard/blob/e51b388/.prettierignore
[vitest]: ../../vitest.config.ts
[ci]: ../../.github/workflows/ci.yml
[nextconfig]: ../../next.config.ts
[claude-md]: ../../CLAUDE.md
[agents-md]: ../../AGENTS.md
[code-graph]: ../agents/code-graph.md
[graphify-note]: graphify.md
[parse]: ../../src/lib/parse.ts
[read]: ../../src/lib/search/read.ts
[staging]: ../../src/db/staging.ts
[dbclient]: ../../src/db/client.ts
[arch]: ../architecture.md
[adr151]: ../adr/0151-separate-postgres-clients.md
[adr35]: ../adr/0035-stream-into-copy-capped-memory.md
[adr36]: ../adr/0036-user-agent.md
[adr139]: ../adr/0139-one-scryfall-request-a-second-from-the-machine.md
