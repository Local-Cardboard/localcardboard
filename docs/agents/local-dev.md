# Local development

## Detect and correct drift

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
4. For a stale build, it runs `npm run build` and records the result. Run both printed restart commands to load it. Add `--restart` to `--fix` to restart both services after the build. With a current build it still restarts both, so repeat it after a failed restart. `--restart` works only for the checkout both services run from. For any other checkout the command stops before it changes anything.
5. The command never publishes search data. For a pending change, [publish in a quiet window](database.md#publish-pending-imports). Run the check again before you test a [player search](journeys.md#find-a-card).

## Persistent services

Two user services on the development machine serve the web repo. Both run from the shared checkout at `~/localcardboard`.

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

Expect the same database name for both services. The player API serves the build in the shared checkout's `.next`, so it changes only after a [rebuild and restart](#detect-and-correct-drift). The asset server runs the checkout's source and needs a restart after a pull.

Never drive these services or their database from a [verification run](../../.agents/skills/verify-localcardboard/SKILL.md). Stock changes and counted clicks belong on a copy.
