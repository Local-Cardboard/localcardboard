---
name: verify-search-fallback
description: "Model-check search publication and fallback. Use when changing import revisions or published_at, search_publication triggers, publish-search.ts, apps/api/searchd/src/serve/, snapshot builds and stock updates, generation checks, cache or reloads, daemon-client.ts, daemon-connection.ts, daemon-search.ts, name suggestions or LCB_SEARCH_FALLBACK. Checks that each daemon answer uses one authorized snapshot, that no answer uses a snapshot older than one served at that path before the request, and that an import is dated only on its first confirmed publication."
---

# Verify the search daemon's snapshot handoff

Run the normal check when changing any file in [code-facts.tsv](code-facts.tsv). Also check changes elsewhere that affect any of the following.

- Import revisions, `published_at`, either `search_publication` trigger or publication through the primary or standby.
- Snapshot builds and stock updates, generation creation, locks, renames, reloads, daemon startup or how a request reads `State.current`.
- Node caches, connections, retries, generation checks or fallback. Include new `throughDaemon` callers and direct name lookups.
- Calls in `Query`, especially helpers or anything bypassing the `send` from `withTables`.

## Run the checks

Use Bash 4+ and standard Unix tools from the Git checkout root. Mutants also need Node. Neither mode needs a running database or daemon.

```sh
bash .agents/skills/verify-search-fallback/check.sh
bash .agents/skills/verify-search-fallback/check.sh --mutants
```

