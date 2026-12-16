# Local development

## Keep the dev API in sync with web

The [dev timer](../../deploy/dev/lcb-dev-sync.timer) checks the two GitHub `main` branches every five minutes.
Pushing a feature branch, editing files on the Mac or pulling into `~/localcardboard` leaves the running build alone.
Test a web branch against the tailnet API separately and record both revisions.

The [updater](../../deploy/dev/sync.sh) requires successful push CI for both commits and the same player contract in both repos and the running release.
Even when both new copies agree, a changed contract waits for a [recorded check](#check-a-changed-contract) with older clients and the rollback build.
Plan changes under `drizzle` separately too.
It builds the API in a new directory, uses a disposable database with listed shops and checks the real database history without applying migrations.
The [route check](../../deploy/dev/check.sh) checks the coordinates for Tulsa and ZIP 00601, an unknown place and a refusal.
It uses the city's point to ask for nearby shops in distance order. Both routes must return HTTP 200, forbid caching and match the release's schemas.

The updater checks both commits and CI again before changing the `current` link and restarting both services.
Requests can briefly fail during a restart. If a restart or live check fails, it switches back and checks the previous build locally.
If interrupted during the switch, the next normal run uses the `pending` link to recover before contacting GitHub.
It uses the `staged` link to clean up the interrupted build. If it cannot identify the active or rollback directory, it keeps both.
The timer holds a failed pair until either branch moves. To retry the same pair after resolving the cause, remove `$root/failed` while paused.
A change to web alone gets checked against the running API without restarting it.
An unchanged pair skips the build and restart. The receipt gives the API commit, web commit and build ID in that order.

```sh
root="$HOME/.local/share/localcardboard/dev"
cat "$root/verified"
systemctl --user list-timers lcb-dev-sync.timer
journalctl --user -u lcb-dev-sync.service -n 30
systemctl --user start lcb-dev-sync.service
```

A lasting failure files a Linear issue. After every run, the [alert](../../deploy/dev/tell.sh) keeps two files in `$root`. `failing` exists from the first failed run until the next success, and its modification time is when the failures began. `told` exists once the alert for that streak was sent, and its modification time is the last send. After an hour of failures it starts the [alert workflow](../../.github/workflows/dev-sync-alert.yml). The workflow can fail after GitHub accepts it, so a lasting streak starts it again each day. An open issue with the title gains nothing from a repeat. That files one issue titled `The dev API sync has been failing for over an hour`, with the last stop line and both API commits. The home folder in a stop line is sent as `~`. A failed send retries on the next run. A success removes both files.

For a failed check, read the journal before retrying. To hold the current build, run `systemctl --user disable --now lcb-dev-sync.timer` and let any active update finish.
To roll back while paused, inspect both targets first. If `pending` exists, run the sync service to finish recovery first.
The first previous target is the original checkout. Check that it still holds the recorded build.

```sh
cd "$HOME/.local/share/localcardboard/dev"
cat current/.next/lcb-dev-build previous/.next/lcb-dev-build
mv -T --exchange current previous
systemctl --user restart lcb-player-api.service lcb-dev-assets.service
root=$PWD
(cd current && "$root/bin/check.sh" http://127.0.0.1:3000)
```

The receipt records the last automatic success. After a manual rollback, read `current/.next/lcb-dev-build` for the active build.
Resume with `systemctl --user enable --now lcb-dev-sync.timer` when the problem is resolved.
See [installation and failure tests](../../deploy/dev/README.md).

## Check a changed contract

A contract change reaches the dev API in this order:

1. The API change merges first.
2. Web `main` then carries the identical `contract.ts`. Until it does, the updater stops with `web and API contracts differ`.
3. Someone checks the change against older clients and records it. Until then, the updater stops with `contract changes need a compatibility check, from <from> to <to>`.

The two IDs are Git blob IDs of `docs/api/contract.ts`, in the running build and in API `main`. A blob ID names the file's content, so a record stays valid while `main` moves without touching the contract.

The thread that merged the API contract change runs the check, or whoever takes the alert issue.

1. Read `<from>` and `<to>` from the journal line. In an API checkout that has fetched `main`, `git diff <from> <to>` shows the change.
2. **Shape.** Write out both files' types without comments and compare them. Run this from an API checkout with dependencies installed. Equal output means only comments or layout changed. A comment can still change a rule, so go on to step 3 either way.

   ```sh
   git fetch origin main
   from=<from> to=<to>
   dir=$(mktemp -d)
   for id in "$from" "$to"; do
     mkdir "$dir/$id"
     git cat-file blob "$id" >"$dir/$id/contract.ts"
     node_modules/.bin/tsc --ignoreConfig --declaration --emitDeclarationOnly --removeComments \
       --skipLibCheck --outDir "$dir/$id" "$dir/$id/contract.ts"
   done
   cmp "$dir/$from/contract.d.ts" "$dir/$to/contract.d.ts"
   rm -r "$dir"
   ```

3. **Meaning.** Ask two questions about each changed sentence and each changed field. Can a web build made from the old contract still read and act on the new build's replies? Can web `main` still work if the API rolls back to the previous build? The running commit is the second field of `current/.next/lcb-dev-build`. Read `git diff <running commit> <API main> -- src` for changes in behavior behind the words. A new reply field is safe for older clients, but web `main` must cope without it after a rollback. A removed or renamed field, a changed type or a new refusal code breaks older clients. Roll those out in steps instead, and write no record.
4. When the shape or the server's behavior changed, run the older web revision against a disposable copy of the new build before you record anything. Follow the [verification skill](../../.agents/skills/verify-localcardboard/SKILL.md). Never use the shared dev services for this.
5. Record the result on the Linear issue for the contract change. Then write the record and start the updater.

   ```sh
   root="$HOME/.local/share/localcardboard/dev"
   printf '%s %s\n' <from> <to> >"$root/contract-checked"
   systemctl --user start lcb-dev-sync.service
   ```

The record is a plain file that holds exactly that one line, byte for byte. A link, a pipe, a blank line or a record for another pair holds the update the same way. A run removes the record once its live check passes, including a run that only rechecks web. A run that finds the checked pair already served leaves a record alone. A dry run or a failed switch keeps it for the retry.

## Detect and correct drift

Use these commands on a development checkout. Keep the timer's release directories read-only.
Set `DATABASE_URL` to the development database in your shell. Use the same search settings as the site.
Run the check from an installed checkout. Omit `--checkout` to inspect that checkout.

```sh
npm run dev:drift -- --checkout "$HOME/localcardboard"
```

The check fetches `origin/main`. To leave Git's files alone, add `--no-fetch`. That uses the last fetched commit.
Exit 0 means the checks passed. Exit 1 means drift remains or a check failed.

- **Checkout.** Check the branch, commits behind and ahead, and tracked edits. Untracked files appear for reference.
- **Dependencies.** The check compares the direct versions pinned in `bun.lock` with each installed package's version. It includes development tools. It skips indirect dependencies and file contents.
- **Migrations.** The check compares tracked migration names and SQL hashes in Drizzle's order. For `CHANGED`, `DIVERGED` or `AHEAD`, use a checkout that matches the database history or a separate development database.
- **Build.** The check compares the build ID in `.next`, the commit and a hash of tracked source, bundled data and build settings. Only `--fix` records these together. An older build or a manual rebuild needs one rebuild with `--fix`. The check cannot tell which build a service has loaded.
- **Search publication.** With no `LCB_SEARCH_SOCKET`, Postgres answers searches. With a daemon, check the published revision, confirmed generation and pending imports. These are database records. The check never asks the daemon, so read [health](../../.agents/skills/verify-localcardboard/features/health.md) to see whether it is serving that generation.

Before you correct drift, check that the database and checkout belong together. The command stops at the first unsafe or failed step.

```sh
npm run dev:drift -- --checkout "$HOME/localcardboard" --fix
```

1. The command fast-forwards only a clean `main` with no local commits. Save tracked edits before you retry. Move any untracked file that blocks the merge.
2. If dependencies differ, it runs `bun install --frozen-lockfile`.
3. For `STALE` migrations, it runs `npm run db:migrate`. If untracked SQL would run too, move that migration aside and retry. If the command fails, run it yourself and follow its retry steps. Its maintenance can fail after the migrations commit, and the next check would then show the history as current.
4. For a stale build, it runs `npm run build` and records the result. On a machine without the timer, `--fix --restart` also restarts both services, even if the build is already current. It stops before changing anything unless both services run from this checkout. On the dev machine use the updater above.
5. The command never publishes search data. For a pending change, [publish in a quiet window](database.md#publish-pending-imports). Run the check again before you test a [player search](journeys.md#find-a-card).

## Persistent services

Two user services on the development machine serve the web repo. Both run from `~/.local/share/localcardboard/dev/current` with the [checkout override](../../deploy/dev/checkout.conf). Without it, they use `~/localcardboard`.

| Service | What it serves | Local address | Tailnet port |
| --- | --- | --- | --- |
| `lcb-player-api.service` | The player API, as a production build (`npm run start`) | `http://127.0.0.1:3000` | 3010 |
| `lcb-dev-assets.service` | The [development asset server](dev-assets.md) | `http://127.0.0.1:3011` | 3011 |

`tailscale serve status` shows the two tailnet ports. Reach them at the machine's tailnet HTTPS name. The asset server is for previews only. Keep its address out of production settings.

Both units read `DATABASE_URL` from one file, `~/.config/systemd/user/lcb-player-api.env`, through `EnvironmentFile=`. The file and both units stay outside the repository, readable by their owner only. To point both services at another database, edit that one file and restart both. Never put the value in a unit, this repository or a command line.

```sh
systemctl --user status lcb-player-api.service lcb-dev-assets.service
journalctl --user -u lcb-player-api.service -n 50
systemctl --user restart lcb-player-api.service lcb-dev-assets.service
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:3011/health
```

To check which database a service uses without printing its credentials, read the name alone from the running process.

```sh
pid=$(systemctl --user show --property=MainPID --value lcb-player-api.service)
node -e '
const set = require("node:fs").readFileSync(`/proc/${process.argv[1]}/environ`, "utf8")
  .split("\0").find((line) => line.startsWith("DATABASE_URL="));
const url = set && URL.parse(set.slice(13));
console.log(url ? `database ${url.pathname.slice(1)}` : "no readable DATABASE_URL");
' "$pid"
```

The command parses the setting and prints its database name only. Never print the whole value or cut it up with text tools: a password or a socket path can sit anywhere in it.

Expect the same database name for both services. The player API serves the build in `.next`. The asset server runs the source from the same release.

Never drive these services or their database from a [verification run](../../.agents/skills/verify-localcardboard/SKILL.md). Stock changes and counted clicks belong on a copy.
