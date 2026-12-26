# Local development

## Update the dev API

Follow the [installation guide](../../deploy/dev/README.md) on the Linux dev machine.
The [timer](../../deploy/dev/lcb-dev-sync.timer) schedules the first check one minute after activation and the next five minutes after the sync service becomes inactive.
Keep the original checkout unchanged while it serves traffic or provides rollback.
[Install the independent guard once](../../deploy/dev/README.md#upgrade-an-existing-installation), including on machines still running the updater from before #1106.
A sync that queues new updater files defers deployment until the next normal run. The guard tests startup even with the timer paused.
For a held or interrupted updater, [check the upgrade journal and recovery files](../../deploy/dev/README.md#if-the-upgrade-fails) before touching the API links or holds.

The [updater](../../deploy/dev/sync.sh) watches only `Local-Cardboard/localcardboard`.
Before and after verification it requires a successful `ci.yml` push run for the exact commit and checks that `main` still points to it.
The updater compares the `apps/api/drizzle` trees. A change needs [a separate rollout](#release-a-database-change). Changes to the published API contract need [a recorded check](#check-a-changed-contract).
For a backend update, the updater builds and tests a candidate against a disposable database. It checks the dev database for drift without migrating it.
After switching both services, it checks API health, place lookup, nearby shops and asset health. Health passes if Postgres answers searches while the daemon is behind.
Every normal run also [refreshes the search daemon](../../deploy/dev/README.md#search-daemon) if installed.

**Documentation and web changes.** With a verified managed build and no failed switch on hold, the updater compares the running commit with the full proposed tree, even after missed updates.
The [updater’s list](../../deploy/dev/sync.sh) covers the prose paths in [CI](../../.github/workflows/ci.yml) and selected web source, tests and assets under `apps/web/{app,components,test,public}`.
Any combination of those ordinary, non-executable files can skip the build and restarts.
The updater checks drift and live health, then rechecks CI, `main` and the running build. Both services keep running from the same checkout.
Changes under `docs/api/`, unknown Markdown paths, symlinks, executable files, manifests, lockfiles, shared contracts and configuration still go through backend verification.

**Investigate before retrying.** Read the journal back to the first failure.
Even with the timer paused, manual starts of `lcb-dev-sync.service` count toward the same failure streak.
On the first failure, [tell.sh](../../deploy/dev/tell.sh) immediately requests [Dev sync alert](../../.github/workflows/dev-sync-alert.yml).
The updater defers without starting or clearing a failure streak if another run holds the lock, push CI is pending or `main` advances during verification.
A completed CI failure, a failed build, a service startup failure or a failed health check triggers the alert even if rollback succeeds.
After GitHub accepts a dispatch, the next one in that streak needs a failure more than 24 hours later.
The workflow opens a Linear issue unless it finds an open match.
See [alert troubleshooting and the offline `--dry-run` preview](../../deploy/dev/README.md#troubleshoot-the-linear-alert).

```sh
systemctl --user list-timers lcb-dev-sync.timer
journalctl --user -u lcb-dev-sync.service -u lcb-dev-upgrade.service -n 50
```

**Pause** with `systemctl --user disable --now lcb-dev-sync.timer`. Wait for any active sync to finish.
Check which build is serving before changing links, clearing a hold or recording approval.

```sh
root="$HOME/.local/share/localcardboard/dev"
realpath -e "$root/current"
cat "$root/current/.next/lcb-dev-build"
cat "$root/current/.next/BUILD_ID" && printf '\n'
git -C "$root/current" rev-parse HEAD
for unit in lcb-player-api.service lcb-dev-assets.service; do
  pid=$(systemctl --user show "$unit" -p MainPID --value) && readlink -e "/proc/$pid/cwd"
done
```

The links `current`, `previous` and `pending` each select the `apps/api` directory of one build. If `current` names another folder, updates stop and delete nothing it selects. Use `git -C "$root/current" rev-parse --show-toplevel` to find the repository root.
Both process directories must resolve to `current`. The stamp's first two fields must match the build ID and Git commit respectively.
`$root/verified` records the API commit and build ID. It can lag a switch or manual rollback.
A managed build already serving `main` with a matching receipt needs no restart or rebuild.
The first run with an old three-field receipt rechecks that build in place before replacing the receipt.
`$root/observed` records the proposed commit, served commit and build ID from the last successful comparison that skipped a build. A repeat poll can reuse it only when all three match and the deployed receipt still agrees. A dry run repeats the checks without saving the comparison.

- **Interrupted update.** If `pending` or `staged` is a link, leave it in place. Run `systemctl --user start lcb-dev-sync.service`. A normal run restores and locally checks the `pending` build if present, cleans up staging and can continue into another update. A dry run refuses recovery. Recheck the active build even if the command fails. If recovery stalls or paths disagree, stay paused and preserve both builds.
- **Unlinked releases.** Each run that clones `main`, held and dry runs included, ends by deleting every `release.*` folder in `$root` that neither `current` nor `previous` selects, including any left by an interrupted run. Move a build you want to keep out of `$root` first. If a folder can't be deleted, updates stop until you delete it. The journal names it.
- **Failed switch.** The updater marks the proposed API commit in `$root/failed` before switching. A restart or live check failure triggers an attempted rollback. Edits confined to the documentation and web files above keep the hold, even if later reverted. The updater fetches the failed commit if needed and stops if it cannot compare it. Old two-commit holds still apply to the first commit in the file. If an update stops right after its live check passes, the hold can name the release now running. The next normal run clears it.
- **Retry.** A change to backend inputs or an empty commit directly on the failed commit permits another attempt. To retry manually, fix the cause and run `rm -- "$root/failed"` while paused. Failures before marking the commit normally retry automatically.
- **Invalid failed release record.** Stay paused and inspect `$root/failed` and the original failure in the journal. A valid record is one full API commit ID and a final newline. Older records include a second commit ID after one space. Restore the verified failed API ID with its newline. If you cannot identify it, keep the file and stay paused.
- **Late failure.** Once `pending` becomes `previous`, a receipt failure leaves the new build in place. The updater can recheck that managed build and finish writing the receipt without switching again. Fix the receipt problem and run the service again. Check [approval consumption](#check-a-changed-contract) before retrying after a rollback.

For a normal retry, run `systemctl --user start lcb-dev-sync.service` and check the journal again.

**Manual rollback.** Stay paused. Resolve interrupted updates first. Inspect `current` and `previous` with the stamp and Git checks above. Confirm the rollback target still has clean tracked files and a compatible build, especially if it is the original checkout. Restarts briefly interrupt requests.

```sh
(
  set -eu
  cd "$HOME/.local/share/localcardboard/dev"
  root=$PWD
  exec 9>>sync.lock
  flock -n 9 || { echo 'An update is running' >&2; exit 1; }
  test ! -L pending && test ! -L staged || exit 1
  rm -rf -- contract-checked migration-checked
  mv -T --exchange current previous
  systemctl --user restart lcb-player-api.service lcb-dev-assets.service
  (cd current && "$root/bin/check.sh" http://127.0.0.1:3000)
  curl -qfsS --max-time 8 --noproxy '*' --retry 5 --retry-connrefused --retry-delay 1 \
    http://127.0.0.1:3011/health
)
```

Confirm asset health reports `ok: true` and recheck both process directories.
The block removes recorded [contract](#check-a-changed-contract) and [database](#release-a-database-change) checks because they were made with the other build. Before you resume, repeat a check that the next release still needs with the build now running.
Resume with `systemctl --user enable --now lcb-dev-sync.timer` only when ready to take updates again.

Keep the installed updater when you roll back. One from before #1097 can delete a release that runs from `apps/api`. An older updater that expects two commit IDs ignores a one-commit hold and can retry a rejected build.
If you restore those older scripts, keep the timer disabled and do not start the service until you [install an updater that understands the hold](../../deploy/dev/README.md#upgrade-an-existing-installation).

## Check a changed contract

The updater compares `docs/api/contract.ts` at the running and proposed API commits.
Any difference, even in comments, requires a recorded compatibility check.

**Compare the files.** From the repository root with dependencies installed, run `git fetch origin main`.
Use Bash and enter the two full Git blob IDs from the journal's compatibility message, without punctuation.
Stop if either object is unavailable, either compiler run fails or the comparison fails.

```bash
(
  set -eu
  read -rp 'Running blob (from): ' from
  read -rp 'Proposed blob (to): ' to
  [[ "$from" != "$to" ]] || { echo 'Expected two different blob IDs' >&2; exit 1; }
  dir=$(mktemp -d)
  trap 'rm -rf -- "$dir"' EXIT
  for id in "$from" "$to"; do
    [[ "$id" =~ ^[0-9a-f]{40}$ && $(git cat-file -t "$id") == blob ]] || exit 1
    mkdir "$dir/$id"
    git cat-file blob "$id" >"$dir/$id/contract.ts"
    node_modules/.bin/tsc --ignoreConfig --declaration --emitDeclarationOnly --removeComments \
      --skipLibCheck --outDir "$dir/$id" "$dir/$id/contract.ts"
  done
  git diff "$from" "$to"
  if diff -u "$dir/$from/contract.d.ts" "$dir/$to/contract.d.ts"; then
    echo 'Declarations match'
  else
    status=$?
    if (( status != 1 )); then echo 'Comparison failed' >&2; exit "$status"; fi
    echo 'Declarations differ'
  fi
)
```

**Review meaning even when declarations match.** Compare comments, server behavior and published examples.
From the repository root, use `git diff "$running" origin/main -- apps/api/src` with `running` set to the API commit from the active stamp.
Can callers still act on new replies? Can they finish the same action after an API rollback?
Extra fields are safe only if older consumers tolerate them and newer clients handle their absence.
Check changed types, missing fields and unfamiliar refusals. Stage incompatible changes and withhold approval if either direction is uncertain.

For shape or behavior changes, [test the affected requests on disposable copies of both API revisions](../../.agents/skills/verify-localcardboard/SKILL.md).
Record the two API revisions, blob IDs and results on the PR that last changed `docs/api/contract.ts` in this rollout.
If several PRs changed it, link the earlier ones there and cover the whole transition from the running commit to the proposed one.
Approval covers a pair of contract blobs, so it can still match after other code changes. Revisit behavior if either API revision changes.

**Record the reviewed pair.** On the paused dev machine, use the API checkout above.
Confirm the IDs still match the running and proposed contracts. Enter the reviewed IDs again.
The updater needs a regular file with exactly one space and a final newline. Inspect any existing record before replacing it.

```bash
(
  set -eu
  root="$HOME/.local/share/localcardboard/dev"
  read -rp 'Reviewed running blob: ' from
  read -rp 'Reviewed proposed blob: ' to
  exec 9>>"$root/sync.lock"
  flock -n 9 || { echo 'An update is running' >&2; exit 1; }
  [[ ! -L "$root/pending" && ! -L "$root/staged" ]] || { echo 'Resolve the interrupted update first' >&2; exit 1; }
  for id in "$from" "$to"; do
    [[ "$id" =~ ^[0-9a-f]{40}$ && $(git cat-file -t "$id") == blob ]] || exit 1
  done
  [[ "$from" != "$to" ]] || exit 1
  [[ "$from" == "$(git -C "$root/current" rev-parse HEAD:docs/api/contract.ts)" ]] || exit 1
  [[ "$to" == "$(git rev-parse origin/main:docs/api/contract.ts)" ]] || exit 1
  record=$(mktemp "$root/approval.XXXXXXXX")
  trap 'rm -f -- "$record"' EXIT
  printf '%s %s\n' "$from" "$to" >"$record"
  mv -Tf "$record" "$root/contract-checked"
  exec 9>&-
  systemctl --user start lcb-dev-sync.service
)
```

A dry run (`sync.sh --check`), a skipped build for documentation or web changes, the “Already serving the checked API build” exit and failures before or during the update's live check leave the record alone.
A normal run removes it immediately after that check passes, including an in-place recheck.
If saving `previous` then fails, recovery can restore the old build with approval already gone.
[Check the active build](#update-the-dev-api) and whether the record remains. Reissue it only for a still-needed, verified transition.

## Release a database change

The updater never migrates the dev database. It holds any release whose `drizzle` folder differs from the running one until you check the change, apply its migrations and record both folders' Git tree IDs.
Its other checks and rollback still apply. If the release also changes the contract, [check that](#check-a-changed-contract) too. The updater asks for the contract record first.

**Check the running API against the new schema.** It uses the migrated database until the switch, and again after a rollback. Rollback changes the build only, never the database.
Enter the two IDs from the journal's `database changes need a separate rollout` message in an up-to-date checkout.

```bash
read -rp 'Running tree (from): ' from
read -rp 'Proposed tree (to): ' to
git diff "$from" "$to"
```

- **Adds only.** New tables and optional columns are usually safe. Still [try the running API on them](#try-the-running-api-on-the-new-schema).
- **Removes, renames or tightens.** Stop if the running API still uses the old form. First release an API that works with both forms, then release the migration. If data would be lost, also save a `pg_dump` outside the repository before migrating.
- **Edits or removes an applied migration.** This route can't release it. The dev database keeps the original, so the drift check fails. Restore the file and add a new migration.
- **Sorts before an applied migration.** This happens when two PRs merge in the opposite order to their timestamps. Applied out of order, the dev database's history never matches a release again. Before migrating, regenerate the late one on `main` so its folder sorts last.

### Try the running API on the new schema

In a separate clean clone of the proposed commit with dependencies installed, copy and migrate the database first. Then switch the clone to the running commit and start that API.

```bash
V=apps/api/src/tools/lcb-verify.sh
(
  set -eu
  running=$(git -C "$HOME/.local/share/localcardboard/dev/current" rev-parse HEAD)
  $V launch
  git switch --detach "$running"
  bun install --frozen-lockfile
  $V web prod
)
```

`$V doctor` now reports the copy as `AHEAD`, which is the state you want to test. Ignore its advice to use a matching checkout, and don't run `launch` again.
Follow the [verification rules](../../.agents/skills/verify-localcardboard/SKILL.md) to try the reads and writes that touch the changed tables. Record the results on the PR, then run `$V cleanup`.

### Migrate and release

Read the PR for steps that belong between migrating and updating the API, such as grants.

**Migrate.** [Pause the timer](#update-the-dev-api) and wait for any active sync to finish. Expect card pages and shop lists to [fail while large tables are locked](server.md#the-live-services). This block migrates the dev database from a new clone of `main` after its CI passes, then checks the running API. It stops if an update was interrupted, if either tree has changed since you reviewed it, or if the database's history doesn't fit the release.

```bash
(
  set -eu
  umask 077
  root="$HOME/.local/share/localcardboard/dev"
  read -rp 'Reviewed running tree: ' from
  read -rp 'Reviewed proposed tree: ' to
  dir=$(mktemp -d)
  trap 'rm -rf -- "$dir"' EXIT
  git clone -q --depth 1 --branch main https://github.com/Local-Cardboard/localcardboard.git "$dir/api"
  cd "$dir/api/apps/api"
  exec 9>>"$root/sync.lock"
  flock -w 300 9
  [[ ! -L "$root/pending" && ! -L "$root/staged" ]] || { echo 'Resolve the interrupted update first' >&2; exit 1; }
  [[ "$from" == "$(git -C "$root/current" rev-parse HEAD:./drizzle)" ]] || { echo 'The running tree changed' >&2; exit 1; }
  [[ "$to" == "$(git rev-parse HEAD:./drizzle)" ]] || { echo 'The proposed tree changed' >&2; exit 1; }
  "$root/bin/sync.sh" --check-main "$(git rev-parse HEAD)"
  bun install --frozen-lockfile
  tool() {
    env -i HOME="$HOME" PATH="$PATH" USER="$(id -un)" LCB_SEARCH_SOCKET='' \
      node --env-file="$HOME/.config/systemd/user/lcb-player-api.env" --import tsx "$@"
  }
  # It exits 1 because this clone has no build. Read only its migration line.
  history=$(tool src/tools/dev-drift.ts --no-fetch | sed -n 's/^Migrations: //p') || true
  echo "Migrations: $history"
  [[ "$history" == 'STALE '* || "$history" == 'OK '* ]] || { echo 'Stopped before migrating' >&2; exit 1; }
  tool src/db/migrate.ts
  cd "$root/current"
  "$root/bin/check.sh" http://127.0.0.1:3000
  echo 'Migrated. The running API still passes its checks.'
)
```

If it fails after `db:migrate` starts, fix the cause and run the block again. It skips migrations already applied. If the error says `deadlock detected`, reads by the running API got in the way and nothing was applied, so stop `lcb-player-api.service` and run the block again. Its last check fails while the API is stopped. Start the API, then run that `check.sh` line yourself. If the error says to use `--retry-vacuum`, add that to the end of the block's `tool src/db/migrate.ts` line first. If the running API fails its checks, keep the timer paused and fix the database or `main`. Rollback can't help, because the same build is still running.

**Record and release.** Do any steps from the PR first. Inspect any existing record before replacing it.

```bash
(
  set -eu
  root="$HOME/.local/share/localcardboard/dev"
  read -rp 'Reviewed running tree: ' from
  read -rp 'Migrated proposed tree: ' to
  exec 9>>"$root/sync.lock"
  flock -n 9 || { echo 'An update is running' >&2; exit 1; }
  [[ ! -L "$root/pending" && ! -L "$root/staged" ]] || { echo 'Resolve the interrupted update first' >&2; exit 1; }
  for id in "$from" "$to"; do [[ "$id" =~ ^[0-9a-f]{40}$ ]] || exit 1; done
  [[ "$from" != "$to" ]] || exit 1
  [[ "$from" == "$(git -C "$root/current" rev-parse HEAD:./drizzle)" ]] || exit 1
  record=$(mktemp "$root/approval.XXXXXXXX")
  trap 'rm -f -- "$record"' EXIT
  printf '%s %s\n' "$from" "$to" >"$record"
  mv -Tf "$record" "$root/migration-checked"
  exec 9>&-
  systemctl --user start lcb-dev-sync.service
)
```

The updater checks the dev database against the release's migrations before it switches. If any are missing or different, it stops with `the drift check failed for a release with database changes`, leaves the running build alone and keeps the record.
`migration-checked` is kept and used up at the same points as [the contract record](#check-a-changed-contract).
[Verify the running build](#update-the-dev-api), finish any steps the PR lists for after the update, then turn the timer back on.

After a later rollback, leave the migrations in place. `dev:drift` reports `AHEAD` for the older build until a newer one is released.

## Detect and correct drift

Use a development checkout with [dependencies installed](git.md#worktree-setup-and-shared-hooks). Keep managed releases read-only.
Run `dev:drift` from the root or `apps/api`. For `--checkout`, pass the absolute path to the target API directory.
Set `DATABASE_URL` privately in your shell and use the site's search settings.
Omit `--checkout` to inspect the checkout you run from.

```sh
npm run dev:drift -- --checkout "$HOME/localcardboard/apps/api"
```

The [check](../../apps/api/src/tools/dev-drift.ts) fetches `origin/main`. Use `--no-fetch` for inspection against the cached revision.
Exit 1 means drift or a failed check. Confirm the checkout and database belong together before running repairs.

```sh
npm run dev:drift -- --checkout "$HOME/localcardboard/apps/api" --fix
```

Repairs stop at the first unsafe or failed step.

- **Checkout and dependencies.** Use a clean `main` with no local commits. Save tracked edits and move untracked files that block the fast-forward. A missing dependency, wrong version or workspace link to the wrong checkout triggers a frozen install.
- **Migrations.** Only `STALE` history triggers `npm run db:migrate`. Move untracked migrations aside first. If migration fails, rerun that command in the target checkout and follow its recovery instructions. Maintenance can fail after the migrations commit, even when the next drift check shows current history. For `CHANGED`, `DIVERGED` or `AHEAD`, use a matching checkout or separate dev database.
- **Build.** Let `--fix` rebuild and stamp a stale or unrecorded build. The stamp cannot tell you what a process loaded. On machines without the updater, `--fix --restart` first checks both units' configured working directories against the checkout. It restarts both at the build step even for a current build. On the managed machine use the updater.
- **Search.** Without `LCB_SEARCH_SOCKET`, Postgres answers searches. With a daemon, the check reads publication records only. Repairs never publish. On the managed machine [the updater publishes](../../deploy/dev/README.md#search-daemon). Elsewhere [publish pending changes explicitly](database.md#publish-pending-imports) in a quiet window, rerun the check and confirm the serving generation in [health](../../.agents/skills/verify-localcardboard/features/health.md) before testing a [player search](journeys.md#find-a-card) on a copy.

## Persistent services

The player API and preview asset server run from `~/.local/share/localcardboard/dev/current` with the [checkout override](../../deploy/dev/checkout.conf). Without it, they use `~/localcardboard`.

| Service | What it serves | Local address | Tailnet port |
| --- | --- | --- | --- |
| `lcb-player-api.service` | The production build in `.next` (`npm run start`) | `http://127.0.0.1:3000` | 3010 |
| `lcb-searchd.service` | The [search daemon](../../deploy/dev/README.md#search-daemon) for the player API | Unix socket in `~/.local/share/localcardboard/search` | None |
| `lcb-photon.service` | [Place lookup](../../deploy/dev/README.md#place-lookup) for the player API | `http://127.0.0.1:2322` | None |
| `lcb-dev-assets.service` | The [development asset server](dev-assets.md) from source (`npm run dev:assets`) | `http://127.0.0.1:3011` | 3011 |

`tailscale serve status` shows the two tailnet ports. Reach them at the machine's tailnet HTTPS name. The asset server is for previews only. Keep its address out of production settings.

Both units read `DATABASE_URL` from one file, `~/.config/systemd/user/lcb-player-api.env`, through `EnvironmentFile=`. The file and both units stay outside the repository, readable by their owner only. To point both services at another database, edit that one file and restart both. Never put the value in a unit, this repository or a command line.

```sh
systemctl --user status lcb-player-api.service lcb-dev-assets.service
journalctl --user -u lcb-player-api.service -n 50
systemctl --user restart lcb-player-api.service lcb-dev-assets.service
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:3011/health
```

From the repository root with Node 26, check the explicit database name in the main process environment.
Repeat with `lcb-dev-assets.service`. Both should name the same database.
The [name helper](../../apps/api/test/test-database.ts) uses the last decoded `database` query value when present, otherwise the decoded path.

```sh
pid=$(systemctl --user show --property=MainPID --value lcb-player-api.service)
node --import tsx --input-type=module - "$pid" <<'NODE'
import { readFileSync } from "node:fs";
import { databaseName } from "./apps/api/test/test-database.ts";

let name;
try {
  const pid = process.argv[2];
  if (/^[1-9]\d*$/.test(pid)) {
    const entry = readFileSync(`/proc/${pid}/environ`, "utf8")
      .split("\0").find(line => line.startsWith("DATABASE_URL="));
    const raw = entry?.slice("DATABASE_URL=".length);
    if (/^postgres(ql)?:\/\//.test(raw)) name = databaseName(new URL(raw));
  }
} catch {
  // Parser errors can include credentials.
}
console.log(name && /^[\p{L}\p{N}_. -]+$/u.test(name) ? `database ${name}` : "database unknown");
NODE
```

This checks configuration only. Missing, empty, unreadable or unusual names can give `database unknown`.
Never print the environment, URL or parser error to investigate. A matching name alone cannot identify the server or confirm a connection.

Never drive these services or their database from a [verification run](../../.agents/skills/verify-localcardboard/SKILL.md). Stock changes and counted clicks belong on a copy.
