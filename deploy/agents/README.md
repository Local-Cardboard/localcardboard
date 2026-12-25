# Rent a server for many agents

A short-lived Ubuntu 26.04 server for running agents in parallel. It serves no players. [The live server](../../docs/agents/server.md) has its own guide.

## Set it up once

1. Create the server from a bootable disk, with your SSH key.
2. From a checkout, copy [`setup.sh`](setup.sh) over and run it.

   ```sh
   scp deploy/agents/setup.sh root@SERVER:
   ssh root@SERVER ./setup.sh
   ```

   It installs the tools, Postgres and a firewall, and makes the `agent` account. It takes a few minutes and is safe to run again. It asks for no passwords.

3. Sign in with `ssh -t root@SERVER tailscale up`, then as `agent` with `gh auth login`, `gh auth setup-git`, `claude` and `codex login`.
4. As `agent`, clone the repository to `~/localcardboard` and run `bun install --frozen-lockfile`.
5. Copy the card database from the dev machine. [Verification copies](../../.agents/skills/verify-localcardboard/SKILL.md#launch) start from it.

   ```sh
   ssh agent@SERVER createdb localcardboard
   pg_dump -Fc localcardboard | ssh agent@SERVER pg_restore --no-owner --no-privileges -d localcardboard
   ```

## Limits

`setup.sh` writes these to `/etc/environment`. They suit 48 CPUs and 192 GB. Sign in again after changing them. Agents that are already running keep the old ones.

| Setting | Server | Without it |
| --- | --- | --- |
| `LCB_HEAVY_SLOTS` | 4 heavy commands at a time | 2 |
| `LCB_TEST_RUNS` | 6 test runs on Postgres at a time, one per worktree | 1 |

If the load average stays above the number of CPUs, lower them.

## End a session

Push every branch first. This lists worktrees with uncommitted files, and commits that are on no remote:

```sh
cd ~/localcardboard
git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r dir; do
  [ -z "$(git -C "$dir" status --porcelain)" ] || echo "uncommitted: $dir"
done
git log --branches --not --remotes --oneline
```

Shut the server down with `ssh root@SERVER poweroff` and wait for it to stop. Then destroy it and keep its disk. A server that is only stopped still costs money, and so does the disk. Delete both when you are finished for good.

## If Postgres is damaged

Postgres here doesn't wait for the disk, so a crash or a server destroyed while running can damage its databases. They are all copies. As root, make an empty server, run `setup.sh` again and repeat the card database step above.

```sh
pg_dropcluster --stop 18 main
pg_createcluster --locale C.UTF-8 --encoding UTF8 18 main
./setup.sh
```

## Undo

Remove both lines from `/etc/environment` and delete `/etc/environment.d/60-localcardboard.conf` to go back to the usual limits. No other machine sets them. Reverting the change that added this folder removes the settings too.
