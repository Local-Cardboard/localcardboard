# Rent a server for many agents

A short-lived Ubuntu 26.04 server for running agents in parallel. It serves no players. [The live server](../../docs/agents/server.md) has its own guide.

## Set it up once

1. Create the server from a bootable disk, with your SSH key.
2. From a checkout, copy [`setup.sh`](setup.sh) over and run it.

   ```sh
   scp deploy/agents/setup.sh root@SERVER:
   ssh root@SERVER ./setup.sh
   ```

   It installs the tools, T3 Code, Postgres and a firewall, and makes the `agent` account. It takes a few minutes and asks for no passwords. Run it again after moving the disk to a server of another size, as Postgres's memory depends on the server's.

3. Sign in with `ssh -t root@SERVER tailscale up --operator=agent`, then as `agent` with `gh auth login`, `gh auth setup-git`, `claude` and `codex login`.
4. As `agent`, clone the repository to `~/localcardboard` and run `bun install --frozen-lockfile`.
5. Copy the card database from the dev machine. [Verification copies](../../.agents/skills/verify-localcardboard/SKILL.md#launch) start from it.

   ```sh
   ssh agent@SERVER createdb localcardboard
   pg_dump -Fc localcardboard | ssh agent@SERVER pg_restore --no-owner --no-privileges -d localcardboard
   ```

6. As `agent`, run `t3 pair --tailscale` and open the link it prints on your own device. The link is a password for five minutes. The tailnet needs [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates). Then add `~/localcardboard` as a project.

T3 Code runs as the `t3code.service` user service and listens on `127.0.0.1` only. Don't run `t3 up --lan`. Check the service with `t3 service status`.

## Limits

`setup.sh` writes these to `/etc/environment`. They are an estimate for 32 CPUs and 64 GB. To change them, run `ssh root@SERVER LCB_TEST_RUNS=4 LCB_HEAVY_SLOTS=2 ./setup.sh` with your numbers. T3 Code and its agents keep the old limits until you run `t3 service restart` as `agent`, which stops running agents.

| Setting | Server | Without it |
| --- | --- | --- |
| `LCB_HEAVY_SLOTS` | 2 heavy commands at a time | 2 |
| `LCB_TEST_RUNS` | 4 test runs on Postgres at a time, one per worktree | 1 |

If the load average stays above the number of CPUs, lower them.

## Security updates

Security updates install by themselves, but they don't restart Postgres, as that would end the test runs going. Postgres keeps its old libraries until it restarts, and new versions of Postgres itself wait for you. After booting the server and before starting agents, or once they are done, apply both and reboot:

```sh
ssh root@SERVER 'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade && reboot'
```

The reboot stops every agent. Automatic updates leave T3 Code and its agents running, on the old libraries until then.

## End a session

Push every branch first. As `agent`, list worktrees with uncommitted files, commits that are on no remote (those of detached worktrees too) and stashes. No output means nothing is left behind:

```sh
cd ~/localcardboard
git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r dir; do
  [ -z "$(git -C "$dir" status --porcelain)" ] || echo "uncommitted: $dir"
done
git log --oneline --branches $(git worktree list --porcelain | sed -n 's/^HEAD //p') --not --remotes
git stash list
```

Shut the server down with `ssh root@SERVER poweroff` and wait for it to stop. Then destroy it and keep its disk. A server that is only stopped still costs money, and so does the disk. Delete both when you are finished for good. The disk also holds T3 Code's threads, so move or copy any you want to keep first.

## If Postgres is damaged

Postgres here doesn't wait for the disk, so a crash or a server destroyed while running can damage its databases. They are all copies. As root, make an empty server, run `setup.sh` again and repeat the card database step above.

```sh
pg_dropcluster --stop 18 main
pg_createcluster --locale C.UTF-8 --encoding UTF8 18 main
./setup.sh
```

## Undo

Remove both lines from `/etc/environment` and delete `/etc/environment.d/60-localcardboard.conf` to go back to the usual limits. No other machine sets them. Reverting the change that added this folder removes the settings too.
