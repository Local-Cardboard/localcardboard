---
name: verify-localcardboard
description: Verify search, suggestions, card details, shop prices, clicks, shops, stock, decks, health, migrations and API changes on a disposable copy of Local Cardboard. Use the player commands or HTTP routes and save evidence.
---

# Verify Local Cardboard

`src/tools/lcb-verify.sh` runs every step. The feature files call it `$V`. Run it from the checkout:

```sh
V=src/tools/lcb-verify.sh
$V help
```

Each checkout has a run of its own, named for the checkout's whole path, so checkouts with the same folder name never share one. Agents in the same checkout share its run. Start with `$V doctor`. Its `run folder` line names the run's folder and its `database` line the copy. Leave another agent's run alone.

## Launch

Run `bun install --frozen-lockfile` first. Launch normally copies the `localcardboard` development database from Postgres on `/var/run/postgresql`, port 5432. To use a private Postgres server, export its socket directory as `PGHOST` and its port as `PGPORT`. Keep both set through cleanup so the site, the snapshot builder and the database commands all use the same server.

The daemon needs `cargo`. The site needs Linux `ss` from iproute2.

```sh
$V launch --daemon --web
```

Wait for `$V doctor` to show the copy, the daemon's generation and a site searching on that daemon. Omit `--web` or `--daemon` if the recipe allows it. Use `--empty` for shops without cards. Use `--fresh` only if the development database is missing. It downloads card data, shares the machine's Scryfall allowance and generates stock.

The daemon needs card data to build a snapshot. For a new `--empty` copy, leave off `--daemon`.

Linux limits the daemon's socket path to 107 bytes, including the run folder and `/search.sock`. If it is too long, choose a shorter absolute path for `LCB_VERIFY_HOME` and export it for the whole run. If you already launched a Postgres copy, finish it with `$V cleanup` before changing the folder.

The dev site asks the daemon only when it started after the daemon. `launch --daemon --web` starts them in that order. Doctor flags a site that started first, and `$V web start [prod]` starts it again.

Launch records the Postgres cluster, database and owner IDs in the run's `state` file as soon as it creates the copy. Relaunch keeps a matching copy, runs migrations, seeds data according to the flags you pass now and starts the requested services.

Both `--empty` and `--fresh` load shops only if there are none. `--fresh` imports cards, prices and tags and generates stock only if there are no printings. If an import stopped after loading printings, relaunch skips those steps and can leave data incomplete. Run `cleanup`, then `launch --fresh` to start over.

Doctor and launch compare each applied migration's name and SQL hash, in order, with the checkout's. If the copy lacks only the checkout's later migrations, doctor says `STALE` and `launch` applies them. On `CHANGED`, `DIVERGED` or `AHEAD`, launch stops before migrating and keeps the copy. Go back to the migrations it applied, or run `cleanup` and the printed launch command for a new copy. It keeps the original `--empty` or `--fresh` choice. If the source of a clone also differs, use `--empty`.

## Doctor

Check the copy's migrations, card date, row counts, commit and search path before trusting a result. Run `$V doctor` again after a failure.

