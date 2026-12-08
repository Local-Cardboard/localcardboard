---
name: verify-search-fallback
description: "Model-check that a search the Rust search daemon (searchd/, lcb-search) answers uses one snapshot, and never one older than the daemon already served, across snapshot writes, reloads, daemon restarts, socket failures and the fallback to Postgres. Use when a change touches searchd/src/serve/, searchd/src/builder/mod.rs, searchd/src/stock_update.rs, searchd/src/format.rs, searchd/src/main.rs, or src/db/search/daemon-client.ts, daemon-connection.ts or daemon-search.ts, or changes snapshot generations, reload, the tables cache or the fallback."
---

# Verify the search daemon's snapshot handoff

The Node client compiles each search against one snapshot's tables: its shop list, rule numbers and set data. It then sends one to four calls to the daemon, and each call carries the generation of those tables. The daemon can swap snapshots between any two calls. This check runs TLC, the TLA+ model checker, over every order of those steps within its bounds, and checks that no answer mixes snapshots or uses a snapshot older than one the daemon already served.

## What it proves

`SearchSnapshots.tla` checks three properties. Each is an invariant in `SearchSnapshots.cfg`.

- **OneSnapshotPerAnswer.** A search the daemon answers used the tables and every reply of one snapshot. If it breaks, shop and rule numbers from one snapshot are read against another's data, so a player sees the wrong shop, a wrong stock line, or cards that don't match the search.
- **NoOlderThanServed.** A search the daemon answers never comes from a snapshot older than one the daemon had already served when the search began. If it breaks, a player sees stock that a newer snapshot had already replaced.
- **GenerationNamesOneSnapshot.** Two snapshots with the same generation hold the same data. If it breaks, the daemon's stale-generation check lets a mixed search through, which breaks the first property.

The model also checks `TypeOK` and that no state gets stuck.

## Does your change touch it?

Run the check when your change touches any file in `code-facts.tsv`, or does any of these:

- changes how a snapshot is written, stamped with a generation, locked or renamed (`lcb-search build`, `lcb-search update-stock`);
- changes `reload`, `serve`, or how the daemon loads `State.current` for a request;
- adds a daemon call to `Query` in `daemon-search.ts`, or makes a call without the `send` that `withTables` passes in;
- caches anything from the daemon on the Node side, or changes when `throughDaemon` falls back to Postgres.

The check does not cover which cards a search matches. `test/search-daemon.test.ts` compares the daemon's answers with Postgres for that.

## Run it

```sh
bash .agents/skills/verify-search-fallback/check.sh
```

The first run downloads Temurin JRE 21.0.5+11 and `tla2tools.jar` v1.7.4 into `~/.cache/lcb-verify-search-fallback`. It needs network access and no root. `check.sh` pins both checksums. To use your own Java 11 or later, set `JAVA` to its binary. A run takes 30 to 50 seconds on 16 threads and checks 7.45 million distinct states (measured Dec 7, 2026).

`check.sh` prints three things:

1. Whether each line in `code-facts.tsv` is still in its file.
2. Which commits since the sync commit touched those files.
3. The TLC result: `PASS`, or `FAIL` with the shortest path to the broken property, one action per line. The full output is in `~/.cache/lcb-verify-search-fallback/last-tlc.out`.

| Exit | Meaning |
| --- | --- |
| 0 | Every property holds, and every code fact matches the code. |
| 1 | TLC found a broken property or a stuck state. |
| 2 | Every property holds, but a code fact no longer matches. The pass may describe old code. |
| 3 | The check could not run. Read the message. |

## Read the result

Read every result with the pstack `/statechart` skill. To give it its inputs, run `check.sh --chart <a new folder outside the repo>`. The folder gets these files:

- the model,
- `SearchSnapshots.cfg`, with the full bounds,
- `Chart.cfg`, with one search and one `update-stock`, small enough to draw,
- `view.mjs`, which labels states and steps in plain words.

The command also prints where it put Java and `tla2tools.jar`, in case `/statechart` asks for them.

