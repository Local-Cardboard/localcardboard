---
name: verify-search-fallback
description: "Model-check search publication and fallback. Use when changing import revisions or published_at, search_publication triggers, publish-search.ts, searchd/src/serve/, snapshot builds and stock updates, generation checks, cache or reloads, daemon-client.ts, daemon-connection.ts, daemon-search.ts, name suggestions or LCB_SEARCH_FALLBACK. Checks that each daemon answer uses one authorized snapshot, that no answer uses a snapshot older than one served at that path before the request, and that an import is dated only on its first confirmed publication."
---

# Verify the search daemon's snapshot handoff

An import can commit while a publisher builds a snapshot. If the publisher confirms revision 4 and the shop changes a price at revision 5, the next request must see pending work until a publisher confirms revision 5. Postgres can answer. With fallback off, the player gets an error. A request that already read the generation for revision 4 can still finish on that snapshot.

The Node client compiles a search against one snapshot's shops, rules and sets. Each of its one to four calls carries the generation of those tables. The daemon can swap files between calls. TLC, the TLA+ model checker, explores those swaps and the publication race in two bounded models.

A generation names a snapshot. It holds 32 random bytes from the operating system, written as 64 lowercase hex digits. Each `build` and `update-stock` mints a new one. Generations have no order. Only equality means anything. A byte copy of a file keeps its generation, which is right, because it holds the same data.

## What it proves

`SearchSnapshots.tla` checks three properties. Each holds in every snapshot config.

- **OneSnapshotPerAnswer.** A search the daemon answers used the tables and every reply of one snapshot. If it breaks, shop and rule numbers from one snapshot are read against another's data, so a player sees the wrong shop, a wrong stock line, or cards that don't match the search.
- **NoOlderThanServed.** Each reply a search the daemon answers uses comes from a snapshot no older than the newest one the daemon had served from that reply's file path when the search began. Writes have an order only within one path. A path's newest snapshot stays counted while the daemon serves another path, and across a restart. If it breaks, a player sees stock that a newer snapshot at the same path had already replaced.
- **GenerationNamesOneSnapshot.** Two snapshots with the same generation hold the same data, at any path, and even when a build can't read the old file. If it breaks, the daemon's stale-generation check lets a mixed search through, which breaks the first property.

`Publication.tla` checks seven more properties. [Decision 165](../../../docs/adr/0165-record-pending-search-changes-with-the-import.md) explains which changes need a full build and when an import counts as published.

- **AuthorizedPromotion.** A standby can take over publication only when the generation it reports matches both the saved generation and the installed file.
- **CompatibleStock.** A stock refresh needs matching generations in Postgres, on disk and on the daemon. No full change can be pending at the revision the publisher read.
- **ConfirmedReload.** The socket must confirm the candidate before the move and the installed file before the publisher can acknowledge it.
- **VerifiedRevision.** An acknowledgement uses the revision the publisher read and checks that the previous published revision still matches. An old publisher advancing the revision alone clears the generation.
- **FirstPublication.** Each import that changed search gets its date from the first verified publication covering it. A failure, a later revision outside the build or a replay must never give it a false date.
- **AuthorizedAnswer.** A request can use the daemon only with the generation it read while the published revision matched the latest revision. This applies to tables, search replies and direct name lookups.
- **FallbackPolicy.** A pending publication or a daemon failure before the deadline selects Postgres with normal fallback. With `LCB_SEARCH_FALLBACK=off` it raises `DaemonUnavailable`. The search and suggestion routes return 503.