- **Normal mode** checks code drift, then runs TLC (the TLA+ model checker) on `SearchSnapshots.cfg`, `Paths.cfg`, `Mint.cfg` and `Publication.cfg`.
- **Mutant mode** tests whether the models detect known mistakes. Run it after normal verification when
  [updating coverage](#update-the-model-when-you-change-covered-code). It skips drift checks. It first runs each distinct config in
  [mutants.tsv](mutants.tsv) unchanged, then applies each substitution to a fresh scratch copy. Only a violation of the named invariant under
  that row's config counts as a catch. A failing baseline would make the result meaningless.

[check.sh](check.sh) downloads missing tools without root. Downloads need network access, `curl` and `sha256sum`. On Linux x86_64 or aarch64 it
unpacks Temurin with `tar`. On other platforms, or to supply your own Java, set `JAVA` to the absolute path of a Java 11+ binary. The script pins
the JRE and TLC jar versions and checksums. It reuses cached tools without rechecking them. Set `LCB_VERIFY_CACHE` to an absolute directory to
override the default `${XDG_CACHE_HOME:-$HOME/.cache}/lcb-verify-search-fallback`.

A model, mutant or config that passed before isn't run again until it, TLC, its command line or Java changes. The line then says when it ran. The
code facts and commits are compared every time. No workflow runs these models, so a local run is their only check. Set `LCB_TLC_FRESH=1` to run
everything instead of reusing a pass.

## Read the result

**Normal mode** saves `last-tlc-<config>.out` in the cache (omit `.cfg`). Use the printed path. Logs for configs after a failure may be stale.

- **0** All four checks passed and the snippets matched. Review Git changes anyway.
- **1** TLC reported a violated invariant or deadlock. Trace the printed actions with the log's state values.
- **2** TLC passed but a snippet no longer matches. [Investigate drift](#investigate-drift) before trusting the pass. TLC failures take precedence.
- **3** TLC stopped without a recognized result. Check the log for tool, model or configuration errors.

**Mutant mode** exits 0 if all are caught or 1 for any of these reports. Scratch logs disappear on exit.

- `BROKEN` stops the run. Diagnose the unmodified config first, including Java or TLC errors.
- `STALE` means the substitution could not run. Check the config, Node and whether the original text occurs exactly once.
- `MISSED` means TLC didn't report the expected invariant. Check for other errors, then review the substitution and bounds.

**Setup failures** can affect either mode. Unsupported platforms without `JAVA` and checksum failures explicitly exit 3. Shell, Git, download and
extraction failures can return other codes. Read the message before interpreting a number. Fix prerequisites or connectivity, use a fresh
writable cache if needed and rerun. Keep checksum verification enabled.

### Investigate drift

The checker collapses whitespace runs to one space and looks for each literal snippet anywhere in its file. Matching text cannot establish
control flow or rule out an extra writer. Review the listed commits and working tree changes. They are advisory and cover only files in the TSV.
Also inspect new migrations, writers and uses of `throughDaemon`, `searchPublication` and `recordSearchChange`.

The baseline is the last commit changing the literal `- Synced:` line in the [coverage record](#coverage-record), even after a squash. The
embedded hash identifies the inspected code. If history is too shallow to identify the commit and its parent, run `git fetch --unshallow` and
retry. An unknown or missing baseline leaves a review gap even on exit 0.

### Investigate a counterexample

For each transition, find the action in the `.tla` file and use the first column of `code-facts.tsv` to locate the implementation.
Could the code take that step from that state? If every step is possible, report the sequence and player harm. Reproduce it when possible.
Fix product code only when asked. If a step is impossible, correct the model, explain the mismatch and rerun. Never weaken a promise to pass.

For generation failures, use a disposable database and `npm run searchd:build`. Follow the [snapshot guide](../../../docs/agents/database.md#build-a-snapshot-directly).
Run `npm run searchd:snapshot`, then `npm run searchd:snapshot -- --stock-only`. Expect `previousGeneration` to match the build and
`generation` to change. Inspect the file with `apps/api/searchd/target/release/lcb-search check --snapshot apps/api/searchd/target/search.lcb-snap.bin`.
Use the [daemon tests](../../../apps/api/test/search-daemon.test.ts) to replay client, restart or reload failures.

## What TLC checks

The models run separately. A pass means TLC found no invariant violation (including `TypeOK`) or deadlock within the configured bounds. It cannot
establish that the code implements the models, that publication completes or that a player gets an answer.

### Publication and fallback

[Publication.tla](Publication.tla) tracks which changes a publication covers. When a refresh is needed, the [import](../../../apps/api/src/db/import-run.ts)
saves the data, revision and run together. The [publisher](../../../apps/api/src/db/publish-search.ts) captures the publication row once under an advisory
lock. If it reads revision 4 and a shop changes a price at revision 5 during the build, confirming 4 must leave 5 pending.

- **AuthorizedPromotion.** The standby's reported generation must match both the saved generation and the installed file. The publisher tries it
  when the primary is unreachable or mismatched.
- **CompatibleStock.** A stock refresh requires matching generations in Postgres, on disk and on the chosen reader and no pending full change at
  the captured revision. Otherwise the copied card data could be obsolete. Rebuild or hold the full build.
- **ConfirmedReload.** The socket must confirm the candidate before rename and confirm the installed file before acknowledgement.
  Check both reload reports and follow-up pings in code. A ping only describes that instant.
- **VerifiedRevision.** Acknowledge only the captured target if the previous published revision still matches. The
  [before-update trigger](../../../apps/api/drizzle/20261212011052_published_generation/migration.sql) clears a reused generation on a legacy advance so
  the old file cannot authorize new work.
- **FirstPublication.** The [dating trigger](../../../apps/api/drizzle/20261212050803_import_publication/migration.sql) dates an import once,
  at the first confirmed publication covering it. Failures and earlier revisions leave it undated. Replay preserves that date.
- **AuthorizedAnswer.** Tables and answers from either reader, including direct name lookups, must match the verified generation read when
  `revision = published_revision`. A later import cannot revoke an earlier read.
- **ReleaseKeepsFile.** The [release steps](../../../docs/agents/server.md#the-live-services) run the same publisher on a file and a temporary
  daemon of their own. Until it confirms, the site's file stays as it was, so the site's daemon can restart from it and still answer, unless the release
  changed the snapshot format or the daemon's message version.
- **FallbackPolicy.** If publication is still pending or unverified, or the lookup ultimately fails, the model selects `postgres` by default or
  `unavailable` with `LCB_SEARCH_FALLBACK=off`.

[Publication.cfg](Publication.cfg) allows two changes and two attempts by one publisher at a time. This exposes concurrent imports, interruption,
replay and legacy advances. Generation zero means unverified in this model. Fresh generations identify builds. `confirmations` records targets
and prior revision matches. Attempt numbers stand in for dates. `permitted` remembers one request's final publication read. The model allows
either reader's reply and either fallback setting. It omits polling, reader races and elapsed time.

`StartRelease` starts the temporary daemon on the site's file or, after a format change, on a direct build. `aside` marks a publisher working
through it. No request in the model asks that daemon. `MoveRelease` puts the new file in the site's place under that path's lock, which every
publisher to that path holds throughout. Without the lock, the move could swap the file under a stock refresh that already checked it.

The publisher tries to bring the other reader up to date from the installed path after publication or on an idle run. Failure leaves publication intact.

### Snapshot handoff

[SearchSnapshots.tla](SearchSnapshots.tla) models one Node process, one daemon and default fallback. It checks consistency separately from authorization.

- **OneSnapshotPerAnswer.** Every reply used by the successful attempt must match its tables' snapshot. Otherwise shop or rule numbers could
  select the wrong stock or cards.
- **NoOlderThanServed.** Each reply used in a daemon answer must be at least as new as the newest snapshot already served from that reply's path
  when the search began. Per-path history survives switches and restarts so players do not see superseded stock.
- **GenerationNamesOneSnapshot.** Equal generations imply identical data across all paths and writes.
  Reusing a generation for different stock would let a mixed answer pass.

Compare generations only for equality. Each path lock orders atomic renames at that path. Writers at different paths can overlap. A later write
need not contain newer Postgres rows. The model gives every write distinct data. A byte copy keeps its identity. So does a private candidate when
the publisher moves it under the destination lock. Manual rollback to an older file is outside the model.

Each [build](../../../apps/api/searchd/src/builder/mod.rs) and [stock update](../../../apps/api/searchd/src/stock_update.rs) calls
[Generation::mint](../../../apps/api/searchd/src/format.rs) for 32 random OS bytes encoded as 64 lowercase hex digits. The model assumes successful draws
never repeat. A random source error stops the write. The clock, old header and path history in `BuildGeneration` exist for mutants.

Counters on separate paths can collide. A full build can replace a missing or unreadable file while the old mapping is still live. Falling back
to the clock can reuse a name when time repeats or moves backwards. A stock update needs a readable base to copy the card data.

Separate configs keep exploration tractable. See each file for restart, socket drop, meta read and clock bounds. Neither model orders generations.

- [SearchSnapshots.cfg](SearchSnapshots.cfg) lets two searches share and replace a cached tables promise on one path. A build unlocks before
  requesting reload. A stock update holds the lock through reload. Their requests can cross.
- [Paths.cfg](Paths.cfg) follows one search across two paths, one build, file loss, candidate installation and owner reloads. The second path may
  start with its own file, a copy or nothing.
- [Mint.cfg](Mint.cfg) omits searches so two builds and a stock update can expose collisions on two paths.
  Both files can be missing or unreadable. This also exercises failure to mint a generation.
- [Chart.cfg](Chart.cfg) isolates one search and one stock update for mutants only.

No run combines two searches with file loss or a stock update with owner reloads. [Reload](../../../apps/api/searchd/src/serve/mod.rs) serializes open
and swap so a slow reload cannot overwrite a newer one. A failed open or [unsent reload](../../../apps/api/searchd/src/protocol.rs) can leave the daemon
on an earlier snapshot despite a successful write. A reply already computed can arrive after a swap.

**Why helpers need `gen`.** Compile on snapshot A. The owner reloads another path serving B. Run a helper without `gen`. Reload A before
the final `search`. Its check passes even though the helper used B. The `helper sent without gen` mutant targets A → B → A in `Paths.cfg`.
[Rust](../../../apps/api/searchd/src/serve/handle.rs) accepts calls without `gen`. With `gen`, it must check the generation and answer
from the same load of `State.current`.

## Check the production paths

### Which reader can answer?

- [Settings](../../../apps/api/src/lib/env.ts) are read before the transaction check. Without `LCB_SEARCH_SOCKET`, the client goes directly
  to Postgres even with `off` or a standby configured. A configured but unreachable socket follows the failure policy.
  A `PgAsyncTransaction` also bypasses the daemon with valid settings. Invalid daemon settings can throw before that bypass.
- The [client](../../../apps/api/src/db/search/daemon-client.ts) checks publication before trying either reader. It reads it in a
  [pool of its own](../../../apps/api/src/db/client.ts), so lookups that fill the pools in Postgres can't hold up the daemon's. It can briefly poll for stock only with a standby,
  a saved generation and enough time. A pending full change skips polling. The 200 ms suggestion route has too little time to poll.
  A pending or unverified final read sends no lookup to either reader. A request already authorized before an import may still finish.
- Even with fallback off, a paired lookup may try the other reader with the same generation. This is independent of publisher
  promotion. Only Postgres fallback lets the client temporarily skip a silent reader. A stats probe cannot authorize an answer.
- The [health check](../../../apps/api/src/lib/health/daemon.ts) searches each reader directly with the published generation. It shares the cached
  tables but bypasses reader choice and fallback, and its result never reaches a player.

### Can calls mix snapshots?

- [Meta](../../../apps/api/searchd/src/serve/clients.rs) returns tables and generation from one load. Check the reply and tables against
  the authorized generation and require one boolean arrival flag per shop. `withTables` retries only stale generations, up to
  three attempts per invocation. It drops the matching promise and recompiles on accepted tables. Failed table reads also clear their promise.
  A [socket close](../../../apps/api/src/db/search/daemon-connection.ts) fails waiting calls and clears the cache. Clearing saves retries.
  Generation checks protect correctness. The snapshot model allows rejection of any successful tables read as stale.
- Every reply carries the version of the messages, `MESSAGES` in [handle.rs](../../../apps/api/searchd/src/serve/handle.rs). The client
  treats a good reply with another version as a failed reader, so a daemon from another release can't answer. `stats` isn't checked,
  so publishing to such a daemon still works, with a warning if it was told to reopen the whole file. Raise both constants when a request, a reply or a row changes.
- The snapshot model uses one helper and one final call to expose a split answer. A real [Query](../../../apps/api/src/db/search/daemon-search.ts)
  can stop without sending anything or send up to three helpers (`regex_check`, `tags`, `distances`) and `search`.
  All use the `send` that adds `gen`. Count `meta`, probes, retries and other readers separately.
  [Suggestions and cardsAnswerReads](../../../apps/api/src/db/search/suggest.ts) skip tables and pass the generation directly to the ranker.

### What reaches the player?

- Socket wait errors can trigger fallback. So can a daemon that gives up on its half of the time, as it does with more searches
  than it can run. A search with a regular expression then stays `too-slow`, as four slow ones would hold every place on Postgres.
  So does any search nested too deep for the daemon to read, which would otherwise always run on Postgres.
  `throughDaemon` rethrows errors matching `isTimedOut` unless the paired reader budget was shortened
  and request time remains. With fallback enabled this lets [suggestions](../../../apps/api/src/db/search/suggest-endpoint.ts) try Postgres within 200 ms.
  Timeouts can yield empty suggestions or `too-slow` on search. The snapshot model separates timeout from fallback without measuring time.
- The models' `postgres` state represents the choice to try Postgres. In code, `throughDaemon` returns `undefined` and the
  [caller](../../../apps/api/src/db/search/engine.ts) can try the whole lookup. The [queue](../../../apps/api/src/db/search/search-endpoint.ts) can still return `busy` and Postgres can fail.
- With fallback off, a daemon whose workers are all busy counts as out of time, not as unavailable. The client asks for
  `stats` once the player's time is up to tell the two apart. That reply authorizes nothing.
- With fallback off, unresolved publication or a final non-timeout error reading publication or using the daemon raises `DaemonUnavailable`.
  Both routes return [503 with no-store](../../../apps/api/src/app/api/daemon-failure.ts). [Outage tests](../../../apps/api/test/search-outage.test.ts)
  also cover separate 503s for invalid settings and connection failures.

Use [local Postgres and a built daemon](../../../docs/agents/testing.md#running-tests) for
[publication and standby tests](../../../apps/api/test/search-publication.test.ts) and
[daemon comparisons with Postgres](../../../apps/api/test/search-daemon.test.ts), including reader failures and reloads. Set `LCB_SEARCH_DAEMON_TESTS=required`
to catch skips. Check [publication dates](../../../apps/api/test/import-stock.test.ts) and [delivery alerts](../../../apps/api/test/check-stock.test.ts) separately.
TLC cannot check which saves need a refresh, snapshot contents, matching, ranking or how often a lookup falls back.

Follow the [import guide](../../../docs/agents/database.md#refresh-search-after-an-import). Rehearse
[pending publication and replay](../verify-localcardboard/features/search-daemon.md#check-a-pending-publication),
[daemon recovery](../verify-localcardboard/features/search-daemon.md#stop-the-daemon-and-recover) and
[standby operation](../../../docs/agents/server.md#check-the-search-standby). Verify actual replies, headers and logs for
[search](../verify-localcardboard/features/search.md) and [suggestions](../verify-localcardboard/features/suggest.md).

## Update the model when you change covered code

1. [Review drift](#investigate-drift) since the sync commit, including changes the snippets missed. Trace each affected action and invariant.
2. Model the new behavior at the code's atomic boundaries. For example, split `SendsCall` if the daemon loads `State.current` twice so a reload
   can intervene. Update `code-facts.tsv` to match. [CI path tests](../../../apps/api/test/ci-change-detection.test.ts) also use the file column to check
   daemon test selection. No workflow runs these models.
3. Change a property only when the promise changes deliberately. Record both versions and evidence in a guide, test or commit message.
4. Update affected mutants so each still introduces its named mistake. Run both modes in order. Only after both pass and you confirm the models
   still match production, update the `- Synced:` line below, even if the models needed no edits. Commit it with the covered change or afterward.

## Coverage record

- LCB-302 replaced clock-based generations with random names and limited the ordering in `NoOlderThanServed` to each path.
- Covered code: the files and lines in `code-facts.tsv`.
- Synced: Dec 26, 2026. Reviewed the covered files of `main` at `a5091b6f1e0bde09b42a7bb641835ffd437ef071` with the LCB-521 changes on top, reopened readers and `MESSAGES` 3 included. One model changed: in `Publication.tla`, `CheckBase` can find the file damaged when the run may build in full, and then builds in full. A reload runs alone under `state.reloading` and stores one snapshot. It has four outcomes. A request with `whole` opens and checks all of the file. Otherwise the file already served (same device, inode, length and generation) loads nothing. A file whose directory names the card sections the daemon holds, checksum for checksum, keeps that `Arc<CardPart>` and checks only the stock tail and `meta_json`. Any other file is opened and checked whole. The models take the third for the file's own snapshot. That holds only while the held bytes still match the checksums they passed when opened. A stock update checks the old file's `meta_json` before using it, and reads every copied card section back before the rename. So it fails on a file damaged there, and its rewrite replaces damaged stock.
- Not modelled: damage after a file was written or opened. An equal generation or checksum doesn't show it.
  - **On disk.** A plain reload, and the publisher's check in a run that may not build in full, read only the header. The next stock update, a run that may build in full or a daemon start finds the damage.
  - **In what a daemon serves.** It maps the file it opened, so it serves later damage to that file, even once a stock refresh has replaced it. No check reports that. A run that may build in full ends it by having each reader open the installed file whole, before the revision is acknowledged for the reader it publishes through. A second reader that misses this gets a warning. It is asked for the whole file again by the next such run, or by any run that finds it on another generation than the last published one.
  - **On the disk alone.** A check that reads the page cache can miss it.
