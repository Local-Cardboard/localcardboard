# Local development

## Keep the dev API in sync with web

Follow the [installation guide](../../deploy/dev/README.md) on the Linux dev machine.
The [timer](../../deploy/dev/lcb-dev-sync.timer) schedules the first check one minute after activation and the next five minutes after the sync service becomes inactive.
Only the two GitHub `main` branches qualify. Keep the original checkout unchanged while it serves traffic or provides rollback.

The [updater](../../deploy/dev/sync.sh) requires green push CI for both revisions before promotion.
It builds a new API against a disposable database and checks drift against the dev database without migrating it.
Changes under `drizzle` need a separate rollout. A web-only update against an installed release checks the running API without restarting it.
The updater does not run the web app. Test web changes separately and record both revisions.

**Investigate before retrying.** Read the journal back to the first failure. For repeated failures or a missing issue, [check the Linear alert](../../deploy/dev/README.md#troubleshoot-the-linear-alert).

```sh
systemctl --user list-timers lcb-dev-sync.timer
journalctl --user -u lcb-dev-sync.service -n 30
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

Both process directories must resolve to `current`. The stamp's first two fields must match the build ID and Git commit respectively.
`$root/verified` records the last written API commit, web commit and build ID. It can lag a switch or manual rollback.

- **Interrupted update.** If `pending` or `staged` is a link, leave it in place. Run `systemctl --user start lcb-dev-sync.service`. A normal run restores and locally checks the `pending` build if present, cleans up staging and can continue into another update. A dry run refuses recovery. Recheck the active build even if the command fails. If recovery stalls or paths disagree, stay paused and preserve both builds.
- **Failed switch.** The updater marks the pair in `$root/failed` before switching. A restart or live check failure triggers an attempted rollback. If the journal reports a hold, wait for either branch to move or fix the cause and run `rm -- "$root/failed"` while paused to allow the same pair. Failures before marking the pair normally retry automatically.
- **Late failure.** Once `pending` becomes `previous`, a receipt failure leaves the new build in place. A matching API already running from a managed release bypasses the hold. Fix the receipt problem and run the service again. Check [approval consumption](#check-a-changed-contract) before retrying after a rollback.

For a normal retry, run `systemctl --user start lcb-dev-sync.service` and check the journal again.

**Manual rollback.** Stay paused. Resolve interrupted updates first. Inspect `current` and `previous` with the stamp and Git checks above. Confirm the rollback target still has clean tracked files and a compatible build, especially if it is the original checkout. Restarts briefly interrupt requests.

```sh
(
  set -eu
  cd "$HOME/.local/share/localcardboard/dev"
  root=$PWD
  test ! -L pending && test ! -L staged || exit 1
  mv -T --exchange current previous
  systemctl --user restart lcb-player-api.service lcb-dev-assets.service
  (cd current && "$root/bin/check.sh" http://127.0.0.1:3000)
  curl -qfsS --max-time 8 --noproxy '*' --retry 5 --retry-connrefused --retry-delay 1 \
    http://127.0.0.1:3011/health
)
```

Confirm asset health reports `ok: true` and recheck both process directories.
Resume with `systemctl --user enable --now lcb-dev-sync.timer` only when ready to take updates again.

## Check a changed contract

Merge the API change first and copy `docs/api/contract.ts` to web's `src/lib/api/contract.ts`.
The two proposed copies must match byte for byte. Approval cannot bypass `web and API contracts differ`.
If the running API's contract differs from the proposed API's, the updater also requires a recorded compatibility check, even for comments.

**Compare the files.** In an API checkout with dependencies installed, run `git fetch origin main`.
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

**Review meaning even when declarations match.** Compare comments, server behavior and web consumers.
Use `git diff "$running" origin/main -- src` with `running` set to the API commit from the active stamp.
Can older web clients still act on new replies? Can web `main` still finish the same action after an API rollback?
Extra fields are safe only if older consumers tolerate them and newer clients handle their absence.
Check changed types, missing fields and unfamiliar refusals. Stage incompatible changes and withhold approval if either direction is uncertain.

For shape or behavior changes, [verify both combinations on disposable copies](../../.agents/skills/verify-localcardboard/SKILL.md).
Record revisions, blob IDs and results on the change's Linear issue.
Approval covers a pair of contract blobs, so it can still match after other code changes. Revisit behavior if either branch moves.

**Record the reviewed pair.** On the paused dev machine, use the API checkout above.
Confirm the IDs still match the running and proposed contracts. Enter the reviewed IDs again.
The updater needs a regular file with exactly one space and a final newline. Inspect any existing record before replacing it.

```bash
(
  set -eu
  root="$HOME/.local/share/localcardboard/dev"
  read -rp 'Reviewed running blob: ' from
  read -rp 'Reviewed proposed blob: ' to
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
  systemctl --user start lcb-dev-sync.service
)
```

A dry run (`sync.sh --check`), the “Already serving the checked pair” exit and failures before or during the update's live check leave the record alone.
A normal run removes it immediately after that check passes, even for a web-only recheck.
If saving `previous` then fails, recovery can restore the old build with approval already gone.
[Check the active build](#keep-the-dev-api-in-sync-with-web) and whether the record remains. Reissue it only for a still-needed, verified transition.

## Detect and correct drift

Run `bun install --frozen-lockfile` in a development checkout. Keep managed releases read-only.
Set `DATABASE_URL` privately in your shell and use the site's search settings.
Omit `--checkout` to inspect the checkout you run from.

```sh
npm run dev:drift -- --checkout "$HOME/localcardboard"
```

The [check](../../src/tools/dev-drift.ts) fetches `origin/main`. Use `--no-fetch` for inspection against the cached revision.
Exit 1 means drift or a failed check. Confirm the checkout and database belong together before running repairs.

```sh
npm run dev:drift -- --checkout "$HOME/localcardboard" --fix
```

Repairs stop at the first unsafe or failed step.

- **Checkout and dependencies.** Use a clean `main` with no local commits. Save tracked edits and move untracked files that block the fast-forward. A direct dependency version mismatch triggers a frozen install.
- **Migrations.** Only `STALE` history triggers `npm run db:migrate`. Move untracked migrations aside first. If migration fails, rerun that command in the target checkout and follow its recovery instructions. Maintenance can fail after the migrations commit, even when the next drift check shows current history. For `CHANGED`, `DIVERGED` or `AHEAD`, use a matching checkout or separate dev database.
- **Build.** Let `--fix` rebuild and stamp a stale or unrecorded build. The stamp cannot tell you what a process loaded. On machines without the updater, `--fix --restart` first checks both units' configured working directories against the checkout. It restarts both at the build step even for a current build. On the managed machine use the updater.
- **Search.** Without `LCB_SEARCH_SOCKET`, Postgres answers searches. With a daemon, the check reads publication records only. Repairs never publish. [Publish pending changes explicitly](database.md#publish-pending-imports) in a quiet window, rerun the check and confirm the serving generation in [health](../../.agents/skills/verify-localcardboard/features/health.md) before testing a [player search](journeys.md#find-a-card) on a copy.

## Persistent services

The API repo owns the player API and preview assets for web development. Both run from `~/.local/share/localcardboard/dev/current` with the [checkout override](../../deploy/dev/checkout.conf). Without it, they use `~/localcardboard`.

| Service | What it serves | Local address | Tailnet port |
| --- | --- | --- | --- |
| `lcb-player-api.service` | The production build in `.next` (`npm run start`) | `http://127.0.0.1:3000` | 3010 |
| `lcb-dev-assets.service` | The [development asset server](dev-assets.md) from source | `http://127.0.0.1:3011` | 3011 |

`tailscale serve status` shows the two tailnet ports. Reach them at the machine's tailnet HTTPS name. The asset server is for previews only. Keep its address out of production settings.

Both units read `DATABASE_URL` from one file, `~/.config/systemd/user/lcb-player-api.env`, through `EnvironmentFile=`. The file and both units stay outside the repository, readable by their owner only. To point both services at another database, edit that one file and restart both. Never put the value in a unit, this repository or a command line.

```sh
systemctl --user status lcb-player-api.service lcb-dev-assets.service
journalctl --user -u lcb-player-api.service -n 50
systemctl --user restart lcb-player-api.service lcb-dev-assets.service
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:3011/health
```

From the API checkout with Node 24, check the explicit database name in the main process environment.
Repeat with `lcb-dev-assets.service`. Both should name the same database.
The [name helper](../../test/test-database.ts) uses the last decoded `database` query value when present, otherwise the decoded path.

```sh
pid=$(systemctl --user show --property=MainPID --value lcb-player-api.service)
node --input-type=module - "$pid" <<'NODE'
import { readFileSync } from "node:fs";
import { databaseName } from "./test/test-database.ts";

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
