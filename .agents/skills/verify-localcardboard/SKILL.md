---
name: verify-localcardboard
description: Drive the real Local Cardboard app the way a player does and prove a change works. Covers the search command, name suggestions and the `/api/suggest` endpoint, and the deck check. Runs on a throwaway copy of the card database, with the Rust search daemon or Postgres answering searches, and keeps every step as evidence. Use after changing search, suggestions, stock, shops, the search daemon, a migration or the API, or when asked to verify, prove or show that something works in the real app and not only in tests.
---

# Verify Local Cardboard

`src/tools/lcb-verify.sh` runs every step. The feature files call it `$V`. Run it from the checkout:

```sh
V=src/tools/lcb-verify.sh
$V help
```

Each checkout gets one run, named after the checkout's folder:

- a copy of the development database, `lcb_verify_<checkout>`,
- a search daemon on its own socket, when you ask for one,
- a site, dev or production, on a free port from 3100 to 3199, when you ask for one,
- a run folder, `~/lcb-verify/<checkout>/`, with the evidence in `evidence/`.

Two checkouts run side by side without sharing anything. Two agents in one checkout share one run, so never drive a run that another agent started.

## Launch

Launch needs Postgres on `/var/run/postgresql` with the `localcardboard` development database, `bun install --frozen-lockfile` done, and `cargo` for the daemon.

```sh
$V launch --daemon --web
```

This copies `localcardboard` (about 4 s) and migrates the copy. It builds the daemon (24 s the first time, about 1 s after that), writes the daemon's snapshot of the copy (about 5 s), and starts the daemon. Then it starts the dev site and runs `doctor`. The run is ready when the command exits 0 and doctor prints these lines:

```
search     daemon pid <pid> on <run folder>/search.sock, snapshot generation <generation> (<size> MiB), <n> requests served
           stock read from Postgres at <UTC time>, full build read at <UTC time>
dev site   http://127.0.0.1:<port> (pid <pid>, this checkout's), searching on daemon
```

Leave out what you don't need:

- `$V launch` makes only the database. Postgres answers every search.
- `--daemon` adds the search daemon. `--web` adds the dev site, which serves `/api/suggest`.
- `--fresh` downloads the card data from Scryfall and MTGJSON and makes up stock. Use it only when `localcardboard` is missing. It takes many minutes and shares the machine's one Scryfall request a second (decision 139).
- `--empty` makes the tables and the 16 shops, with no cards.

The dev site asks the daemon only when it started after the daemon. `launch --daemon --web` starts them in that order. Doctor flags a site that started first, and `$V web start [prod]` starts it again.

Running `launch` again keeps the database and only migrates it. Run `cleanup` first for a fresh copy.

## Doctor

`$V doctor` reads only. Run it first, and again whenever anything looks off. It exits 1 when the database is missing or stale, the copy has no printings, the `search` line flags a problem, or the site is down or started before the daemon.

- `database`: the run's database, how it was made, and the migrations applied of those in the checkout. `STALE` means the copy lacks some of the checkout's migrations. Run `launch` again.
- `rows`: printings, shops and stock lines. A copy has all three above 0.
- `card file`: the date of the Scryfall card file the printings came from.
- `commit`: shown only when the checkout's commit moved after launch.
- `search`: `Postgres only`, or the daemon's pid, socket, snapshot generation, snapshot size and requests served. The next line says when the loaded snapshot read its stock from Postgres, and when its last full build read Postgres. Each time is taken just before the read, so it never makes the stock look newer than it is. `$V daemon snapshot --stock-only` moves only the stock time when there is a verified base and no full build pending. Otherwise it builds both. `$V daemon snapshot` moves both, to the same time. A daemon built before these times existed shows `unknown`. `DOWN` means nothing answers on the socket, so Postgres answers with a warning. `STALE` means a file in `searchd/` or `src/db/search/` changed after the daemon was built. Run `$V daemon stop`, then `$V daemon start`. `NOT OURS` means another process answers on the run's socket.
- `dev site` or `prod site`: its URL, its pid, the search path it uses, and the names of any settings `web start` gave it. On `DOWN`, read `web.log` in the run folder. `site not running` means no site was started, or `web stop` stopped it.

## Drive

Read [`features/README.md`](features/README.md), then follow the recipe in the feature's own file. These are the commands:

| Command | What it does |
| --- | --- |
| `$V search <args>` | `npm run search` on the run's database |
| `$V run <label> -- <command>` | any command except the tests, with the run's `DATABASE_URL`, and its `LCB_SEARCH_SOCKET` once the daemon was started |
| `$V sql <label> '<statement>'` | one SQL statement on the run's database |
| `$V daemon` | the daemon's doctor line |
| `$V daemon stop`, `$V daemon start` | stop or start the daemon; the run keeps sending searches to its socket |
| `$V daemon snapshot [--stock-only]` | rebuild the snapshot from the run's database and load it without a restart |
| `$V web` | the site's doctor line |
| `$V web prod` | stop the site, run `next build`, and serve the production site on the run's port |
| `$V web dev` | stop the site and serve the dev site on the run's port |
| `$V web start [prod] [NAME=value ...]` | start the site again with no build; the pairs hold for this start only |
| `$V web stop` | stop only the site; the database, the daemon and the evidence stay |
| `$V env` | the run's variables for your own shell: `eval "$($V env)"` |