**Exit 0.** The properties hold within the bounds below. For a picture, give `/statechart` the model with `Chart.cfg` and `view.mjs`. It draws one search while `update-stock` rewrites the snapshot. The full bounds have too many states to draw. In that chart, "Searching, tables older than the daemon" can still lead to "The daemon answered". That is a search whose replies all left the daemon before the swap, so it finished on the old snapshot.

**Exit 1.** Give `/statechart` the model with `SearchSnapshots.cfg` and `view.mjs`. It tells the shortest path in plain words. Then decide whether the path is a real bug or a modeling error:

1. Take the path one step at a time. Find each action in the table under [How the model maps to the code](#how-the-model-maps-to-the-code).
2. Ask whether the code can take that step from that state.
3. If every step can happen in the code, it is a bug. Report it with the path told in the code's words, and the harm. Don't weaken the property or the model until it passes, and don't fix product code unless you were asked to.
4. If a step can't happen in the code, the model is wrong. Fix the model, rerun, and say what was wrong.

Replay a bug against the real code when you can. A generation bug shows in the JSON report of `npm run searchd:snapshot`, which prints `generation` for a build, and `previousGeneration` and `generation` for `--stock-only`. A reload, restart or client bug can use the daemon that `test/search-daemon.test.ts` starts.

**Exit 2.** A line of code the model depends on changed. Go to the next section before you trust the pass.

## Update the model when you change covered code

1. For each fact `check.sh` lists, open the model part named in the first column of `code-facts.tsv`. For each covered change it didn't list, find the part in the table below.
2. Change the model to describe the new code. Keep one indivisible step in the code as one action in the model. For example, if a request loads `State.current` twice, split `SendsCall` into two actions, one per load. When you add or rename an action, label it in `src/tools/search-snapshots-view.mjs`. `/statechart` refuses a bug path with an unlabeled step.
3. Replace the snippet in `code-facts.tsv` with the new line of code.
4. Change a property only when the promise changed on purpose. Write down the old and new wording and the evidence: a decision record, a test, or the commit message.
5. Run `check.sh`. Then run `check.sh --mutants`, which applies each break in `mutants.tsv` to a scratch copy of the model. Every mutant must be caught. If you changed a line a mutant edits, update the mutant so it still breaks the model the way its name says.
6. Move the sync commit only when both pass and you have confirmed that the model describes the code at the new commit.

## How the model maps to the code

| Model action | Code |
| --- | --- |
| `TakesLock` | `format::lock` at the start of `build()` (`builder/mod.rs`) and `update()` (`stock_update.rs`) |
| `WritesSnapshot` | The generation rule (`BuildGeneration`, `StockGeneration`), then `format::write_atomically`: a temporary file renamed over the path |
| `ReleasesLock` | The lock guard drops when `build()` returns. `update()` drops it after its reload. |
| `AsksReload` | `protocol::reload`: from `main.rs` after `build()` returns, or inside `update()` with the lock held |
| `ReloadOpens` | `reload()` in `serve/mod.rs` takes `state.reloading` and runs `LoadedSnapshot::open(path)` |
| `ReloadStores` | `state.current.store`, then the ok reply to the writer |
| `DaemonStops`, `DaemonStarts` | The process stops. `lcb-search serve --snapshot` opens the file at the path. |
| `SocketCloses` | `DaemonConnection.end` fails every waiting call, and `onClose` clears `SearchDaemon.tables` |
| `SearchStarts` | `searchWithTimeLimit` in `engine.ts` calls `throughDaemon`, which runs `searchWithDaemon` |
| `ReadsTables` | `withTables`: `this.tables ??= this.startReadTables()`. The `meta` call reads the generation and tables from one load of `State.current` (`control()` in `serve/clients.rs`). |
| `TablesArrive`, `GetsTables` | The `meta` reply resolves the promise. A new `Query` compiles the search against it. |
| `TablesFail` | The `meta` call fails. The promise's `catch` clears `this.tables`. |
| `SendsCall` | A `this.send(...)` in `Query` adds `gen`. `work()` in `serve/handle.rs` loads `State.current` once, runs `check_generation`, and answers from that load. |
| `GetsOkReply`, `GetsStaleReply` | `send()` in `daemon-client.ts`. A stale reply throws `StaleGeneration`, and `withTables` clears `this.tables` if it still holds the same promise, then tries again up to `MOST_ATTEMPTS`. |
| `FallsBack` | A `busy` reply or an expired wait throws a plain `Error`. `throughDaemon` returns `undefined`, and Postgres answers the whole search. |
| `TimesOut` | `DeadlineExceeded` becomes a timed-out refusal with no cards. |

The definitions under "Code facts" at the top of the model hold the rules that a one-line change in the code flips: `CallsPerSearch`, `CarriesGen`, `MostAttempts`, `DaemonChecksGen`, `ReloadsOneAtATime`, `BuildGeneration` and `StockGeneration`.

## Bounds and assumptions

| Constant | Value | Why |
| --- | --- | --- |
| `Searches` | 2 | Two searches share the tables cache, so one can refresh it under the other. |
| `Builds`, `StockUpdates` | 1 each | A build asks for its reload after it unlocks, and `update-stock` while it holds the lock, so their reloads can cross. |
| `MaxClock` | 2 | The clock can tick and step back, so a generation rule that uses the clock alone fails. |
| `MaxStops` | 1 | The daemon stops and starts once. |
| `MaxDrops` | 1 | The socket closes once while the daemon runs. |
| `MaxMetaReads` | 4 | One search can use all three attempts while the other reuses a cached read. |
| `CallsPerSearch` | 2 | One earlier call (`regex_check`, `tags` or `distances`) and the `search` call. Real searches send one to four. |

The model assumes:

- One snapshot path. Generations rise per path, because each writer reads the old file's generation under the lock.
- Every write changes the data. This can only add failures, not hide them.
- Deadlines, busy replies and socket closes can happen at any step. The model doesn't measure time.

## What it does not cover

- Which cards, shops or warnings a search returns. `test/search-daemon.test.ts` covers that against Postgres.
- Name suggestions and `cardsAnswerReads`. Each makes one daemon call with no tables and no `gen`.
- How often Postgres answers. Clearing `this.tables` on a stale reply or a closed socket only saves later searches from retrying. Removing either clear breaks no property here.
- That a search ever gets an answer. The model checks safety, not progress.
- A daemon that reloads from a second snapshot path. Two paths written in the same millisecond can share a generation.
- A build that can't read the old file's directory. It then stamps the clock alone.
- `LCB_SEARCH_FALLBACK=off`, and searches inside a transaction, which always run on Postgres.
- More than one Node process. Each has its own cache, and they share only the daemon. One process with two searches shares more state.
- How far the snapshot lags Postgres. The daemon serves the last snapshot until someone runs `npm run searchd:snapshot` ([decision 159](../../../docs/adr/0159-rust-search-daemon.md)).

## Result at the sync commit

All three properties hold within the bounds. Two results were unexpected:

- Only the final `search` call needs `gen`. If an earlier call comes from a newer snapshot, the daemon never returns to an older one, so it refuses the `search` call as stale. The mutant that drops `gen` from the `search` call fails.
- Clearing the tables cache is about speed, not correctness. See [What it does not cover](#what-it-does-not-cover).

## Coverage record

- Covered code: the files and lines in `code-facts.tsv`.
- Sync commit: `4046a86ee3efa3fbd4e3196bd11e26972b2a3533` (Dec 7, 2026). The model describes the code at this commit.
- Proven able to fail: `check.sh --mutants` catches all five mutants. On Dec 7, 2026, a scratch change to `stock_update.rs` that kept the old generation was caught, confirmed against a real `--stock-only` run, and dropped.

Move the sync commit forward only after `check.sh` and `check.sh --mutants` pass and you have confirmed that the model describes the code at the new commit. `/maintain-formal-verification-skill` brings the model back in line after changes that skipped this skill.
