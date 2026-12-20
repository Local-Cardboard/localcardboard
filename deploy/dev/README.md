# Install the dev API updater

Use this only on the Linux dev machine with the [two user services](../../docs/agents/local-dev.md#persistent-services).
It needs Node 24, Bun, Git, the GitHub CLI with read access to `Local-Cardboard/localcardboard` and its Actions runs, local Postgres with permission to create a disposable database, curl, jq, ss and flock.
The GitHub CLI must also be able to start a workflow in the API repo, which takes the `repo` scope on a classic token or Actions write access on a fine-grained one. See [alert troubleshooting](#troubleshoot-the-linear-alert).
Start both services from their working directory using their package scripts.
Hardcoded paths under `./node_modules` can break when Bun installs tools such as `tsx` at the repository root above `apps/api`.
The original checkout needs a working build stamped by `dev:drift` in the API directory (the repository root or `apps/api`).
Keep its commit and tracked files unchanged through the first switch so the updater can restart it on failure.

Run these checks from the API repo. The [upgrade tests](test-upgrade.sh) use a disposable installation and stand-ins for systemd and GitHub.
The [failure tests](test-sync.sh) use one local API repo and stand-ins for CI, builds and services.
They check both layouts, documentation and web skips, missed backend changes, CI, receipts, holds, contract and migration checks, failed builds, moving branches, rollback and interruption.
The [alert tests](test-tell.sh) use a fake journal, Git and GitHub to check dispatch, retries and recovery offline.
The [route tests](../../apps/api/test/dev-sync.test.ts) also send incomplete and incorrectly cached replies to the real checker.

```sh
shellcheck deploy/dev/*.sh
deploy/dev/test-upgrade.sh
deploy/dev/test-sync.sh
deploy/dev/test-tell.sh
DATABASE_URL= TEST_DATABASE=pglite npm test -- test/dev-sync.test.ts test/dev-sync-alert.test.ts
```

## Upgrade an existing installation

To pick up documentation skips and immediate alerts, compare the installed scripts with the merged versions as shown below. A normal deployment does not replace them. If they already match, skip the upgrade.
Keep both [service overrides](checkout.conf) pointed at `current`. The updater points that link at the API directory in each checkout, so neither service needs a path change at cutover or rollback.

After merge, wait for push CI on API `main` to pass. From the root of a separate, clean API checkout on the latest `main`, run the [upgrade script](upgrade.sh).

```sh
deploy/dev/upgrade.sh
```

The script checks the source checkout, exact API commit and push CI before touching the timer.
It copies the scripts and units from that commit after any running sync finishes. It leaves environment files and checkout overrides alone.
The new updater honors old failed-release holds and rechecks an old receipt for the current managed build without restarting it.
Compare the installed scripts with the source and [verify the running build and both process directories](../../docs/agents/local-dev.md#update-the-dev-api).

```sh
(
  for file in sync.sh tell.sh check.sh check.mjs; do
    cmp "deploy/dev/$file" "$HOME/.local/share/localcardboard/dev/bin/$file" || exit 1
  done
)
```

- **Active and enabled timer.** The upgrade runs the updater once and resumes the timer on success. That run can recover an interrupted switch or promote a new build and restart both services.
- **Stopped or disabled timer.** The upgrade leaves the timer stopped and disabled. It never starts the updater. A [manual rollback](../../docs/agents/local-dev.md#update-the-dev-api) creates no hold, so a later run can reinstall a rejected build.

### If the upgrade fails

A failed source or CI check leaves the timer as it was. Correct the checkout or wait for green CI and try again.
If the upgrade stops after pausing the timer, [inspect the timer, journal and active build](../../docs/agents/local-dev.md#update-the-dev-api).
The first failed update requests the [alert](#troubleshoot-the-linear-alert) immediately, including during an upgrade.
While paused, there is no automatic retry. An installation error before the service starts creates no failure streak.

Fix the cause and rerun `deploy/dev/upgrade.sh` to finish any interrupted installation.
A rerun while paused replaces the files and leaves updates off, even if the timer was running before the failure.
Only when ready to accept `main` again, run `systemctl --user enable --now lcb-dev-sync.timer`.
Confirm the next run in the journal. Keep the new updater in place for an [API rollback](../../docs/agents/local-dev.md#update-the-dev-api). Older updaters ignore its one-commit holds.

## First install

Set `LCB_DEV_ORIGIN` in the shell to the dev API’s HTTPS origin on port 3010.
Run the following in Bash. The updater is copied separately. A new API checkout cannot change the update rules by itself.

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
  install -m 700 deploy/dev/{sync.sh,tell.sh,check.sh,check.mjs} "$root/bin/"
  install -m 600 deploy/dev/lcb-dev-sync.{service,timer} "$conf/"
  printf 'LCB_DEV_ORIGIN=%s\n' "$LCB_DEV_ORIGIN" >"$conf/lcb-dev-sync.env"
  systemd-analyze --user verify "$conf"/lcb-dev-sync.{service,timer}
  "$root/bin/sync.sh" --check
  for name in lcb-player-api lcb-dev-assets; do
    install -d -m 700 "$conf/$name.service.d"
    install -m 600 deploy/dev/checkout.conf "$conf/$name.service.d/"
  done
  systemctl --user daemon-reload
  systemctl --user start lcb-dev-sync.service
  systemctl --user enable --now lcb-dev-sync.timer
)
```

To remove the override, pause the timer, verify the original checkout and remove only the two installed `checkout.conf` files. Reload systemd and restart both services.
See [operation and rollback](../../docs/agents/local-dev.md#update-the-dev-api).

## Troubleshoot the Linear alert

After each service run, [tell.sh](tell.sh) tracks failures in `~/.local/share/localcardboard/dev` without changing the service result. Check file modification times.

- Exit status 75 means another run holds the lock, push CI has yet to appear or finish, or `main` moved during checkout or verification. The update stops and leaves both files alone. Failed CI and errors reading CI still count as failures.
- `failing` marks the first failure, which immediately requests the [workflow](../../.github/workflows/dev-sync-alert.yml). A failed dispatch retries on the next failure. Check the service journal and the GitHub CLI permissions above.
- `told` marks the last dispatch GitHub accepted. Check the Actions log to see whether Linear created an issue. Even if the job fails immediately, the next dispatch waits for a failed run more than 24 hours after acceptance.
- A successful update check clears both files. It leaves the issue open.

Anyone with dispatch access can supply the alert text on `main`. The updater sends the streak start, offered and served API commits and only the last stop line (home replaced by `~`) or exit status. Check the journal for the original cause if later runs report a held release.

The [alert script](../../.github/dev-sync-alert.ts) checks up to 50 exact matches in LCB for each of the current and former alert titles, including archived issues. An open match suppresses even a new streak without adding a comment. Renamed issues and matches outside those results can be missed. If all matches are closed, it files a new issue and links the most recently created match. If linking fails, the issue already exists and retries skip it while open.

The script refuses live runs outside `main`. For authentication errors, check the `LINEAR_API_KEY` secret in GitHub’s `ci-alerts` environment. For invalid IDs, look up the team, status and labels named in the script in Linear. Renames keep IDs. If Linear rejected a deleted ID, compare the current IDs with the constants and update the stale ones in the script.

From the repo root, preview the search and creation requests offline with no key. This assumes no match and cannot validate live IDs.

```sh
REASON='fixture failure' SINCE=2026-01-01T00:00:00Z API=fixture-new SERVED=fixture-old \
  node .github/dev-sync-alert.ts --dry-run
```