### Production site

Check over HTTP, and take every time, on the production site. The dev site compiles on the first request and runs slower code.

- `$V web prod` builds every time it runs. After a code change, run it again: `web start prod` serves the old build. The build's output goes to `build.log` in the run folder.
- Both kinds of site write to `web.log` in the run folder, and each start empties it first.
- A restart keeps the run's port while it is free. Otherwise the command prints the new one.
- `$V web prod` and `npm run bench:suggest` both rewrite the checkout's `.next`. Run `$V web stop` before the bench, and `$V web prod` again after it.
- `web start` passes each `NAME=value` pair to the site's process and nowhere else, so a value can be a secret. The state file, the doctor line, the command's output and the evidence hold its name only. The next start drops the pairs.
- A start with pairs counts as up once the port answers with any status, since a broken setting may answer 500 on purpose. A plain start waits for `/api/suggest?q=` to answer 200.

### Tell which search path answered

Search and name suggestions go to the daemon when `LCB_SEARCH_SOCKET` is set. When the daemon can't answer, Postgres answers instead (decision 159).

- Every evidence file from `run`, `search` and `sql` has a `search daemon:` line. `none in this run` means Postgres answers everything. `sent N replies during this command (counts busy and error replies too)` records how many replies the daemon sent (including `busy` or error replies that fell back to Postgres, and excluding `reload` replies). Pair it with `LCB_SEARCH_FALLBACK=off` or check stderr and `web.log` for fallback warnings to prove the daemon supplied the result. `not answering on <socket>` means Postgres answered.
- A fallback writes `can't reach the search daemon at <socket> (<code>); Postgres answers instead (said once a minute)` to stderr. For a command, it is in the evidence file. For the site, it is in `web.log` in the run folder, at most once a minute.
- `LCB_SEARCH_FALLBACK=off` in front of a command turns a daemon failure into an error. A command that succeeds with it was answered by the daemon. The setting reaches the site only through `$V web start LCB_SEARCH_FALLBACK=off`.
- A site request can land in the next command's count. Read `$V daemon` before and after it. The second served count, minus the first, minus 1 for the first read itself, is what the daemon answered.
- The deck check reads Postgres only.

### Rules for driving

- Drive what a player touches: the search, suggest and deck commands, or `/api/suggest` on the production site. Calling a module from a script proves the function, not the feature.
- Imports through `$V run` use the run's daemon and snapshot. Check the [publication result](../../../docs/agents/database.md#refresh-search-after-an-import). Replay the file after a failed stock refresh if the generations still match. A held full build exits 1 after commit. It needs an explicit [publication](../../../docs/agents/database.md#publish-pending-imports) or one import with `LCB_SEARCH_FULL_BUILD=allow`. Use `$V daemon snapshot` after direct SQL edits.
- `$V run` refuses `npm test`, because tests reset the tables they touch ([testing](../../../docs/agents/testing.md)). Run the tests outside lcb-verify.
- Never drive `localcardboard` itself, the dev site on port 3000, or a daemon that this run didn't start.
- Put a whole search in single quotes, so the shell keeps `!`, quotes, brackets and `>`.
- The imports, `launch --fresh`, `scryfall:search`, `scryfall:get` and `side-by-side` without `--ours` call Scryfall or MTGJSON. Read [data sources](../../../docs/agents/data-sources.md) before you run one.

## Evidence

The evidence stays in `~/lcb-verify/<checkout>/evidence/`, numbered in the order you made it:

- `NN-<label>.txt` for each `run`, `search`, `sql` and `daemon snapshot`: the command, the database, the commit, the time, the `search daemon:` line, the exit code, stdout and stderr.

A proof shows these things:

- **The player's path.** Use the commands and endpoints a player uses. Test-only endpoints and internal setters prove nothing about the feature.
- **The action and the result.** Keep the step that acted and a step that shows the state after it: a search after a write.
- **Side effects.** Read the rows a write changed back with `$V sql`.
- **The search path.** Cite the `search daemon:` line, and the fallback warning when there is one.
- **Every entry point.** Cover each entry point the feature file lists. Report one you left out as not verified, with the reason.
- **Real data.** Use the real database engine and the real card data. Made-up stock is the one stand-in, until shops send real stock (M4). Nothing is mocked.
- **Files, not memory.** Cite evidence files by path.

When the data lacks something a journey needs, report the failure and add the reason to that feature's Gotchas. Never weaken a journey to make it pass.

## Cleanup

```sh
$V cleanup
```

Cleanup stops the site's process group and the daemon's process group, found by the PIDs in the run's state file, and only when they still run from this checkout. It drops the run's database and deletes the snapshot, the socket, the logs and the state file. It keeps `evidence/` and prints `evidence kept in <path>`.

Run cleanup after every attempt, a failed one too. Read the logs in the run folder before cleanup when a step failed: `migrate.log`, `seed.log`, `searchd-build.log`, `snapshot.log`, `searchd.log`, `build.log` and `web.log`.

## Helpers

`src/tools/lcb-verify.sh` is the one helper. It is executable, and `$V help` prints its usage.
