# Install the dev API updater

Use this only on the Linux dev machine with the [two user services](../../docs/agents/local-dev.md#persistent-services).
It needs Node 24, Bun, Git, the GitHub CLI with read access to `Local-Cardboard/localcardboard-api` and its Actions runs, local Postgres with permission to create a disposable database, curl, jq, ss and flock.
The GitHub CLI must also be able to start a workflow in the API repo, which takes the `repo` scope on a classic token or Actions write access on a fine-grained one. See [alert troubleshooting](#troubleshoot-the-linear-alert).
Both services must start from their working directory. The original checkout needs a working build stamped by `dev:drift`.
Keep its commit and tracked files unchanged through the first switch so the updater can restart it on failure.

Run these checks from the API repo. The [failure tests](test-sync.sh) use one local API repo and stand-ins for CI, builds and services.
They check failed and stale CI, legacy receipts and holds, a recorded API contract check, a migration, a failed build, a moving branch, rollback, interruption and repeated updates.
The [route tests](../../test/dev-sync.test.ts) also send incomplete and incorrectly cached replies to the real checker.

```sh
shellcheck deploy/dev/*.sh
deploy/dev/test-sync.sh
deploy/dev/test-tell.sh
DATABASE_URL= TEST_DATABASE=pglite npm test -- test/dev-sync.test.ts test/dev-sync-alert.test.ts
```

## Upgrade an existing installation

After merge, use Bash in a clean, separate API checkout at the merged `main` revision.
Leave the running checkout, service overrides, environment files, links and state files alone.
The old updater's failed API commits stay on hold. On the next run, a managed build already at `main` gets one in-place check if its receipt uses the old format.
If the timer was both active and enabled, the upgrade runs the updater once before resuming the timer.
That run can recover an interrupted switch or promote a new build and restart both services.

**Paused installations.** Use the same commands. If the timer was stopped or disabled, the upgrade replaces the files and reloads systemd without starting the updater. The timer stays off.
A [manual rollback](../../docs/agents/local-dev.md#update-the-dev-api) creates no hold, so the updater could reinstall the rejected build.

```bash
(
  set -eu
  root="$HOME/.local/share/localcardboard/dev"
  conf="$HOME/.config/systemd/user"
  timer_state=$(systemctl --user show lcb-dev-sync.timer -p ActiveState --value)
  unit_state=$(systemctl --user show lcb-dev-sync.timer -p UnitFileState --value)
  systemctl --user disable --now lcb-dev-sync.timer
  while true; do
    state=$(systemctl --user show lcb-dev-sync.service -p ActiveState --value)
    case "$state" in
      inactive|failed) break ;;
      active|activating|deactivating) sleep 2 ;;
      *) echo "Unexpected sync state: $state" >&2; exit 1 ;;
    esac
  done
  install -m 700 deploy/dev/{sync.sh,tell.sh,check.sh,check.mjs} "$root/bin/"
  install -m 600 deploy/dev/lcb-dev-sync.{service,timer} "$conf/"
  systemd-analyze --user verify "$conf"/lcb-dev-sync.{service,timer}
  systemctl --user daemon-reload
  if [[ $timer_state != active || $unit_state != enabled ]]; then
    echo 'Upgrade complete. Updates remain paused.'
    exit 0
  fi
  systemctl --user start lcb-dev-sync.service
  journalctl --user -u lcb-dev-sync.service -n 30
  systemctl --user enable --now lcb-dev-sync.timer
  systemctl --user list-timers lcb-dev-sync.timer
)
```

After a paused upgrade, run `systemctl --user enable --now lcb-dev-sync.timer` only when you are ready to accept `main` again.
If a step fails before the timer resumes, leave it paused. [Check the journal and active build](../../docs/agents/local-dev.md#update-the-dev-api) before retrying.
A failed service run still counts toward the [alert](#troubleshoot-the-linear-alert).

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
  link_once "$HOME/localcardboard" "$root/current"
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

- `failing` marks the first failure. The first failed run more than an hour later requests the [workflow](../../.github/workflows/dev-sync-alert.yml). A failed dispatch retries on the next failure. Check the service journal and the GitHub CLI permissions above.
- `told` marks the last dispatch GitHub accepted. Check the Actions log to see whether Linear created an issue. Even if the job fails immediately, the next dispatch waits for a failed run more than 24 hours after acceptance.
- A successful update check clears both files. It leaves the issue open.

Anyone with dispatch access can supply the alert text on `main`. The updater sends the streak start, offered and served API commits and only the last stop line (home replaced by `~`) or exit status. Check the journal for the original cause if later runs report a held release.

The [alert script](../../.github/dev-sync-alert.ts) checks up to 50 exact title matches in LCB, including archived issues. An open match suppresses even a new streak without adding a comment. Renamed issues and matches outside that page can be missed. If all matches are closed, it files a new issue and links the most recently created match. If linking fails, the issue already exists and retries skip it while open.

The script refuses live runs outside `main`. For authentication errors, check the `LINEAR_API_KEY` secret in GitHub’s `ci-alerts` environment. For invalid IDs, look up the team, status and labels named in the script in Linear. Renames keep IDs. If Linear rejected a deleted ID, compare the current IDs with the constants and update the stale ones in the script.

From the repo root, preview the search and creation requests offline with no key. This assumes no match and cannot validate live IDs.

```sh
REASON='fixture failure' SINCE=2026-01-01T00:00:00Z API=fixture-new SERVED=fixture-old \
  node .github/dev-sync-alert.ts --dry-run
```
