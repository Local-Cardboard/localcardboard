---
name: verify-search-fallback
description: "Model-check that a search the Rust search daemon (searchd/, lcb-search) answers uses one snapshot, and never one older than the daemon already served from that file path, across snapshot writes at one or two paths, missing or unreadable files, reloads, daemon restarts, socket failures and the fallback to Postgres. Use when a change touches searchd/src/serve/, searchd/src/builder/mod.rs, searchd/src/stock_update.rs, searchd/src/format.rs, searchd/src/loaded.rs, searchd/src/check.rs, searchd/src/main.rs, or src/db/search/daemon-client.ts, daemon-connection.ts or daemon-search.ts, or changes how snapshot generations are minted, reload, the tables cache or the fallback."
---

# Verify the search daemon's snapshot handoff

The Node client compiles each search against one snapshot's tables: its shop list, rule numbers and set data. It then sends one to four calls to the daemon, and each call carries the generation of those tables. The daemon can swap snapshots between any two calls, and can move to a snapshot at another file path. This check runs TLC, the TLA+ model checker, over every order of those steps within its bounds, and checks that no answer mixes snapshots or uses a snapshot older than one the daemon already served from the same path.

A generation is a snapshot's name: 32 random bytes from the operating system, written as 64 lowercase hex digits. Each `build` and `update-stock` mints a new one. Generations have no order. Only equality means anything. A byte copy of a file keeps its generation, which is right, because it holds the same data.

## What it proves

`SearchSnapshots.tla` checks three properties. Each is an invariant in every config.

- **OneSnapshotPerAnswer.** A search the daemon answers used the tables and every reply of one snapshot. If it breaks, shop and rule numbers from one snapshot are read against another's data, so a player sees the wrong shop, a wrong stock line, or cards that don't match the search.
- **NoOlderThanServed.** Each reply a search the daemon answers uses comes from a snapshot no older than the newest one the daemon had served from that reply's file path when the search began. Order exists only within one path: the order of its writes. A path's newest snapshot stays counted while the daemon serves another path, and across a restart. If it breaks, a player sees stock that a newer snapshot at the same path had already replaced.
- **GenerationNamesOneSnapshot.** Two snapshots with the same generation hold the same data, at any path, and even when a build can't read the old file. If it breaks, the daemon's stale-generation check lets a mixed search through, which breaks the first property.

The model also checks `TypeOK` and that no state gets stuck.

## Does your change touch it?

Run the check when your change touches any file in `code-facts.tsv`, or does any of these:

- changes how a snapshot is written, how its generation is minted, or how it is locked or renamed (`lcb-search build`, `lcb-search update-stock`, `Generation` in `format.rs`);
- changes `reload`, `serve`, or how the daemon loads `State.current` for a request;
- adds a daemon call to `Query` in `daemon-search.ts`, or makes a call without the `send` that `withTables` passes in;
- caches anything from the daemon on the Node side, or changes when `throughDaemon` falls back to Postgres.

The check does not cover which cards a search matches. `test/search-daemon.test.ts` compares the daemon's answers with Postgres for that.

## Run it

```sh
bash .agents/skills/verify-search-fallback/check.sh
```

The first run downloads Temurin JRE 21.0.5+11 and `tla2tools.jar` v1.7.4 into `~/.cache/lcb-verify-search-fallback`. It needs network access and no root. `check.sh` pins both checksums. To use your own Java 11 or later, set `JAVA` to its binary.

`check.sh` runs TLC three times, once per config, because checking every bound at once multiplies client states and writer states that have little to do with each other:

| Config | What it explores | Distinct states | Time |
| --- | --- | ---: | ---: |
| `SearchSnapshots.cfg` | Two searches share the tables cache while a build and `update-stock` write one path. | 34,163,545 | 166 s |
| `Paths.cfg` | One search while the publisher installs a candidate, the daemon moves between paths, files stop reading, or the owner reloads either path. | 5,605,395 | 25 s |
| `Mint.cfg` | No searches. Two builds and one `update-stock` at two paths that start with their own file, a copy, or none. | 693,153 | 4 s |

The three runs took 195 seconds on 16 threads on Dec 11, 2026.

`check.sh` prints three things:

