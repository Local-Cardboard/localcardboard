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

The [stock timers](../../deploy/check/schedule-stock.sh) start only when you ask inside the box. They serve one synthetic shop, `rehearsal-tulsa`. There is no external alert destination.

Use a box with a migrated copy, the listed synthetic shop, zoneinfo and a [verified search daemon](database.md#publish-pending-imports). The `rehearsal` account runs both commands. It needs Node 24 at `/usr/local/bin/node`, the checkout dependencies, access to the stock file and ownership of the daemon and snapshot.

1. Create `/srv/stock/target` inside the box as a root-only systemd environment file. Set `DATABASE_URL`, `LCB_SEARCH_SOCKET` and `LCB_SEARCH_SNAPSHOT` to this copy's settings. The timers discard `LCB_SEARCH_FULL_BUILD`.
2. Put the saved fixture at `/srv/stock/rehearsal-tulsa.json`. Use `cp -p` to keep its modified time. Omit the file to rehearse a missed delivery.
3. Run these commands inside the box. Set the first date you expect a delivery in Tulsa.

```sh
cd /checkout
deploy/check/schedule-stock.sh 2026-12-11
systemctl list-timers 'lcb-*'
systemctl start lcb-check-rehearsal-tulsa.service
journalctl -q -u lcb-check-rehearsal-tulsa.service -o cat -n 5
capture=/var/lib/lcb-stock/rehearsal-tulsa.jsonl
if test -f "$capture"; then tail -2 "$capture"; fi
```

The import runs daily at 6 am in America/Chicago. The [check](../../deploy/check/check-stock.ts) runs separately at one minute past the hour and every five minutes after that. The date sets the first deadline for a missing delivery. Both timers start immediately. A rejected file or an unconfirmed save can raise an alert before the first deadline.

At 6 am the shop needs an accepted list dated since local midnight. A late delivery counts for its own day. An accepted empty list counts.

Each check reports the source and four times in UTC.

| Field | Meaning |
| --- | --- |
| `attemptedAt` | Time the latest recorded attempt took the source lock. If it never did, the process start time. |
| `receivedAt` | Modified time of the latest accepted stock file. |
| `savedAt` | When the importer saved that delivery. |
| `publishedAt` | When search confirmed the last published save. A newer save may still be waiting. |

An unchanged file keeps the delivery and save times. Retrying it can confirm a pending publication. The local file appears on the first alert. It records one alert per incident and one recovery, even across restarts. Check the latest journal entry after every retry. The cause can change while the incident stays open.

The check reports a rejected file first, then a missed delivery. Only a current delivery with no later rejection can get time to finish publishing. For a pending revision the check reads the state of `lcb-import-rehearsal-tulsa.service`. The service state alone cannot identify the revision it tried to publish.

Before reporting a stopped or failed import, the check reads the delivery again. If a newer save replaced it, the check tries once more with that revision. If the save changes again during the retry, the check fails and leaves the local file alone. Run the check again when the import finishes.

| Issue | What to do |
| --- | --- |
| `failed-save` | Check the rejected file and its date. Supply a valid delivery newer than the last accepted one. |
| `missed` | Check the timer and the file's date. Supply the missing delivery. |
| `publishing` | The service is running and the pending save is under five minutes old. Check again after the service finishes. The local file stays unchanged. |
| `failed-refresh` | The service failed and search has not confirmed the save. Check the daemon and its paths. Repair them and retry the same file. If a full build is held, [publish in a quiet window](database.md#publish-pending-imports). |
| `unconfirmed` | Check the service state and the age of the pending save. |

```sh
systemctl show lcb-import-rehearsal-tulsa.service -p ActiveState -p Result
```

`activating` means the import is running. If five minutes have passed since `savedAt`, check immediately for another publisher holding it up. An unchanged retry keeps the original `savedAt`. If the unit is inactive, retry the same file. If you cannot read its state, check access to systemd.

A save from before this migration has no recorded revision. The check preserves the accepted delivery time. It reports a rejected file only if that attempt started after the save finished. Overlapping records leave publication unconfirmed. An unchanged retry cannot establish the old publication time. Supply the next genuine delivery.

Retry through the systemd service below. Running the importer directly does not reset the service state. If it still says `failed`, the check can report a false `failed-refresh` while the retry publishes. Starting an active service again does not run a second copy.

```sh
systemctl start lcb-import-rehearsal-tulsa.service
systemctl start lcb-check-rehearsal-tulsa.service
journalctl -q -u lcb-check-rehearsal-tulsa.service -o cat -n 5
capture=/var/lib/lcb-stock/rehearsal-tulsa.jsonl
if test -f "$capture"; then tail -2 "$capture"; fi
```

[Find a card](journeys.md#find-a-card) from the delivery and check its price. [Follow its shop link](journeys.md#follow-a-shop-link) and verify the click. Stop at the redirect. After an accepted empty list, check that this shop no longer offers the withdrawn copies.

Stop both timers with `systemctl stop lcb-import-rehearsal-tulsa.timer lcb-check-rehearsal-tulsa.timer`. A reboot loses the timers. Start them again with the same first date. The capture survives until you remove the box.

## Rehearse a restore

Only the owner of the rootless box runs [recovery](../../deploy/check/recover.sh), as root inside that box. Use a trusted export you made here. PostgreSQL restores can run SQL as the database administrator. Checksums detect damage. They cannot authenticate a backup.

### Prepare the copy

Start with a disposable, migrated database named `rehearsal`. Use the offline catalog, synthetic shops and made-up stock. Choose a listed shop within 30 miles of Tulsa, the [public client's search area](../../.agents/skills/verify-localcardboard/features/card-trip.md). Give it two copies of Lightning Bolt on one stock line at the lowest price.

- Use PostgreSQL 18 with PostGIS and the matching client tools. Keep the cluster at `/srv/pgdata`. Use peer authentication on `/run/postgresql` at port 5432. The local `postgres` account creates the database and restores extensions.
- Create an unprivileged `rehearsal` account and matching database login. It runs search and the site. Recovery grants reads, click inserts and [publication rights](database.md#publish-pending-imports) in the new database.
- Build the production site and release daemon before starting the box. Provide Node 24 at `/usr/local/bin/node`, the checkout dependencies and zoneinfo. Stop timers and keep outside traffic off. Allow space for the archive, another database, the PostgreSQL write-ahead log and two snapshots.

### Export and recover

Run the public client against the source. Require `step: "visit"` and verify the original click. Save the shop slug and the response, including the picture, offer and exact subtotal.

Run the box commands from the checkout on the host. Pick a new name for each export. Use 1 to 24 lowercase letters or digits. Start the clock before export.

```sh
B=deploy/check/box.sh
$B exec '/checkout/deploy/check/recover.sh export morning'
```

The archive and manifest in `/srv/recovery/backup_morning` share one database snapshot. Save the export time in UTC, checksums, counts and ordered record digests.

On the disposable source, [import a new price](database.md#shops-and-stock) and repeat the visit. Record the new price and click. Stop the source site and imports. Keep port 3000 free.

For each restore, use a new database name starting with `recover_` followed by 1 to 24 lowercase letters or digits.

```sh
$B exec '/checkout/deploy/check/recover.sh restore morning recover_first'
```

Read the reported backup age in seconds. Later changes need separate reconciliation. Recovery checks the archive and the exact migrations before it creates the database. It compares the restored shops, printings, stock lines, arrivals and clicks before starting search. It then builds a new snapshot and [publishes](database.md#publish-pending-imports) it in the quiet window. The site runs on loopback with fallback off. Its health check must confirm the published generation.

### Check the visit

Use the shop slug you saved. These commands assume `recover_first` and the example slug `rehearsal-1`.

```sh
$B exec 'runuser -u rehearsal -- psql -XAt -d recover_first -c "SELECT count(*) FROM shop_click"'
$B probe docs/api/card-trip.ts http://127.0.0.1:3000 rehearsal-1
$B exec 'runuser -u rehearsal -- psql -XAt -d recover_first' <<'SQL'
SELECT count(*) OVER (), s.slug, c.page, c.scryfall_id
FROM shop_click c JOIN shop s ON s.id = c.shop_id
ORDER BY c.clicked_at DESC LIMIT 1;
SQL
```

1. Require `step: "visit"`. Match the original picture, printing switch, shop price, offered printing, warnings and two-copy subtotal. Check the 302 location. Never follow the redirect.
2. Expect one new click on the recovered copy for that shop, page `card` and the first offer match's printing. Check that the source still has its later price and click. Read `/srv/recovery/recover_first/web.log` for failed requests or a lost click.
3. Restart `p2-search-recover_first` and `p2-site-recover_first` inside the box. Check `/api/health` for `ok: true` and `searches: "daemon"`. Repeat the visit with the new starting count.

On failure, keep traffic off. Inspect the failed step and the unit logs. Stop any remaining units for that attempt. Leave its files and database alone. Retry the same good export with a fresh name such as `recover_second`. A damaged or incompatible export needs a known good backup and its matching checkout.

Before teardown, save the backup age, later changes, visit checks and peak memory and disk use. Record elapsed time from export to the first correct visit and its verified click. Include any time spent changing the source. Use `$B down` after each rehearsal, including a failed one. This removes every copy, archive and service in the box.

Run the [failure and retry tests](../../deploy/check/test-recovery.sh) in a separate fresh box with the same setup. Run `$B exec /checkout/deploy/check/test-recovery.sh` and repeat the visit on `recover_retry`. Save the results before removing this box too.

Ronny reviews the results before deciding whether to route traffic. The rehearsal changes no traffic and sets no production recovery target.