Both models check `TypeOK` and that no state gets stuck. The HTTP status and headers are source checks. Test them against the [live site](../verify-localcardboard/features/search-daemon.md#check-a-pending-publication).

## Does your change touch it?

Run the check when your change touches any file in `code-facts.tsv`, or does any of these:

- changes how an import records a search change, how publication confirms a revision, or how either database trigger handles it
- adds a caller of `throughDaemon`, including a name lookup without tables
- changes how a snapshot is written, how its generation is minted, or how it is locked or renamed (`lcb-search build`, `lcb-search update-stock`, `Generation` in `format.rs`)
- changes `reload`, `serve`, or how the daemon loads `State.current` for a request
- adds a daemon call to `Query` in `daemon-search.ts`, or makes a call without the `send` that `withTables` passes in
- caches anything from the daemon on the Node side, or changes when `throughDaemon` falls back to Postgres.

The check does not cover which cards a search matches. `test/search-daemon.test.ts` compares the daemon's answers with Postgres for that.

## Run it

```sh
bash .agents/skills/verify-search-fallback/check.sh
```

The first run downloads Temurin JRE 21.0.5+11 and `tla2tools.jar` v1.7.4 into `~/.cache/lcb-verify-search-fallback`. It needs network access and no root. `check.sh` pins both checksums. To use your own Java 11 or later, set `JAVA` to its binary.

`check.sh` runs four configs. Separate runs keep the two-client cache check and the two-path writer check tractable.

| Config | What it explores | Distinct states |
| --- | --- | ---: |
| `SearchSnapshots.cfg` | Two searches share the tables cache while a build and a stock update write one path. | 37,516,821 |
| `Paths.cfg` | One search across installs, path changes, missing files and owner reloads. | 5,676,213 |
| `Mint.cfg` | Two builds and one stock update at two paths. No searches. | 716,937 |
| `Publication.cfg` | Two changes, two publication attempts, two readers and one request with either fallback setting. | 249,482 |

Allow several minutes on 16 threads. Use `LCB_VERIFY_CACHE` to choose another cache.

Read the code drift report before trusting TLC. The snippet check ignores whitespace. It cannot find an additional writer in a new file. Review new migrations and callers of `throughDaemon`, `searchPublication` and `recordSearchChange` since the sync commit. Full results are in `~/.cache/lcb-verify-search-fallback/last-tlc-<config>.out`. See the [coverage record](#coverage-record) for the sync point.

| Exit | Meaning |
| --- | --- |
| 0 | Every property holds, and every code fact matches the code. |
| 1 | TLC found a broken property or a stuck state. |
| 2 | Every property holds, but a code fact no longer matches. The pass may describe old code. |
| 3 | The check could not run. Read the message. |

## Read the result

Use the pstack `/statechart` skill to read each model. From the repository root, run `bash .agents/skills/verify-search-fallback/check.sh --chart <new-folder>`. Choose a new directory outside the checkout. The command copies both models, their configs and views, and prints the Java and TLC paths.

| Model | Small config for a picture | View | What you see |
| --- | --- | --- | --- |
| `SearchSnapshots.tla` | `OneRead.cfg` | `view.mjs` | One search reads the tables once while a stock update rewrites one path. |
| `Publication.tla` | `PublicationChart.cfg` | `publication-view.mjs` | One import and one direct suggestion with normal fallback and a verified initial file. |

**Exit 0.** Use the small configs for pictures. The two table reads in `Chart.cfg` take the search model past the drawing limit of 500 states. The mutant checks still use both reads.

The search picture shows how a full connection queue can leave the daemon on an earlier snapshot. A search can finish after the daemon leaves its snapshot if all replies already left the daemon. A request that read a generation before an import can finish afterward. The publication picture groups build and reload steps under pending work. It leaves out interruptions, owner reloads, legacy publishers and table reads.

**Exit 1.** Give `/statechart` the model and view from the table with the **actual failing config**. Read the shortest path. Then decide whether the path is a real bug or a modeling error:

1. Take the path one step at a time. Find each action in the table under [How the model maps to the code](#how-the-model-maps-to-the-code).
2. Ask whether the code can take that step from that state.
3. If every step can happen in the code, it is a bug. Report it with the path told in the code's words, and the harm. Don't weaken the property or the model until it passes, and don't fix product code unless you were asked to.
4. If a step can't happen in the code, the model is wrong. Fix the model, rerun, and say what was wrong.

Replay a bug against the real code when you can. A generation bug shows in the JSON report of `npm run searchd:snapshot`, which prints `generation` for a build, and `previousGeneration` and `generation` for `--stock-only`. `lcb-search check --snapshot <file>` prints a file's generation. A reload, restart or client bug can use the daemon that `test/search-daemon.test.ts` starts.

**Exit 2.** A line of code the model depends on changed. Go to the next section before you trust the pass.

## Update the model when you change covered code

1. For each fact `check.sh` lists, open the model part named in the first column of `code-facts.tsv`. For each covered change it didn't list, find the part in the table below.
2. Change the model to describe the new code. Keep one indivisible step in the code as one action in the model. For example, if a request loads `State.current` twice, split `SendsCall` into two actions, one per load. When you add or rename an action, label it in `src/tools/search-snapshots-view.mjs` or `publication-view.mjs` for the corresponding model. `/statechart` refuses a bug path with an unlabeled step.
3. Replace the snippet in `code-facts.tsv` with the new line of code.
4. Change a property only when the promise changed on purpose. Write down the old and new wording and the evidence: a decision record, a test, or the commit message.
5. Run `bash .agents/skills/verify-search-fallback/check.sh`. Then run `bash .agents/skills/verify-search-fallback/check.sh --mutants`. It first checks that each config `mutants.tsv` names passes with no mutant, so a model that already fails can't count as a catch. Then it applies each break in `mutants.tsv` to a scratch copy of the model and checks it under the config in the row's last column. Every mutant must be caught. If you changed a line a mutant edits, update the mutant so it still breaks the model the way its name says.
6. When both pass and you have confirmed that the model describes the new code, update the `- Synced:` line under [Coverage record](#coverage-record). Do this even when the model needed no change. Commit it with the code change or after it.

## How the model maps to the code

### Publication and fallback

| Model action | Code |
| --- | --- |
| `SaveImport` | [Import transaction](../../../src/db/import-run.ts) saves the change, advances `revision`, sets `full_revision` for a full change and logs `search_revision` together. Runs without a change have no revision. |
| `LegacyAdvance` | [Before-update trigger](../../../drizzle/20261212011052_published_generation/migration.sql) clears the generation when only the published revision advances. |
| `ReadChange` | [Publisher](../../../src/db/publish-search.ts) holds the advisory lock and reads the row once. Later imports may advance it. |
| `ChooseStandby` | If the first reader is unavailable or behind, check the standby and the installed file against the saved generation before switching. |
| `CheckBase` | Under the path lock, compare the first socket reply with the captured generation and the file. Skip current work, refresh stock, rebuild or hold a full build. |
| `LoadCandidate`, `CheckCandidate` | Build and load a private file. Check the reload report and ping the daemon before moving it. |
| `Install`, `ReloadInstalled`, `CheckInstalled` | Rename, reload the permanent path, then confirm the generation again. |
| `Acknowledge` | The guarded update and [after-update trigger](../../../drizzle/20261212050803_import_publication/migration.sql) commit together. The trigger dates only undated runs through the confirmed revision. |
| `StopPublisher`, `Restart`, `OwnerReload` | Stop between stages without acknowledging. The daemon can restart on the installed file or switch to a copy of the initial file. |
| `RestartStandby` | The other reader can restart or reload the installed file at any time. The publisher supplies the permanent path after confirmation or on an idle run, even when the reader missed the first probe. |
| `ReadPublication` | [The client](../../../src/db/search/daemon-client.ts) uses the generation only when revisions match. Model the final read. Earlier polls during a brief stock change send no daemon calls. A missing generation means no daemon call. |
| `UseTables`, `DaemonCall`, `StandbyCall` | `withTables` compares the tables with the expected generation. [Suggestions and `cardsAnswerReads`](../../../src/db/search/suggest.ts) skip tables. Both paths send `gen`. Rust compares it with the loaded generation. |
| `DaemonFailure`, `Refused` | `throughDaemon` handles a failed call, exhausted retries or pending work. A paired reader that misses a check can be skipped for one second when Postgres fallback is on. On the suggestion route, exhausting the shorter budget for paired readers still allows Postgres to answer within 200 ms. Only an actual search or suggestion reply can answer the player. [Route error handling](../../../src/app/api/daemon-failure.ts) maps `DaemonUnavailable` to 503 with `no-store`. |

### Snapshot handoff

| Model action | Code |
| --- | --- |
| `FileBecomesUnavailable`, `HeaderReadableAgain` | Someone deletes a snapshot file, changes its permissions, or renames a damaged or version 2 file over it. The daemon's mapping of the old file stays. Only a full build repairs a missing file. |
| `TakesLock` | `format::lock(<path>)` at the start of `build()` (`builder/mod.rs`) and `update()` (`stock_update.rs`). Writers of two paths hold their locks at once. |
| `WritesSnapshot` | `Generation::mint()` (`BuildGeneration`, `StockGeneration`), then `format::write_atomically`: a temporary file renamed over the path. `update()` needs the old file to read, because it copies its card part. `build()` never reads it. |
| `InstallsCandidate` | [The publisher](../../../src/db/publish-search.ts) holds the destination lock while Rust builds and reloads a private candidate. After checking its generation on the socket, the publisher renames it over the destination. The daemon keeps the same mapping. The reload at the permanent path is a `DirectReload`. |
| `StockReadFails` | `Snapshot::open(path)?` in `update()`, or the second `read_directory` that finds the file changed. Nothing is written. |
| `MintFails` | `getrandom::fill` fails, and `Generation::mint()` returns the error before the writer opens its temporary file. Nothing is written. |
| `ReleasesLock` | The lock guard drops when `build()` returns. `update()` drops it after its reload. |
| `AsksReload` | `protocol::reload` with the path the writer wrote: from `main.rs` after `build()` returns, or inside `update()` with the lock held |
| `ReloadNotSent` | [The connection fails](../../../searchd/src/protocol.rs) before the writer can send the request. The daemon can be down or its queue can be full. The new file stays on disk and a running daemon keeps its snapshot. |
| `ReloadOpens` | `reload()` in `serve/mod.rs` takes `state.reloading` and runs `LoadedSnapshot::open` on the path the request names. The owner's reload (`DirectReload`, in `Paths.cfg`) can name any path, at any time. |
| `ReloadFails` | `LoadedSnapshot::open` fails. The daemon replies `reload failed` and keeps its snapshot. |
| `ReloadStores` | `state.current.store`, then the ok reply |
| `DaemonStops`, `DaemonStarts` | The process stops. `lcb-search serve --snapshot` opens the file at a path that reads. |
| `SocketCloses` | `DaemonConnection.end` fails every waiting call, and `onClose` clears `SearchDaemon.tables` |
| `SearchStarts` | `searchWithDaemon` calls `throughDaemon`. The protocol starts only after the client reads a verified generation in Postgres. |
| `ReadsTables` | `withTables`: `this.tables ??= this.startReadTables()`. The `meta` call reads the generation and tables from one load of `State.current` (`control()` in `serve/clients.rs`). |
| `TablesArrive`, `GetsTables` | The `meta` reply resolves the promise once `readTables` finds a valid generation and one boolean arrival flag per shop. A new `Query` compiles the search against it. |
| `TablesFail` | The `meta` call fails, or the generation or arrival flags are invalid. The promise's `catch` clears `this.tables`. |
| `SendsCall` | A `this.send(...)` in `Query` adds `gen`. `work()` in `serve/handle.rs` loads `State.current` once, runs `check_generation`, and answers from that load. |
| `GetsOkReply`, `RejectsGeneration` | A stale reply or tables that disagree with the published generation throw `StaleGeneration`. The model allows that rejection on any tables read. `withTables` clears the matching promise and retries up to `MOST_ATTEMPTS`. |
| `FallsBack` | With normal fallback, a `busy` reply or a failed tables read throws a plain `Error`. `throughDaemon` returns `undefined`, and Postgres answers the whole search. |
| `TimesOut` | `DeadlineExceeded` becomes a timed-out refusal with no cards. |

The definitions under "Code facts" at the top of the model hold the rules that a one-line change in the code flips: `CallsPerSearch`, `CarriesGen`, `MostAttempts`, `DaemonChecksGen`, `ReloadsOneAtATime`, `Mint`, `BuildGeneration` and `StockGeneration`. `BuildGeneration` takes the clock, whether the old file reads and how many files its path has had, and `StockGeneration` takes the old generation. The real rules ignore all of them. They are there so a mutant can use them.

## Bounds and assumptions

### Publication

`MaxChanges = 2` allows a second import during a build. `MaxAttempts = 2` allows an interruption and replay, or two successes covering the same import. One publisher at a time holds the lock. The model also allows an older writer to advance the revision during a build to test the guarded update. Generation zero means unverified. Every successful build gets a fresh name. Only equality matters. The model records the attempt number in place of a timestamp to check which publication dated a run. It never orders generations.

`confirmations` remembers each successful update's target and whether its prior revision matched. `permitted` remembers the generation allowed when the request read Postgres. Both are model history. A later commit cannot revoke an earlier read. A socket confirmation records what the daemon served at the ping. It can switch again before the next step.

This model follows one request through its last attempt. It treats a build or reload error as stopping, and a final client failure as a fallback decision. It considers tables from either reader. The two calls model the reply the client chooses. The model leaves out timing, which reader replies first and how many players can wait. After a switch, `live` names the reader the publisher chose and `standby` names the other one. The snapshot model below explores the cache, retries, helper calls and deadlines in detail. The models run separately.

### Snapshot handoff

| Constant | `SearchSnapshots.cfg` | `Paths.cfg` | `Mint.cfg` | Why |
| --- | --- | --- | --- | --- |
| `Searches` | 2 | 1 | 0 | Two searches share the tables cache, so one can refresh it under the other. One is enough to cross paths. |
| `Builds`, `StockUpdates` | 1, 1 | 1, 0 | 2, 1 | A build asks for its reload after it unlocks, and `update-stock` while it holds the lock, so their reloads can cross. A clock rule needs two faulty writes to collide, so `Mint.cfg` has two builds. |
| `Paths` | `a` | `a`, `b` | `a`, `b` | The daemon starts on `a`. `b` starts with its own file, a byte copy of `a`'s, or no file. In `Mint.cfg` `a` can start with no file too. |
| `AllowLoss` | off | on | on | Files go missing or stop reading, and minting can fail. |
| `AllowOwner` | off | on | off | The owner can reload any path. A publisher can move a loaded candidate from `b` to `a`. The daemon can serve `a`, `b`, then `a` again. |
| `MaxClock` | 2 | 2 | 2 | Each write reads 1 or 2, so a rule that uses the clock can see it stand still or step back. |
| `MaxStops` | 1 | 1 | 0 | The daemon stops and starts once, on any path that reads. |
| `MaxDrops` | 1 | 0 | 0 | The socket closes once while the daemon runs. |
| `MaxMetaReads` | 4 | 2 | 0 | One search can use all three attempts while the other reuses a cached read. |

`CallsPerSearch` is 2. The model uses one earlier call (`regex_check`, `tags` or `distances`) and the `search` call. Real searches send one to four. `Chart.cfg` has one search, one `update-stock` and one path.

The model assumes:

- Two minted generations never match. 32 random bytes match with a chance of 1 in 2^256. A random source that fails stops the write. One that succeeds but repeats its bytes breaks this.
- Each build or stock update writes a new snapshot under the path's lock. A publisher can also install a freshly loaded candidate under the destination's lock. The move keeps the candidate's id and generation. A path's writes have an order. Two paths' writes have no common order.
- A byte copy of a snapshot keeps its generation and holds the same data, so it counts as the same snapshot.
- Every write changes the data. This can only add failures, not hide them.
- Deadlines, busy replies and socket closes can happen at any step. The model doesn't measure time.

## What it does not cover

- Which cards, shops or warnings a search returns. `test/search-daemon.test.ts` covers that against Postgres.
- Which saves need a refresh, wall-clock times, missed delivery alerts or the contents of a snapshot. Follow a [real import through failure and replay](../verify-localcardboard/features/search-daemon.md). Check dates with `test/import-stock.test.ts` and alerts with `test/check-stock.test.ts`.
- Suggestion ranking, HTTP bodies and request logs. The drift check pins the route handlers. Exercise both routes with the [search](../verify-localcardboard/features/search.md) and [suggestion](../verify-localcardboard/features/suggest.md) recipes.
- Whether a search gets a place in the [HTTP queue](../../../docs/adr/0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md#searches). A full line can give `busy` even after the client selects Postgres.
- How often Postgres answers. Clearing `this.tables` on a stale reply or a closed socket only saves later searches from retrying. Removing either clear breaks no property here.
- That a search ever gets an answer. The model checks safety, not progress.
- An older file put back at a path by hand: renamed over it, or restored from a backup. That is a rollback. The daemon serves what the path holds, and its generation still keeps each search on one snapshot.
- More than two paths, a second build or an `update-stock` while the daemon moves between paths, and two searches while files go missing. Each config covers a part of this, not all of it at once.
- That a newer snapshot holds newer Postgres rows. Two exports can read different transactions and finish in either order.
- Invalid settings, a missing socket setting and requests inside transactions. Without a configured daemon or inside a transaction the client uses Postgres directly. This includes the shop price read on the card route.
- Whether Postgres answers after the client chooses it. The model's `postgres` state records the choice. [Route tests](../../../test/search-outage.test.ts) check the separate 503 for bad settings and connection failures.
- More than one Node process. Each has its own cache, and they share only the daemon. One process with two searches shares more state.
- How long publication takes or whether anyone retries. Imports can publish automatically after commit. See [decision 159](../../../docs/adr/0159-rust-search-daemon.md).

## Result at the sync commit

Both models pass within their bounds. The publication check catches a publisher that dates a new import after it has already loaded a candidate for an earlier revision. It also catches replacing the first publication date on replay.

- Every call needs `gen`, not only the final `search` call. An earlier version of this check found that a `gen` on the final call was enough. That holds only if the daemon never goes back to an older snapshot. A reload can name any path, so the daemon can serve `a`, then `b`, then `a` again. A search compiled on `a` can take a helper call's reply from `b` and then pass the final call's check on `a`. The mutant "helper sent without gen" finds that path under `Paths.cfg`.
- Clearing the tables cache is about speed, not correctness. See [What it does not cover](#what-it-does-not-cover).

Two generation mutants are caught only because of what `Mint.cfg` adds. "build counts only this file path" passes with `Paths = {"a"}` (17,057 states), and "build uses the clock on unreadable header" passes when no file can stop reading (271,415 states), both under `Mint.cfg` (measured Dec 8, 2026).

## Coverage record

The publication check extends coverage for [decision 165](../../../docs/adr/0165-record-pending-search-changes-with-the-import.md), including the import dates added in `d6970bf`. The snapshot promises and bounds are unchanged.

- Covered code: the files and lines in `code-facts.tsv`.
- Synced: Dec 16, 2026. Checked product code at `38c005db866808aea6db10aced82636d71e1df4b`. Full builds and stock refreshes write arrival flags alongside stock. Missing flags follow the existing tables failure path, and `lcb-search check` refuses a snapshot without them. The shared refusal handler still returns 503 with caching disabled when fallback is off. `check.sh` finds the last commit that changed this line so a squash merge keeps the baseline. The model covers the choice to use Postgres. The route can still report a connection failure.
- Proven able to fail: `check.sh --mutants` catches nine snapshot breaks and 18 publication breaks. Each must violate its named invariant. On Dec 7, 2026, a scratch change to `stock_update.rs` that kept the old generation was caught, confirmed against a real `--stock-only` run, and dropped.
- Promise changed on Dec 8, 2026 (LCB-302): generations were a clock reading raised above the old file's, so they were unique along one path only. Two paths, or a build that couldn't read the old file, could share a generation. They are now 32 random bytes. `NoOlderThanServed` was "never older than a snapshot the daemon had already served". It is now per path, because two paths' snapshots have no order.

Change the `- Synced:` line only after `check.sh` and `check.sh --mutants` pass and you have confirmed that the model describes the code. `/maintain-formal-verification-skill` brings the model back in line after changes that skipped this skill.
