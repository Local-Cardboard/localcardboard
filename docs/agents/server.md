# Server

The real server does not exist yet. Server work proves itself first in a rehearsal box on this machine.

## The rehearsal box

`deploy/check/box.sh` makes a throwaway server on demand. It is Ubuntu 26.04 in a rootless podman container, with systemd as PID 1. It is capped at 2 CPUs and 4 GB with no swap, the size Ronny chose for the server. It needs podman: `sudo agent-pkg-install podman`. No sudo is needed after that.

Run it from the checkout's root:

```sh
B=deploy/check/box.sh
$B up
$B exec 'systemctl is-system-running'
$B down
```

- `up` builds the image from `deploy/check/Containerfile`, starts the box and waits until systemd says `running`. It prints how many seconds that took. It exits 1 when the box boots degraded, or is not running 60 s after it starts. A slow first image build does not count against the 60 s.
- `exec <command...>` runs the words as one command line with bash in the box, the way `ssh` does. It exits with the command's exit code.
- `put <file> <path in box>` and `get <path in box> <file>` copy one file in or out.
- `reboot` restarts the box and waits until systemd says `running` again.
- `probe [NAME=value...] <script> [args...]` runs a Node script in a second container. It shares the box's network, so `127.0.0.1` is the box. It has no CPU or memory cap, so a load probe takes none of the site's 2 CPUs. Each `NAME=value` word before the script becomes a setting the script reads from `process.env`.
- `outside <command...>` runs a command line in a second container on the box's network, the way another machine reaches the server. The box's address is in `$BOX_ADDRESS`.
- `down` removes the box, any `probe` or `outside` container still running and the box's network. It removes nothing else.

Each checkout gets its own box, `lcb-box-<checkout>`, on a podman network of its own. `up` and `reboot` keep their report as a numbered file in `~/lcb-box/<checkout>/evidence/`.

Inside the box, the checkout is at `/checkout`. It is a throwaway overlay: the box may write to it, and the writes stay out of the checkout. They go at the next `reboot`, not only at `down`, so a file the box must keep across a reboot lives outside `/checkout`, for example under `/srv`. `probe` and `outside` see the checkout read-only at `/checkout` and start there, so a path means the same thing on both sides. They run the official `node:24` image, which podman pulls on first use. It carries bash, curl, openssl and an ssh client.

The image holds `openssh-server`, and a package starts its service at install, as on a real server.

### The cap

`up` reads the cap from the host and exits 1 when it did not apply. It checks what `podman inspect` asked for and the box's cgroup files: `memory.max` 4294967296, `memory.swap.max` 0 and `cpu.max` `200000 100000`. Inside the box, `nproc` and `free` show the host's CPUs and memory, not the cap. Rootless podman applies the cap only when the user's slice has the cpu and memory controllers. This machine has them.

This machine has a 32 GB swap device. The box is started with no swap, so a unit over its limit is killed, as on the real server.

## Load probes

Two load probes for `/api/suggest` sit beside the script. Run them with `probe`, so they take none of the site's CPU.

```sh
$B probe deploy/check/suggest-load.mjs http://127.0.0.1:3000 src/tools/bench/card-names.txt 8 suggest-8
$B probe deploy/check/flood.mjs http://127.0.0.1:3000 64 20 flood-64
```

- `suggest-load.mjs` types each card name the way a player does, one request per letter from 2 to 8 letters, with the given number of clients at once. It prints one JSON line with the times.
- `flood.mjs` has many clients send new texts for some seconds, so no cache can help. It prints one JSON line with the times.

## What the box cannot show

- A container is not Vultr's kernel, disk, network or vCPU. Times do not carry over.
- Cloudflare, the Vultr firewall and Vultr's backups cannot be rehearsed here.
- systemd puts `/tmp` in memory inside the box, so a file unpacked there counts against the 4 GB. Unpack under `/srv`.
- A change to the checkout after `up` may show in the box, but the overlay does not promise it. Build the site and the search daemon on this machine before `up`, and send later files in with `put`.
- The image sets no `LANG`. A Vultr image may differ.

## Rehearse a missed stock delivery

The [stock timers](../../deploy/check/schedule-stock.sh) start only when you ask inside the box. Use one synthetic shop. There is no external alert destination.

Use a box with a migrated copy, a listed synthetic shop, zoneinfo and a [verified search daemon](database.md#publish-pending-imports). The `rehearsal` account runs both commands. It needs Node 24 at `/usr/local/bin/node`, the checkout dependencies, access to the stock file and ownership of the daemon and snapshot.

1. Create `/srv/stock/target` inside the box as a root-only systemd environment file. Set `DATABASE_URL`, `LCB_SEARCH_SOCKET` and `LCB_SEARCH_SNAPSHOT` to this copy's settings. The timers discard `LCB_SEARCH_FULL_BUILD`.
2. Put the saved fixture at `/srv/stock/rehearsal-tulsa.json`. Use `cp -p` to keep its modified time. Omit the file to rehearse a missed delivery.
3. Run these commands inside the box. Set the first date you expect a delivery in Tulsa.

```sh
cd /checkout
deploy/check/schedule-stock.sh rehearsal-tulsa 2026-12-11
systemctl list-timers 'lcb-*'
journalctl -u lcb-check-rehearsal-tulsa.service -o cat
cat /var/lib/lcb-stock/rehearsal-tulsa.jsonl
```

The import runs daily at 6 am in America/Chicago. The [check](../../deploy/check/check-stock.ts) runs separately at one minute past the hour and every five minutes after that. At 6 am a delivery dated before local midnight is late. A late delivery can cover its own day. An accepted empty list counts.

Each check reports the source and four times in UTC. `attemptedAt` is the start of the latest recorded attempt. `savedAt` dates the last save with a revision. `receivedAt` comes from its matching stock arrival. `publishedAt` dates the last save that search confirmed, even if a newer save is pending. Older runs without a recorded revision cannot prove publication. An unchanged file leaves those last three times alone unless the retry publishes a pending change.

The local file starts with the first alert. It records one alert until recovery, even across checks and restarts. Read the journal for the current cause.

| Issue | What to do |
| --- | --- |
| `missed` | Check the timer and the file's date. Supply the missing delivery. |
| `failed-save` | Check the rejected file and its date. Supply a valid delivery newer than the last accepted one. |
| `failed-refresh` | The save committed. Repair the daemon or its paths. Retry the same file. If a full build is held, [publish it in a quiet window](database.md#publish-pending-imports). |

Retry and check the result. Starting an active service again does not run a second copy.

```sh
systemctl start lcb-import-rehearsal-tulsa.service
systemctl start lcb-check-rehearsal-tulsa.service
tail -2 /var/lib/lcb-stock/rehearsal-tulsa.jsonl
```

Check the [shop price and link](journeys.md#publish-stock). Stop both timers with `systemctl stop lcb-import-rehearsal-tulsa.timer lcb-check-rehearsal-tulsa.timer`. A reboot loses the timers. Start them again with the same first date. The capture survives until you remove the box.