- For `STALE` migrations, run `$V launch` again. For `CHANGED`, `DIVERGED` or `AHEAD`, see [Launch](#launch). An empty copy cannot prove a card lookup.
- If the running production site is stale, run `$V web prod`.
- If the daemon build is stale, run `$V daemon stop` and `$V daemon start`. A stock refresh can leave the full build time unchanged. Check both times. Doctor checks the process and build. Use [health](features/health.md) to check the published generation.
- On `NOT OURS`, leave the socket alone. A different daemon answered there. Daemon starts, snapshot refreshes, new sites and commands refuse to use it. On `DOWN`, check the log for the failed service. A search can still succeed through Postgres.

## Drive

Choose a [feature recipe](features/README.md). Use `$V search` for searches, `$V run <label> -- <command>` for other actions and `$V sql <label> '<statement>'` to check stored rows. For the full command list, run `$V help`.

### Production site

Use the production site for HTTP checks and timings. Read the URL again after each restart. Use Bash and jq for the recipes. Use `curl -q` to ignore local settings such as following redirects. The dev site compiles on the first request and runs slower code.

- `$V web prod` builds every time it runs. The build's output goes to `build.log` in the run folder.
- `web prod` records the build ID and a hash of `src`, the hidden tags, land lists and build settings. If any change, even without a commit, `doctor` and `web status` say `STALE` and exit 1 while the production site runs. An unknown build ID gives the same warning. `web start prod` refuses a stale build, even with the site stopped. Run `$V web prod` to rebuild. The dev site recompiles on demand.
- Both kinds of site write to `web.log` in the run folder, and each start empties it first.
- A restart keeps the run's port while it is free. If another site takes it first, the command tries the next free port and prints the new URL. Both start and status check that the process listening there belongs to this run.
- `$V web prod` and `npm run bench:suggest` both rewrite the checkout's `.next`. Run `$V web stop` before the bench, and `$V web prod` again after it.
- `web start` passes each `NAME=value` pair to the site's process and nowhere else, so a value can be a secret. The state file, the doctor line, the command's output and the evidence hold its name only. The next start drops the pairs.
- A start with pairs counts as up once the port answers with any status, since a broken setting may answer 500 on purpose. A plain start waits for `/api/suggest?q=` to answer 200.

### Tell which search path answered

- Every evidence file from `run`, `search` and `sql` has a `search daemon:` line. `none in this run` means Postgres answers everything. `sent N replies during this command (counts busy and error replies too)` records how many replies the daemon sent (including `busy` or error replies that fell back to Postgres, and excluding `reload` replies). Pair it with `LCB_SEARCH_FALLBACK=off` or check stderr and `web.log` for fallback warnings to prove the daemon supplied the result. `not answering on <socket>` means Postgres answered.
- A socket failure writes `can't reach the search daemon at <socket> (<code>). Trying Postgres instead (said once a minute)` to stderr. Pending work can give `sent 0 replies` with `search publication is pending or unverified`. The app checks Postgres before it asks the daemon. For a command, the warning is in the evidence file. For the site, it is in `web.log` in the run folder, at most once a minute.
- `LCB_SEARCH_FALLBACK=off` in front of a command turns a daemon failure into an error. Use a valid search that needs the daemon and check for replies. A refusal before search or a Postgres-only route such as card details cannot prove this. For the production site, use `$V web start prod LCB_SEARCH_FALLBACK=off`.
- A site request can land in the next command's count. Read `$V daemon` before and after it. The second served count, minus the first, minus 1 for the first read itself, is what the daemon answered.

### Rules for driving

- Imports through `$V run` use the run's daemon and snapshot. Check the [publication result](../../../docs/agents/database.md#refresh-search-after-an-import). Replay the file after a failed stock refresh if the generations still match. A held full build exits 1 after commit. It needs an explicit [publication](../../../docs/agents/database.md#publish-pending-imports) or one import with `LCB_SEARCH_FULL_BUILD=allow`. After direct SQL edits or `dev-stock`, use `$V daemon snapshot --stock-only` for shops or stock and `$V daemon snapshot` for other search data.
- `$V run` refuses `npm test`, because tests reset the tables they touch ([testing](../../../docs/agents/testing.md)). Run the tests outside lcb-verify.
- Never drive `localcardboard` itself, the dev site on port 3000, or a daemon that this run didn't start.
- Put a whole search in single quotes, so the shell keeps `!`, quotes, brackets and `>`.
- The imports, `launch --fresh`, `scryfall:search`, `scryfall:get` and `side-by-side` without `--ours` call Scryfall or MTGJSON. Read [data sources](../../../docs/agents/data-sources.md) before you run one.

## Evidence

Cite the numbered files in `evidence/` in doctor's run folder. Include the following evidence.

- **The player's path.** Run the player's command or HTTP request. A direct module call, test route or internal setter cannot verify that path.
- **The action and the result.** Keep the step that acted and a step that shows the state after it: a search after a write.
- **Side effects.** Read the rows a write changed back with `$V sql`.
- **The search path.** Cite the `search daemon:` line, and the fallback warning when there is one.
- **Every entry point.** Cover each entry point the feature file lists. Report one you left out as not verified, with the reason.
- **Real data.** Use the real database engine and the real card data. Made-up stock is the one stand-in, until shops send real stock (M4). Nothing is mocked.

When the data lacks something a journey needs, report the failure and add the reason to that feature's Gotchas. Never weaken a journey to make it pass.

## Cleanup

```sh
$V cleanup
```

If ownership cannot be verified, launch and cleanup stop and keep the run files. Check `PGHOST`, `PGPORT` and `LCB_VERIFY_HOME` against the original launch. A missing state file or a run from before these IDs were recorded needs manual review. Leave the database alone unless you can independently identify it as your disposable copy.

Remove any input files you made in the run folder. Cleanup drops the copy and removes the snapshot, state and logs. It keeps the evidence and the socket lock file. A daemon starting at the same time must take that same lock. Cleanup and `$V daemon stop` remove a socket only if they hold the lock and the connection is refused. Otherwise they say `left <socket> in place`.

Run cleanup after every attempt, a failed one too. Read the logs in the run folder before cleanup when a step failed: `migrate.log`, `seed.log`, `searchd-build.log`, `snapshot.log`, `searchd.log`, `build.log` and `web.log`.

### Older runs

Earlier versions used just the checkout folder's name. Two checkouts with the same name could share a copy. Doctor lists any such copy or state file under `older run`. The current script leaves it alone.

Clean up an older run only if it is yours and nobody else uses it. Check each `WEB_PID` and `DAEMON_PID` in its `state` file with `ps -o pid,pgid,args -p <pid>`. A PID can be reused. Stop only a process group you can identify as yours with `kill -TERM -- -<pgid>`. Drop only the older copy with `dropdb <database>`. Keep its `evidence/` when removing the old state and build files.
