# Install the dev API updater

Use this only on the Linux dev machine with the [two user services](../../docs/agents/local-dev.md#persistent-services).
It needs Node 26, Bun, Git, the GitHub CLI with read access to `Local-Cardboard/localcardboard` and its Actions runs, local Postgres with permission to create a disposable database, curl, jq, ss and flock.
The GitHub CLI must also be able to start a workflow in this repository, which takes the `repo` scope on a classic token or Actions write access on a fine-grained one. See [alert troubleshooting](#troubleshoot-the-linear-alert).
Start both services from their working directory using their package scripts.
Hardcoded paths under `./node_modules` can break when Bun installs tools such as `tsx` at the repository root above `apps/api`.
The original checkout needs a working build stamped by `dev:drift` in the API directory (the repository root or `apps/api`).
Keep its commit and tracked files unchanged through the first switch so the updater can restart it on failure.

Run these checks from the repository root. The [upgrade tests](test-upgrade.sh) use a disposable installation and stand-ins for systemd and GitHub.
The [failure tests](test-sync.sh) use one local repository and stand-ins for CI, builds and services.
They check both layouts, documentation and web skips, missed backend changes, CI, receipts, holds, contract and migration checks, failed builds, moving branches, rollback and interruption.
The [alert tests](test-tell.sh) use a fake journal, Git and GitHub to check dispatch, retries and recovery offline.
The [search tests](test-search.sh) use stand-ins for the build, database, API and daemon. They check rebuilds, publication, retries and failed builds.
The upgrade, failure and search scripts can also run one part alone, such as `deploy/dev/test-sync.sh holds`. The API tests run each part as its own test, so a busy machine can't stretch one past its time limit. If you add checks to a part that already takes long, start a new part.
The [route tests](../../apps/api/test/dev-sync.test.ts) also send incomplete and incorrectly cached replies to the real checker.

Use the ShellCheck version pinned in [CI](../../.github/workflows/ci.yml). Older ones report notes it doesn't.

```sh
shellcheck deploy/dev/*.sh
deploy/dev/test-upgrade.sh
deploy/dev/test-sync.sh
deploy/dev/test-tell.sh
deploy/dev/test-search.sh
DATABASE_URL= TEST_DATABASE=pglite npm test -- test/dev-sync
```

## Upgrade an existing installation

Once the latest push to `main` passes CI, run the manual installation once to pick up the guard's startup timeout.
This includes installations with automatic upgrades enabled. You can upgrade directly from before #1106.
Keep both [service overrides](checkout.conf) pointed at `current`.
Run from the root of a separate clean checkout of `main`, outside the running, previous and pending builds.

```sh
deploy/dev/upgrade.sh
systemctl --user is-active lcb-dev-upgrade.path
systemctl --user list-timers --all lcb-dev-sync.timer
journalctl --user -u lcb-dev-upgrade.service -u lcb-dev-sync.service -n 50
```

The [installer](upgrade.sh) checks the exact push and waits for the deployment lock. It installs the [guard](guard.sh) and enables its [path unit](lcb-dev-upgrade.path).
Then it uses the same staged install and startup check as an automatic upgrade. It leaves environment files, checkout overrides and deployment records alone.
With an active, enabled timer it also starts a normal update. This can recover an interrupted API switch or promote a new build and restart both services.
With a stopped or disabled timer it requests only the startup check and leaves the timer stopped and disabled. Use `systemctl --user disable --now lcb-dev-sync.timer` for a pause that survives login and reboot.
[Verify the running build and both process directories](../../docs/agents/local-dev.md#update-the-dev-api).

### Automatic upgrades

On a new checkout, a normal sync compares `sync.sh`, `tell.sh`, `check.sh`, `check.mjs`, `lcb-dev-sync.service` and `lcb-dev-sync.timer` from the exact green push with the installed files.
A dry run never queues an install. If anything changed, sync hands off the staged files and exits 75. The next normal run handles the API deployment.
The path unit starts the [upgrade service](lcb-dev-upgrade.service) when `updater-pending` appears, including at login after an interruption. Leave the path enabled even during a deployment pause.

The guard takes the sync lock, checks Git modes and contents, Bash and Node syntax and both units, saves all six originals and rechecks push CI and `main`.
A changed `sync.sh` must also pass `--check-main` for the same commit within 60 seconds. If it fails, the installed updater rechecks the push so a CI wait or moving branch can defer the upgrade.
It replaces only changed files by rename and reloads systemd only for unit changes. It starts the sync service under the lock. Both the updater and its alert hook must acknowledge startup within 60 seconds without deploying or clearing a failure streak.
Only a changed, running timer needs a restart. The previous files remain in `updater-previous/old`.
The guard and its two units stay outside the automatic replacement set. Changes to those recovery files or to the set of managed files need another manual installation.

### If the upgrade fails

Read both journals above. A CI wait or moving branch defers the install. A validation failure leaves the installed files alone.
On installation or startup failure the guard restores the saved files, including changed units, even if the new sync service cannot start. It stops any active startup probe so the next timer run can start the restored updater.
After interruption the path unit runs the guard again. It checks an untouched queue or rolls back an unfinished attempt. The next normal sync can retry the same files unless the guard already recorded a failure before rollback.
A failure in the later API build or health checks follows [API rollback](../../docs/agents/local-dev.md#update-the-dev-api) and keeps the new updater.

- **Rejected updater.** The guard requests the [failure alert](#troubleshoot-the-linear-alert). Under `root="$HOME/.local/share/localcardboard/dev"`, `updater-failed` holds the six Git entries by their combined hash. Sync stops before deploying while those inputs match, even after unrelated commits. A fix to those files releases the hold. To explicitly retry, pause the timer, wait for both services to finish and confirm `updater-pending` is absent. Fix the cause and remove only `"$root/updater-failed"`. Start `lcb-dev-sync.service` again or repeat the manual installation if still on the pre-#1106 version. Keep the separate API hold `failed` intact.
- **Recovery stalled.** If `updater-pending` remains after the guard stops, pause the timer. Preserve that directory and its `old` backup. Correct the journaled error, for example a full disk. Run `systemctl --user reset-failed lcb-dev-upgrade.service lcb-dev-upgrade.path` and `systemctl --user enable --now lcb-dev-upgrade.path`. Check the journal for restoration and the hold before retrying. If the guard or path itself is damaged, repair those files from a known working installation before resuming recovery.
- **Manual install interrupted.** If no transaction is pending, repeat the clean checkout procedure above after fixing the cause. An old updater restored during this first installation still has its old alert delay and needs the manual installation again.

Resume with `systemctl --user enable --now lcb-dev-sync.timer` only when ready to accept `main`. Check the next normal run in the journal.

## First install

Set `LCB_DEV_ORIGIN` in the shell to the dev API’s HTTPS origin on port 3010.
Run the following in Bash from a clean, separate checkout of the latest API `main` after push CI passes.

```bash
(
  set -eu
  umask 077
  : "${LCB_DEV_ORIGIN:?Set the HTTPS dev origin first}"
  root="$HOME/.local/share/localcardboard/dev"
  conf="$HOME/.config/systemd/user"
  install -d -m 700 "$root/bin"
  # A retry after pending CI can reuse both links. Leave an active release alone.
  link_once() {
    if [[ -L $2 ]]; then
      [[ $(readlink "$2") == "$1" ]] || { echo "Check existing $2" >&2; exit 1; }
    else
      ln -sT "$1" "$2"
    fi
  }
  link_once "$(dirname "$(realpath "$(command -v node)")")" "$root/node-bin"
  api="$HOME/localcardboard"
  if [[ -x $api/apps/api/src/tools/lcb-verify.sh ]]; then api+=/apps/api; fi
  link_once "$api" "$root/current"
  deploy/dev/sync.sh --check-main "$(git rev-parse HEAD)"
  install -m 700 deploy/dev/{sync.sh,tell.sh,check.sh,check.mjs} "$root/bin/"
  install -m 700 deploy/dev/guard.sh "$root/"
  install -m 600 deploy/dev/lcb-dev-sync.{service,timer} "$conf/"
  install -m 600 deploy/dev/lcb-dev-upgrade.{service,path} "$conf/"
  printf 'LCB_DEV_ORIGIN=%s\n' "$LCB_DEV_ORIGIN" >"$conf/lcb-dev-sync.env"
  systemd-analyze --user verify "$conf"/lcb-dev-sync.{service,timer}
  systemd-analyze --user verify "$conf"/lcb-dev-upgrade.{service,path}
  "$root/bin/sync.sh" --check
  for name in lcb-player-api lcb-dev-assets; do
    install -d -m 700 "$conf/$name.service.d"
    install -m 600 deploy/dev/checkout.conf "$conf/$name.service.d/"
  done
  systemctl --user daemon-reload
  systemctl --user enable --now lcb-dev-upgrade.path
  systemctl --user start lcb-dev-sync.service
  systemctl --user enable --now lcb-dev-sync.timer
)
```

To remove the override, pause the timer, verify the original checkout and remove only the two installed `checkout.conf` files. Reload systemd and restart both services.
See [operation and rollback](../../docs/agents/local-dev.md#update-the-dev-api).

## Search daemon

The dev API can search through the [Rust daemon](../../docs/architecture.md#3-system-overview) instead of Postgres alone. It needs `cargo` and `flock` in `/usr/bin` or `/usr/local/bin`.
Once the updater serves a release with [search.sh](search.sh), install both files once from a clean checkout of `main`. Restart the API while no update is running.

```bash
(
  set -eu
  umask 077
  conf="$HOME/.config/systemd/user"
  root="$HOME/.local/share/localcardboard"
  if grep -qE '^\s*LCB_SEARCH_' "$conf/lcb-player-api.env"; then
    echo 'Remove LCB_SEARCH_ settings from lcb-player-api.env. They would override search.conf.' >&2
    exit 1
  fi
  exec 9>>"$root/dev/sync.lock"
  flock -w 300 9
  install -d -m 700 "$root/search" "$conf/lcb-player-api.service.d"
  install -m 600 deploy/dev/lcb-searchd.service "$conf/"
  install -m 600 deploy/dev/search.conf "$conf/lcb-player-api.service.d/"
  systemctl --user daemon-reload
  systemctl --user enable lcb-searchd.service
  systemctl --user restart lcb-player-api.service
  flock -u 9
  systemctl --user start lcb-dev-sync.service
)
curl -fsS http://127.0.0.1:3000/api/health
```

The sync builds the daemon and its first snapshot. Expect `searches: "daemon"`. The API restart also tries to start the daemon, which fails until those files exist.

Every normal sync then runs [search.sh](search.sh) from the release it serves, even while an update waits or is held. A new release runs its own copy again after the switch.

- **Saved data.** Imports and `dev-stock` record a search revision. The next sync publishes it, usually within five minutes. Until then Postgres answers with the new data. Health reports `stale` and `ok: false`.
- **Daemon changes.** The sync rebuilds the daemon and snapshot when `searchd`, `drizzle` or the snapshot queries change. Postgres answers from the start of a rebuild until its data is published. When a release changes the daemon's messages, it already answers from the API's restart, because the API refuses the old daemon's replies. `built` in `~/.local/share/localcardboard/search` records the last inputs that served correctly.
- **Direct SQL.** Edits leave no revision, so the sync compares Postgres's own change counts with the last ones it served, saved in `seen`. If a table that search reads changed, it records a revision and publishes. Until then the daemon serves the old data and health still says `ok`. Start `lcb-dev-sync.service` to publish at once.
- **Failures.** A failed refresh never holds back an API update. The sync finishes its other work, then stops with `the search daemon refresh failed` and [alerts](#troubleshoot-the-linear-alert). The cause is just above that line in `journalctl --user -t sync.sh`. Filtering by unit with `-u` can miss it.

To go back to Postgres alone, delete the installed `search.conf`, reload systemd, restart the API, then run `systemctl --user disable --now lcb-searchd.service`.

## Place lookup

The dev API looks up cities and ZIP codes through [Photon](https://github.com/komoot/photon) on this machine. It needs Java 21 or later at `/usr/bin/java` and `unzip`.
**Install it before the updater reaches the first release that needs it.** Until then that release fails its checks and the old one keeps running.

From a clean checkout of that release with dependencies installed, build the data and install both files:

```bash
(
  set -eu
  umask 077
  npm run places:index
  conf="$HOME/.config/systemd/user"
  install -d -m 700 "$conf/lcb-player-api.service.d"
  install -m 600 deploy/dev/lcb-photon.service "$conf/"
  install -m 600 deploy/dev/places.conf "$conf/lcb-player-api.service.d/"
  systemctl --user daemon-reload
  systemctl --user enable --now lcb-photon.service
)
curl -fsS --retry 9 --retry-delay 1 --retry-connrefused http://127.0.0.1:2322/status
```

The API reads the setting when the updater next restarts it. An older release ignores it.

`places:index` downloads about 170 MB and takes about a minute. It keeps the running build until ten test lookups pass on the new one.

- **Refresh the data.** Do this each quarter with the [terms re-read](../../docs/agents/data-sources.md#terms-re-reads). Delete `~/.local/share/localcardboard/photon/downloads`, run `npm run places:index` and restart `lcb-photon.service`.
- **Go back.** In `~/.local/share/localcardboard/photon` run `mv -T --exchange current previous`, then restart `lcb-photon.service`.
- **Free disk space.** Each build uses about 60 MB. Delete folders in `builds` that neither `current` nor `previous` names.
- **Turn lookups off.** Delete the installed `places.conf`, reload systemd and restart the API. Health then reports `places` as `unused`. Updates stop too, because each release must find a city.

## Node and Bun scheduling priority

If the Linux dev machine runs `ananicy-cpp`, its default `BG_CPUIO` rules put every `node` and `bun` process in the kernel's idle CPU and I/O scheduling class (`nice 16`, `SCHED_IDLE`, `idle` I/O), which starves the dev API, builds, typechecks, installs and test runs whenever the machine is busy.

Override those rules locally so Node and Bun run at normal priority, then restart `ananicy-cpp` (its `--reload` does not replace the loaded rules) and restart `lcb-player-api.service`:

```bash
sudo tee /etc/ananicy.d/99-local-node.rules >/dev/null <<'EOF'
# Exempt Node.js and Bun from 00-default's BG_CPUIO rules so the dev API, builds, typechecks, installs and tests run at normal priority.
{ "name": "node", "nice": 0, "sched": "normal", "ioclass": "best-effort", "ionice": 4 }
{ "name": "bun", "nice": 0, "sched": "normal", "ioclass": "best-effort", "ionice": 4 }
EOF
sudo systemctl restart ananicy-cpp
systemctl --user restart lcb-player-api.service
```

Verify that `ananicy-cpp dump rules` shows `sched: "normal"` for `"node"` and `"bun"`, and that new Node and Bun processes plus `lcb-player-api.service` report `SCHED_OTHER` (`TS`) and nice `0` via `chrt -p <pid>` and `ps -o pid,ni,cls,comm -p <pid>`.

## Troubleshoot the Linear alert

After each service run, [tell.sh](tell.sh) tracks failures in `~/.local/share/localcardboard/dev` without changing the service result. Check file modification times.

- Exit status 75 means a handoff is pending, another run holds the lock, push CI has yet to appear or finish, or `main` moved during checkout or verification. The update stops and leaves both files alone. Failed CI and errors reading CI still count as failures.
- `failing` marks the first failure, which immediately requests the [workflow](../../.github/workflows/dev-sync-alert.yml). A failed dispatch retries on the next failure. Check the service journal and the GitHub CLI permissions above.
- `told` marks the last dispatch GitHub accepted. Check the Actions log to see whether Linear created an issue. Even if the job fails immediately, the next dispatch waits for a failed run more than 24 hours after acceptance.
- A successful update check clears both files. It leaves the issue open.

Anyone with dispatch access can supply the alert text on `main`. The updater sends the streak start, offered and served API commits and only the last stop line (home replaced by `~`) or exit status. Check the journal for the original cause if later runs report a held release.

The [alert script](../../.github/dev-sync-alert.ts) checks up to 50 exact matches in LCB for each of the current and former alert titles, including archived issues. An open match suppresses even a new streak without adding a comment. Renamed issues and matches outside those results can be missed. If all matches are closed, it files a new issue whose description links the most recently created match.

The script refuses live runs outside `main`. For authentication errors, check the `LINEAR_API_KEY` secret in GitHub’s `ci-alerts` environment. For invalid IDs, look up the team, project, status and labels named in the script in Linear. Renames keep IDs. If Linear rejected a deleted ID, compare the current IDs with the constants and update the stale ones in the script.

From the repo root, preview the search and creation requests offline with no key. This assumes no match and cannot validate live IDs.

```sh
REASON='fixture failure' SINCE=2026-01-01T00:00:00Z API=fixture-new SERVED=fixture-old \
  node .github/dev-sync-alert.ts --dry-run
```
