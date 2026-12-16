# Install the dev API updater

Use this only on the Linux dev machine with the [two user services](../../docs/agents/local-dev.md#persistent-services).
It needs Node 24, Bun, Git, the GitHub CLI with read access to both repos and Actions, local Postgres with permission to create a disposable database, curl, jq, ss and flock.
The GitHub CLI must also be able to start a workflow in the API repo, which takes the `repo` scope on a classic token or Actions write access on a fine-grained one. The [alert](tell.sh) uses it.
Both services must start from their working directory. The original checkout needs a working build stamped by `dev:drift`.
Keep its commit and tracked files unchanged through the first switch so the updater can restart it on failure.
Set `LCB_DEV_ORIGIN` in the shell to the same HTTPS origin the Mac uses on port 3010.

Run these checks from the API repo. The [failure tests](test-sync.sh) use local Git repos and stand-ins for CI, builds and services.
They check failed and stale CI, a contract mismatch, a recorded contract check, a migration, a failed build, a moving branch, rollback, interruption and repeated updates.
The [alert tests](test-tell.sh) check when a streak of failed runs starts the alert, that it starts once a day at most, and that a failed send retries.
The [route tests](../../test/dev-sync.test.ts) also send incomplete and incorrectly cached replies to the real checker.

```sh
shellcheck deploy/dev/*.sh
deploy/dev/test-sync.sh
deploy/dev/test-tell.sh
npm test -- test/dev-sync.test.ts
```

For the first install, run the following in Bash. The updater is copied separately. A new API checkout cannot change the update rules by itself.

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

To update the scripts, pause the timer and wait for the service to finish. Repeat the script and unit installs, reload systemd, run the service once and enable the timer again.
To remove the override, pause the timer, verify the original checkout and remove only the two installed `checkout.conf` files. Reload systemd and restart both services.
See [operation and rollback](../../docs/agents/local-dev.md#keep-the-dev-api-in-sync-with-web).