1. Whether each line in `code-facts.tsv` is still in its file.
2. Which commits since the sync commit changed those files, and which of them have uncommitted changes. The sync commit is the last commit that changed the `- Synced:` line under [Coverage record](#coverage-record).
3. The TLC result for each config: `PASS`, or `FAIL` with the shortest path to the broken property, one action per line. It stops at the first `FAIL`. The full output is in `~/.cache/lcb-verify-search-fallback/last-tlc-<config>.out`.

| Exit | Meaning |
| --- | --- |
| 0 | Every property holds, and every code fact matches the code. |
| 1 | TLC found a broken property or a stuck state. |
| 2 | Every property holds, but a code fact no longer matches. The pass may describe old code. |
| 3 | The check could not run. Read the message. |

## Read the result

Read every result with the pstack `/statechart` skill. To give it its inputs, run `check.sh --chart <a new folder outside the repo>`. The folder gets these files:

- the model,
- `SearchSnapshots.cfg`, `Paths.cfg` and `Mint.cfg`, with the full bounds,
- `Chart.cfg`, with one search and one `update-stock` at one path, small enough to draw,
- `view.mjs`, which labels states and steps in plain words.

The command also prints where it put Java and `tla2tools.jar`, in case `/statechart` asks for them.

**Exit 0.** The properties hold within the bounds below. For a picture, give `/statechart` the model with `Chart.cfg` and `view.mjs`. It draws one search while `update-stock` rewrites the snapshot. The full bounds have too many states to draw. In that chart, "Searching, tables from a snapshot the daemon left" can still lead to "The daemon answered". That is a search whose replies all left the daemon before the swap, so it finished on the old snapshot.

**Exit 1.** Give `/statechart` the model with the config that failed and `view.mjs`. It tells the shortest path in plain words. Then decide whether the path is a real bug or a modeling error:

1. Take the path one step at a time. Find each action in the table under [How the model maps to the code](#how-the-model-maps-to-the-code).
2. Ask whether the code can take that step from that state.
3. If every step can happen in the code, it is a bug. Report it with the path told in the code's words, and the harm. Don't weaken the property or the model until it passes, and don't fix product code unless you were asked to.
4. If a step can't happen in the code, the model is wrong. Fix the model, rerun, and say what was wrong.

Replay a bug against the real code when you can. A generation bug shows in the JSON report of `npm run searchd:snapshot`, which prints `generation` for a build, and `previousGeneration` and `generation` for `--stock-only`. `lcb-search check --snapshot <file>` prints a file's generation. A reload, restart or client bug can use the daemon that `test/search-daemon.test.ts` starts.

**Exit 2.** A line of code the model depends on changed. Go to the next section before you trust the pass.

## Update the model when you change covered code

1. For each fact `check.sh` lists, open the model part named in the first column of `code-facts.tsv`. For each covered change it didn't list, find the part in the table below.
2. Change the model to describe the new code. Keep one indivisible step in the code as one action in the model. For example, if a request loads `State.current` twice, split `SendsCall` into two actions, one per load. When you add or rename an action, label it in `src/tools/search-snapshots-view.mjs`. `/statechart` refuses a bug path with an unlabeled step.
3. Replace the snippet in `code-facts.tsv` with the new line of code.
4. Change a property only when the promise changed on purpose. Write down the old and new wording and the evidence: a decision record, a test, or the commit message.
5. Run `check.sh`. Then run `check.sh --mutants`. It first checks that each config `mutants.tsv` names passes with no mutant, so a model that already fails can't count as a catch. Then it applies each break in `mutants.tsv` to a scratch copy of the model and checks it under the config in the row's last column. Every mutant must be caught. If you changed a line a mutant edits, update the mutant so it still breaks the model the way its name says.
6. When both pass and you have confirmed that the model describes the new code, update the `- Synced:` line under [Coverage record](#coverage-record). Do this even when the model needed no change. Commit it with the code change or after it.

## How the model maps to the code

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
| `ReloadOpens` | `reload()` in `serve/mod.rs` takes `state.reloading` and runs `LoadedSnapshot::open` on the path the request names. The owner's reload (`DirectReload`, in `Paths.cfg`) can name any path, at any time. |
| `ReloadFails` | `LoadedSnapshot::open` fails. The daemon replies `reload failed` and keeps its snapshot. |
| `ReloadStores` | `state.current.store`, then the ok reply |
| `DaemonStops`, `DaemonStarts` | The process stops. `lcb-search serve --snapshot` opens the file at a path that reads. |
| `SocketCloses` | `DaemonConnection.end` fails every waiting call, and `onClose` clears `SearchDaemon.tables` |
| `SearchStarts` | `searchWithDaemon` calls `throughDaemon`. The protocol starts only after the client reads a verified generation in Postgres. |
| `ReadsTables` | `withTables`: `this.tables ??= this.startReadTables()`. The `meta` call reads the generation and tables from one load of `State.current` (`control()` in `serve/clients.rs`). |
| `TablesArrive`, `GetsTables` | The `meta` reply resolves the promise once `readTables` finds one valid generation in it. A new `Query` compiles the search against it. |
| `TablesFail` | The `meta` call fails, or its reply's generation is bad. The promise's `catch` clears `this.tables`. |
| `SendsCall` | A `this.send(...)` in `Query` adds `gen`. `work()` in `serve/handle.rs` loads `State.current` once, runs `check_generation`, and answers from that load. |
| `GetsOkReply`, `RejectsGeneration` | A stale reply or tables that disagree with the published generation throw `StaleGeneration`. The model allows that rejection on any tables read. `withTables` clears the matching promise and retries up to `MOST_ATTEMPTS`. |
| `FallsBack` | A `busy` reply or an expired wait throws a plain `Error`. `throughDaemon` returns `undefined`, and Postgres answers the whole search. |
| `TimesOut` | `DeadlineExceeded` becomes a timed-out refusal with no cards. |

The definitions under "Code facts" at the top of the model hold the rules that a one-line change in the code flips: `CallsPerSearch`, `CarriesGen`, `MostAttempts`, `DaemonChecksGen`, `ReloadsOneAtATime`, `Mint`, `BuildGeneration` and `StockGeneration`. `BuildGeneration` takes the clock, whether the old file reads and how many files its path has had, and `StockGeneration` takes the old generation. The real rules ignore all of them. They are there so a mutant can use them.

## Bounds and assumptions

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

`CallsPerSearch` is 2: one earlier call (`regex_check`, `tags` or `distances`) and the `search` call. Real searches send one to four. `Chart.cfg` has one search, one `update-stock` and one path.

The model assumes:

- Two minted generations never match. 32 random bytes match with a chance of 1 in 2^256. A random source that fails stops the write. One that succeeds but repeats its bytes breaks this.
- Each build or stock update writes a new snapshot under the path's lock. A publisher can also install a freshly loaded candidate under the destination's lock. The move keeps the candidate's id and generation. A path's writes have an order. Two paths' writes have no common order.
- A byte copy of a snapshot keeps its generation and holds the same data, so it counts as the same snapshot.
- Every write changes the data. This can only add failures, not hide them.
- Deadlines, busy replies and socket closes can happen at any step. The model doesn't measure time.

## What it does not cover

- Which cards, shops or warnings a search returns. `test/search-daemon.test.ts` covers that against Postgres.
- Whether an import has been published. The client checks the revision and generation in Postgres before this protocol. Check freshness with a [real shop import](../verify-localcardboard/features/search-daemon.md).
- Name suggestions and `cardsAnswerReads`. Each daemon call carries the published generation and uses no tables.
- How often Postgres answers. Clearing `this.tables` on a stale reply or a closed socket only saves later searches from retrying. Removing either clear breaks no property here.
- That a search ever gets an answer. The model checks safety, not progress.
- An older file put back at a path by hand: renamed over it, or restored from a backup. That is a rollback. The daemon serves what the path holds, and its generation still keeps each search on one snapshot.
- More than two paths, a second build or an `update-stock` while the daemon moves between paths, and two searches while files go missing. Each config covers a part of this, not all of it at once.
- That a newer snapshot holds newer Postgres rows. Two exports can read different transactions and finish in either order.
- `LCB_SEARCH_FALLBACK=off`, and searches inside a transaction, which always run on Postgres.
- More than one Node process. Each has its own cache, and they share only the daemon. One process with two searches shares more state.
- How far the snapshot lags Postgres or which revision a publisher acknowledges. Refresh is manual through `npm run searchd:publish` or `npm run searchd:snapshot` ([decision 159](../../../docs/adr/0159-rust-search-daemon.md)).

## Result at the sync commit

All three properties hold within the bounds. Two results were unexpected:

- Every call needs `gen`, not only the final `search` call. An earlier version of this check found that a `gen` on the final call was enough. That holds only if the daemon never goes back to an older snapshot. A reload can name any path, so the daemon can serve `a`, then `b`, then `a` again. A search compiled on `a` can take a helper call's reply from `b` and then pass the final call's check on `a`. The mutant "helper sent without gen" finds that path under `Paths.cfg`.
- Clearing the tables cache is about speed, not correctness. See [What it does not cover](#what-it-does-not-cover).

Two of the new mutants are caught only because of what `Mint.cfg` adds. "build counts only this file path" passes with `Paths = {"a"}` (17,057 states), and "build uses the clock on unreadable header" passes when no file can stop reading (271,415 states), both under `Mint.cfg` (measured Dec 8, 2026).

## Coverage record

- Covered code: the files and lines in `code-facts.tsv`.
- Synced: Dec 11, 2026. `RejectsGeneration` covers both a local mismatch before the first daemon call and a stale reply. Each clears the matching tables from the cache. A health check reads the generation but never authorizes a search. The model describes the covered code at the last commit that changed this line. `check.sh` finds that commit in Git, so a squash merge keeps it.
- Proven able to fail: `check.sh --mutants` catches all nine mutants, each in a few seconds. On Dec 7, 2026, a scratch change to `stock_update.rs` that kept the old generation was caught, confirmed against a real `--stock-only` run, and dropped.
- Promise changed on Dec 8, 2026 (LCB-302): generations were a clock reading raised above the old file's, so they were unique along one path only. Two paths, or a build that couldn't read the old file, could share a generation. They are now 32 random bytes. `NoOlderThanServed` was "never older than a snapshot the daemon had already served". It is now per path, because two paths' snapshots have no order.

Change the `- Synced:` line only after `check.sh` and `check.sh --mutants` pass and you have confirmed that the model describes the code. `/maintain-formal-verification-skill` brings the model back in line after changes that skipped this skill.
