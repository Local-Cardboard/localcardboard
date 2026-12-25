---
name: verify-localcardboard
description: Verify search, suggestions, card details, shop prices, clicks, shops, stock, decks, health, migrations and API changes on a disposable copy of Local Cardboard. Use the player commands or HTTP routes and save evidence.
---

# Verify Local Cardboard

Choose a recipe in [Player journeys](../../../docs/agents/journeys.md). Follow its preconditions and cover every listed entry point.

## Launch

Use Bash at the checkout root with [dependencies installed](../../../docs/agents/git.md#worktree-setup-and-shared-hooks), Node 26, jq and Postgres with PostGIS. The daemon needs `cargo` and the API server needs Linux `ss` from iproute2.

The launcher runs commands in `apps/api`. Its `web` commands, `dev site` and `prod site` labels and `web.log` all refer to the API server. The player [site](../../../GLOSSARY.md#product-and-people) runs separately in `apps/web`. Paths passed to `$V run` are relative to that directory. Use absolute paths for input files you create.

Launch normally clones `localcardboard` on `/var/run/postgresql`, port 5432. For a private server, first export its socket directory as `PGHOST` and port as `PGPORT`. Keep both and `LCB_VERIFY_HOME` unchanged through cleanup.

```sh
V=apps/api/src/tools/lcb-verify.sh
$V doctor
```

Check the run folder and database. `MISSING` (exit 1) is normal before first launch. The full checkout path identifies the run. Agents in one checkout share it. Leave another agent's run alone. Never drive the source database, the shared API on port 3000 or a daemon this run didn't start.

```sh
$V launch --daemon --web
```

While the dev site is connected to `localcardboard`, the first launch after its data changes takes about a minute and keeps a second copy, `lcb_verify_kept_<hash>`. Later launches clone that copy in under a second. It belongs to every run, so leave it alone. A write made in the 20 seconds before launch can be missing, or an older one if another Postgres role's session is still in a transaction.

Start each recipe from this baseline unless its preconditions say otherwise. Launch ends with doctor. Require exit 0. Check migrations, commit changes, card file date and row counts. Use real cards and made-up stock at pilot shops.

Check `search` for the PID and socket of this run's daemon. It should say `answered a stats probe`. Confirm `dev site` says `search configured for daemon`. That records the API server's settings at startup. [Prove the search path](#prove-the-search-path) separately.

- For shops without cards, use `$V launch --empty`. Leave off `--daemon` until there is card data.
  The [first migration](../../../apps/api/drizzle/20261028034101_enable_extensions/migration.sql) runs `CREATE EXTENSION IF NOT EXISTS` for `postgis` and `pg_trgm`. Both must be available on the server. The launch role needs permission to install any extension the new copy didn't inherit from `template1`. `CREATEDB` alone may be insufficient, especially for PostGIS. If `migrate.log` shows an extension permission error, have the administrator install that extension in the verified copy and rerun `$V launch --empty`.
- Use `--fresh` only if the source is missing. It downloads cards, prices and tags and generates stock. Read the [external request rules](../../../docs/agents/data-sources.md) first. All runs share the machine's Scryfall allowance.
- For a socket path over 107 bytes, clean up any existing copy you own before exporting a shorter absolute `LCB_VERIFY_HOME`. Changing the folder leaves the database name unchanged.

### Launch two copies together

Use this to check that runs stay apart. Clone two checkouts with the same folder name. Clones keep their own Git hooks and hold only committed work.

```sh
V=apps/api/src/tools/lcb-verify.sh
TWO=$(mktemp -d "$HOME/lcb-two.XXXXXX")
for n in one two; do
  git clone -q . "$TWO/$n/site"
  (cd "$TWO/$n/site" && bun install --frozen-lockfile)
done
on() { (cd "$TWO/$1/site" && "$V" "${@:2}"); }
launch() { on "$1" launch --empty --web > "$TWO/$1.log" 2>&1; }
mark() { on "$1" sql mark "UPDATE shop SET name='Copy $1' WHERE slug='trade-routes-tulsa'"; }
check() {
  on "$1" doctor || echo "doctor FAILED for $1"
  on "$1" sql marker "SELECT current_database(), name FROM shop WHERE slug='trade-routes-tulsa'"
  local base=$(on "$1" web status | awk '/^dev site / {print $3}')
  on "$1" run marker -- curl -qfsS "$base/api/shops" | jq -r '.shops[] | select(.slug=="trade-routes-tulsa") | .name'
}
launch one & launch two & wait
mark one; mark two
check one; check two
```

Require no `FAILED`. The copies must have different run folders, databases, ports and PIDs. In each copy the database and the HTTP reply must both name that copy (`Copy one` or `Copy two`).

Shut each one down while the other runs.

```sh
on one cleanup; check two
launch one; mark one; check one
on two cleanup; check one
on two doctor
on one cleanup
```

Each `check` must still show its own marker. The last `on two doctor` must say `MISSING`. Evidence stays in both run folders. Once both cleanups succeed, run `rm -rf "${TWO:?}"`.

### Recover a launch

Run `$V doctor` after a failure. Relaunch keeps a verified copy, uses the flags you pass now and can reuse running services. For a new copy, [clean up](#cleanup) first.

- Relaunch to apply `STALE` migrations. On `CHANGED`, `DIVERGED` or `AHEAD`, return to the matching revision or follow the printed recovery steps. Include the recipe's service flags.
- Clean up and relaunch if doctor says the launch didn't finish or the copy is `MISSING` but left its state.
- On `UNFINISHED`, run `$V launch --fresh` again. It goes on from the step that stopped. Otherwise `--fresh` loads cards, prices, tags and stock only into a copy without printings. Both `--empty` and `--fresh` load shops only if none exist.
- For a stale daemon, run `$V daemon stop` then `$V daemon start`. On `DOWN`, inspect the service log. On `NOT OURS`, stop driving and leave the socket alone.

## Rules for driving

- Run recipe commands on the copy. Keep quotes and flags intact. Replace placeholders like `<port>` from doctor. Use one Bash shell for steps that share variables. Single-quote literal searches. See `$V help` for syntax.
- Names and counts can change daily. Read exact values from the copy with `$V sql`. After writes, follow the recipe's restore steps or [clean up](#cleanup) and relaunch before another recipe.
- Run [tests](../../../docs/agents/testing.md) outside the copy and its environment. They reset tables.
- Use `curl -q` to ignore local settings. Never follow a shop redirect or retry a shop link. Use synthetic decks and saved fixtures. Agents must never contact Moxfield or pass a deck link to any command.
- Check the [external request rules](../../../docs/agents/data-sources.md) before card, price or tag imports, `scryfall:get`, `scryfall:search` or `side-by-side` without `--ours`. These can contact Scryfall or MTGJSON. Shop and stock imports read local files.
- Run imports through `$V run`. Check [publication](../../../docs/agents/database.md#refresh-search-after-an-import) and search before rebuilding. Exit 1 can follow a commit. Replay a failed stock refresh if generations still match. A held full build needs [explicit publication](../../../docs/agents/database.md#publish-pending-imports) or `LCB_SEARCH_FULL_BUILD=allow` for one import.
- After direct SQL changes or `dev-stock`, refresh a running daemon before searching. Use `$V daemon snapshot --stock-only` for shops or stock alone and `$V daemon snapshot` for other search data. Preserve intentional stale states until the recipe checks them.

### API server

Build with `$V web prod` and run it again on `STALE`. It reuses this run's build while the source, bundled data and build settings are unchanged. Use `$V web prod --force` for a fresh build, for example to time one or after adding an `.env` file, which it doesn't check. Use this local production build of the API for all timings and for HTTP checks unless the recipe specifies dev. Read `BASE` from doctor's `prod site` line and `RUN` from `run folder` for the journey examples.

The suggestion benchmark also overwrites `apps/api/.next`. Run `$V web stop` before `$V run bench -- npm run bench:suggest`, then rebuild.

If the API server started before the daemon, restart with `$V web start` for dev or `$V web start prod` for production. Each start clears `web.log` and can change ports. Save needed log evidence first and read the new URL from doctor.

Use only nonsecret `NAME=value` overrides with `web start`. They last one start. State and status list names, but process arguments can expose values. With overrides, even HTTP 500 can pass readiness. Check the actual response.

### Prove the search path

Use a quiet copy and a fresh request that needs a lookup, such as `bolt` or a `lightn` suggestion. Check the expected cards or names. A refusal, timeout, cached answer or Postgres-only route cannot prove daemon use.

- **Daemon.** Confirm the run's socket is configured. Use `LCB_SEARCH_FALLBACK=off $V search bolt` or prefix the recipe's suggestion command the same way. For HTTP, start the API server with `$V web start prod LCB_SEARCH_FALLBACK=off` (omit `prod` for dev). Prefixing curl cannot change the server. Require a successful result and daemon activity. Without a socket, even `off` leaves searches to Postgres.
- **Postgres alone.** Clear the socket for the lookup with `$V run pg -- env LCB_SEARCH_SOCKET= npm run -s search -- bolt` or for the API server with `$V web start prod LCB_SEARCH_SOCKET=`. Compare results on unchanged data.
- **Fallback.** Keep the socket configured and follow the [daemon recipe](features/search-daemon.md). With the daemon stopped, expect the same result with default fallback and a daemon error with fallback off.

Record the settings, result, `search daemon:` line and any fallback warning from stderr or `web.log`. Restart any daemon you stopped and clear API server overrides with a plain restart.

Counts include unrelated traffic, busy replies and errors. Each fresh health check adds a search to every reader. `stats probe failed` means a reading was unavailable. `Reply count unverified` means the daemon PID changed or the counters couldn't be compared. Neither means zero replies. Check the command result or HTTP response for success or failure.

A fallback can be silent because warnings are limited to once a minute. Pending publication can bypass a reachable daemon entirely. Check both stock and full build times in doctor. Use [health](features/health.md) to check publication. None of these diagnostics proves which path served a request. Report uncertain paths as unverified.

## Evidence

Exercise the player's command or HTTP route on real Postgres. Label made-up stock clearly. Tests, mocks and internal calls cannot prove that path.

`$V search`, `$V run` and `$V sql` save commands and output in the run folder's `evidence/`. Keep secrets out of arguments, logs and evidence. Cite numbered files by feature ID and entry point.

Keep the action and the observable result. Read changed rows back with `$V sql` and verify the next player action, including missing or changed data.

Mark skipped checks unverified and give the command and reason. Never weaken a journey. Report temporary environment or fixture gaps in the task.

In recipes, pair each player entry point with the exact command and expected result. Omit implementation details. Reserve Gotchas for recurring failures, non-obvious prerequisites and consequential traps.

## Cleanup

After every attempt, even a failed launch, read relevant run logs and save needed evidence. Remove your input files. Run `$V cleanup` on your own run. It stops services, drops the verified copy and removes state, logs and snapshot. Keep the evidence, socket lock and any socket the tool leaves in place.

Launch and cleanup check the cluster, database and owner IDs against `state`. If cleanup was stopped, run it again on the same server. After a stopped launch, see [Recover a launch](#recover-a-launch). On ownership failure, preserve the files and database. Check the original `PGHOST`, `PGPORT` and `LCB_VERIFY_HOME`. Missing or old state needs manual review. Never drop a database you cannot independently identify as your disposable copy.

### Older runs

Doctor flags older runs named only for the checkout folder. Other checkouts may share them. The script leaves them alone.

Only clean up an older run you own and nobody else uses. PIDs can be reused. Check each `WEB_PID` and `DAEMON_PID` from its state with `ps -o pid,pgid,args -p <pid>`. Stop only confirmed process groups with `kill -TERM -- -<pgid>`. On the original server, use `dropdb <database>` only for the verified older copy. Keep `evidence/` when removing old state and build files.
