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

Each checkout has its own box and network. `$B help` prints the box name and evidence folder. The name starts with `lcb-box-` and up to 24 characters of the checkout's folder name. A hash of the full path keeps checkouts with the same folder name apart. Run `$B down` before moving a checkout.

`up` starts the image by the ID its build returned. A concurrent build can move the shared tag without changing which image starts. `up` and `reboot` keep numbered reports in the evidence folder.

Inside the box, the checkout is at `/checkout`. It is a throwaway overlay: the box may write to it, and the writes stay out of the checkout. They go at the next `reboot`, not only at `down`, so a file the box must keep across a reboot lives outside `/checkout`, for example under `/srv`. `probe` and `outside` see the checkout read-only at `/checkout` and start there, so a path means the same thing on both sides. They run the official `node:24` image, which podman pulls on first use. It carries bash, curl, openssl and an ssh client.

The image holds `openssh-server`, and a package starts its service at install, as on a real server.

### The cap

`up` reads the cap from the host and exits 1 when it did not apply. It checks what `podman inspect` asked for and the box's cgroup files: `memory.max` 4294967296, `memory.swap.max` 0 and `cpu.max` `200000 100000`. Inside the box, `nproc` and `free` show the host's CPUs and memory, not the cap. Rootless podman applies the cap only when the user's slice has the cpu and memory controllers. This machine has them.

This machine has a 32 GB swap device. The box is started with no swap, so a unit over its limit is killed, as on the real server.

### Older boxes

Earlier versions used the folder name alone. Two checkouts could share a box even when the names differed in case or punctuation. Either checkout's `down` removed it. The current script leaves these boxes alone. It reports an older box on `up`, on `down` and when this checkout's box is missing. The old evidence stays in `~/lcb-box/<folder>/evidence/`.

Use the name from the warning in place of `lcb-box-example`. Check which checkout the box mounts.

```sh
OLD=lcb-box-example
podman inspect -f '{{range .Config.CreateCommand}}{{println .}}{{end}}' "$OLD" | grep :/checkout:
```

Only remove the box if it is yours and nobody else uses it. Copy out anything you need with `podman cp`. These commands remove its helpers, the box and its network. An older `box.sh` can remove a sibling's box, so use Podman directly.

```sh
podman ps -aq --filter "label=lcb.box=$OLD" --filter label=lcb.box.helper=yes | xargs -r podman rm -f -t 0
podman rm -f -t 10 "$OLD"
podman network rm "$OLD-net"
```

## Load probes

Two load probes for `/api/suggest` sit beside the script. Run them with `probe`, so they take none of the site's CPU.

```sh
$B probe deploy/check/suggest-load.mjs http://127.0.0.1:3000 src/tools/bench/card-names.txt 8 suggest-8
$B probe deploy/check/flood.mjs http://127.0.0.1:3000 64 20 flood-64
```

- `suggest-load.mjs` types each card name the way a player does, one request per letter from 2 to 8 letters, with the given number of clients at once. It prints one JSON line with the times.
- `flood.mjs` has many clients send new texts for some seconds, so no cache can help. It prints one JSON line with the times.

## Check the search standby

Run this rehearsal after changing either reader, publication or search admission limits.

Use a production build in a disposable box with a [published snapshot](database.md#publish-pending-imports) and generated stock. Start two copies of the same binary as the site user. Both must use the permanent file, never a copy of it. For example, in separate services inside the box run these commands with the same absolute `LCB_SEARCH_SNAPSHOT` path.

```sh
lcb-search serve --snapshot "$LCB_SEARCH_SNAPSHOT" --socket /run/lcb/search.sock --threads 2
lcb-search serve --snapshot "$LCB_SEARCH_SNAPSHOT" --socket /run/lcb/standby.sock --threads 2
```

Set `LCB_SEARCH_SOCKET=/run/lcb/search.sock` and `LCB_SEARCH_STANDBY_SOCKET=/run/lcb/standby.sock` on the site, importers and publisher. For this check, give the site `LCB_SEARCH_FALLBACK=off` so a SQL search cannot hide a reader failure. Leave the data unchanged. The following commands assume the primary service is `lcb-searchd`. The pause ends even if the probe fails.

```sh
(
  set -eu
  B=deploy/check/box.sh
  URL=http://127.0.0.1:3000
  probe=deploy/check/search-rush.mjs
  reference=$($B probe "$probe" "$URL" both)
  trap '$B exec "systemctl kill -s CONT lcb-searchd"' EXIT
  $B exec 'systemctl kill -s STOP lcb-searchd'
  sleep 6
  printf '%s\n' "$reference" | $B probe "$probe" "$URL" standby
)
```

Expect `"matched":2400` from 120 searches a second for 20 seconds. The probe compares each complete page with its healthy answer, including shop prices and order. It reads health before and after. While paused, the primary must fail and the standby must be current. Check `/api/health` six seconds after resuming. Both readers should say `ok`. Restore the site's original fallback setting. Remove the standby setting from all three callers before retiring the second service.

## Check the rush with both readers frozen

Keep the same rehearsal data. Start the site with both readers and `LCB_SEARCH_FALLBACK=postgres`. In this example the two services inside the box are `lcb-searchd` and `lcb-standby`. Pause both after recording the healthy answers. Stopping the services would close the connections and miss the wait on a silent reader.

```sh
(
  set -eu
  B=deploy/check/box.sh
  URL=http://127.0.0.1:3000
  probe=deploy/check/search-rush.mjs
  reference=$($B probe "$probe" "$URL" both)
  trap '$B exec "systemctl kill -s CONT lcb-searchd lcb-standby"' EXIT
  $B exec 'systemctl kill -s STOP lcb-searchd lcb-standby'
  sleep 6
  printf '%s\n' "$reference" | $B probe "$probe" "$URL" postgres
)
```

Expect `"matched":2400`. Health must report both readers failed and searches on Postgres before and after the rush. Six seconds after the pause ends, check that both readers are back and the same site is searching on the daemon. Restore the site's original settings even if the probe failed.

## Time broad searches

From the repository root, use a quiet box with the production build, the full catalog and enough generated offers to fill a page of 175 cards for each [search](../../src/tools/bench/broad-searches.txt) within 30 miles of Tulsa. Keep the data fixed. Try both paths with [the same site](../../deploy/check/broad-search.mjs).

1. Start the site with the socket of a published daemon and `LCB_SEARCH_FALLBACK=off`. Run `$B probe deploy/check/broad-search.mjs http://127.0.0.1:3000 daemon`.
2. Restart the site with `LCB_SEARCH_SOCKET=` to force Postgres. Run `$B probe deploy/check/broad-search.mjs http://127.0.0.1:3000 postgres`.

The probe checks health before and after. It warms each search once, then times 20 requests in turn, rotating which comes first. Each JSON line gives a search, its total, the response hash, p95 and maximum in milliseconds. Compare hashes across paths. Each search must return the full page in under 50 ms on the daemon and under 750 ms on Postgres in at least 19 of 20 requests. A combined p95 can hide one slow search. A refusal, a short page, a changed answer or a missed target makes the command fail. `npm run bench:search` times the engine alone and reports medians for the same list.

## What the box cannot show

- A container is not Vultr's kernel, disk, network or vCPU. Times do not carry over.
- Cloudflare, the Vultr firewall and Vultr's backups cannot be rehearsed here.
- Inside the box, `/tmp` counts against the 4 GB memory limit. Unpack under `/srv`. For bulk imports, set `TMPDIR` to a writable directory under `/srv` to keep downloads off `/tmp`.
- A change to the checkout after `up` may show in the box, but the overlay does not promise it. Build the site and the search daemon on this machine before `up`, and send later files in with `put`.
- The image sets no `LANG`. A Vultr image may differ.

## Per-client deck check limit

The pilot tunnel is planned. Neither the app nor the rehearsal box can verify it. Leave `LCB_DECK_CLIENT_SOURCE` empty in development and wherever the backend accepts direct traffic.

Before enabling the limit, verify all three conditions.

- The browser posts directly to `/api/deck` on the player site. A UI server forwarding posts would give players one address.
- Cloudflare Tunnel is the only way in. The backend listens only on loopback on a trusted host. Confirm from outside that the origin is unreachable directly.
- Cloudflare supplies exactly one visitor IP in `CF-Connecting-IP`. No Worker or rule removes or rewrites it.

Set `LCB_DECK_CLIENT_SOURCE=cloudflare-tunnel` and restart the backend. Before opening traffic, use two browsers on separate networks with different public addresses. Send distinct pasted lists to the same backend process. While two checks from one address are running or waiting for Postgres, a third should get `busy` and the other network should still get a result. Repeat with the other network running the first two checks.

Players sharing an address share the allowance. One player with several addresses can still fill all four places.

If verification fails or the route changes, clear `LCB_DECK_CLIENT_SOURCE` and restart the backend to restore the global limit alone. For `unavailable`, check the server log for the setting or header name.

## Rehearse a missed stock delivery

The [stock timers](../../deploy/check/schedule-stock.sh) start only when you ask inside the box. They serve one synthetic shop, `rehearsal-tulsa`. Alerts and recoveries stay in a local file. Before the first shop goes live, [LCB-369](https://linear.app/local-cardboard/issue/LCB-369) calls for verifying that notices reach Ronny directly and setting up escalation.

Check deliveries separately. A missed file can leave `/api/health` reporting success. Read `ok` and `searches` in the response body. Health can return HTTP 200 even when search has fallen back to Postgres or is unavailable.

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

Only the owner of the rootless box runs [recovery](../../deploy/check/recover.sh), as root inside that box. Use a trusted export you made here. Restoring a dump runs SQL as the database administrator. Checksums detect damage. They cannot authenticate a backup.

### Prepare the copy

Build the production site and release daemon before starting the box. A [bare box](#the-rehearsal-box) supplies systemd. It needs Node 24 at `/usr/local/bin/node`, the checkout dependencies, zoneinfo, PostgreSQL 18 with ICU, PostGIS and the matching client tools. Use a fresh, running cluster at `/srv/pgdata` with peer authentication on `/run/postgresql` at port 5432. Keep outside traffic and timers off. Allow space for two databases, the backup, the PostgreSQL write-ahead log and two search snapshots.

Use a local custom-format dump of a migrated, disposable fixture. It needs the offline catalog, synthetic shops and made-up stock. List `rehearsal-1` within 30 miles of Tulsa. Give it two copies of Lightning Bolt together on its cheapest stock line. Set `SEED` to the fixture path on the host. Use Bash from the checkout root with `jq` on the host. Stop on any error.

```bash
B=deploy/check/box.sh
$B put "$SEED" /srv/seed.dump
$B exec 'bash -se' <<'BOX'
useradd --create-home rehearsal
runuser -u postgres -- createuser rehearsal
runuser -u postgres -- createdb -T template0 -E UTF8 --locale=C.UTF-8 rehearsal
runuser -u postgres -- pg_restore --exit-on-error --no-owner --no-acl -d rehearsal </srv/seed.dump
rm /srv/seed.dump
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d rehearsal <<'SQL'
GRANT SELECT ON ALL TABLES IN SCHEMA public TO rehearsal;
GRANT INSERT ON shop_click, import_run TO rehearsal;
GRANT UPDATE(updated_at) ON shop TO rehearsal;
GRANT INSERT, UPDATE ON search_publication, stock_arrival TO rehearsal;
GRANT INSERT, UPDATE, DELETE ON stock_line, dropped_stock_line TO rehearsal;
ANALYZE;
SQL
BOX
```

Start the source site on loopback with Postgres alone and `LCB_DB_IDLE_CONNECTIONS=keep`. Use the [public client](../../.agents/skills/verify-localcardboard/features/card-trip.md) once the site is ready. The source can import stock. The recovered site's rights cover reads, click inserts and [publication](database.md#publish-pending-imports).

```bash
$B exec 'systemd-run --quiet --collect --unit=lcb-source --uid=rehearsal --working-directory=/checkout \
  -E NODE_ENV=production -E LCB_DB_IDLE_CONNECTIONS=keep -E DATABASE_URL="postgresql:///rehearsal?host=/run/postgresql" \
  /usr/local/bin/node node_modules/next/dist/bin/next start -p 3000 -H 127.0.0.1'
$B exec 'curl -qfs --noproxy "*" --max-time 5 --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/api/health'
```

Use this check for every visit. Require `step: "visit"` and one new click for `rehearsal-1`, page `card` and the first offer match’s printing. Save the picture, printing switch, price, offered printing, warnings, exact subtotal and 302 location. Stop at the redirect. The client visits only a site that serves the box's own build, so the check reads that build's ID from the box.

```bash
check_card_visit() {
  local before build trip printing last
  [[ $1 =~ ^(rehearsal|recover_[a-z0-9]{1,24})$ ]] || return 1
  before=$($B exec "runuser -u rehearsal -- psql -XAt -d $1 -c 'SELECT count(*) FROM shop_click'") || return 1
  build=$($B exec 'cat /checkout/.next/BUILD_ID') || return 1
  trip=$($B probe docs/api/card-trip.ts http://127.0.0.1:3000 rehearsal-1 "$build") || return 1
  printf '%s\n' "$trip"
  printing=$(jq -er 'select(.step=="visit" and .status==302) | .offer.matches[0].scryfallId' <<<"$trip") || return 1
  last=$($B exec "runuser -u rehearsal -- psql -XAt -d $1" <<'SQL'
SELECT count(*) OVER (), s.slug, c.page, c.scryfall_id
FROM shop_click c JOIN shop s ON s.id = c.shop_id
ORDER BY c.clicked_at DESC LIMIT 1;
SQL
  ) || return 1
  test "$last" = "$((before + 1))|rehearsal-1|card|$printing"
}
check_card_visit rehearsal
```

### Export and recover

In another terminal, sample disk use through the first recovered visit. Keep the highest total in bytes. Stop sampling with Ctrl+C.

```bash
while deploy/check/box.sh exec 'du -scB1 /srv/pgdata /srv/recovery 2>/dev/null | tail -1'; do sleep 1; done
```

Pick a new backup name each time. Use 1 to 24 lowercase letters or digits.

```bash
start=$(date +%s)
$B exec '/checkout/deploy/check/recover.sh export morning'
```

The archive and manifest in `/srv/recovery/backup_morning` share one database snapshot. Save the export time in UTC, checksums, counts and ordered record digests. The box owner takes control of the directory once Postgres finishes writing.

Set `STOCK` on the host to a [stock list](database.md#shops-and-stock) with a different price for the same two copies. Its modification time must be later than the last file loaded for this shop. The importer skips an older file or one with the same time, even if its contents changed.

```bash
$B put "$STOCK" /srv/later.json
$B exec 'cd /checkout && chmod 644 /srv/later.json && runuser -u rehearsal -- env \
  DATABASE_URL="postgresql:///rehearsal?host=/run/postgresql" \
  /usr/local/bin/node --import tsx src/imports/stock.ts rehearsal-1 /srv/later.json'
check_card_visit rehearsal
$B exec 'systemctl stop lcb-source'
```

Check that `offer.currentPrice` matches the new list and differs from the original visit. Stop the rehearsal if the price stayed the same. A new click alone cannot prove the import worked. Save both visits and keep imports stopped and port 3000 free.

Use a fresh target name starting with `recover_` followed by 1 to 24 lowercase letters or digits. If any command fails, stop and inspect the failed attempt.

```bash
$B exec '/checkout/deploy/check/recover.sh restore morning recover_first' &&
  check_card_visit recover_first &&
  echo "$(( $(date +%s) - start )) seconds from export through the click check"
```

Read the backup age in seconds. Later changes need separate reconciliation. Recovery checks the archive and the exact migrations before it creates the database. It compares shops, printings, stock lines, arrivals and clicks before starting search. It then builds and publishes a new snapshot in the quiet window. The site runs on loopback with fallback off. It must answer a complete health request using the verified generation.

### Check the recovered site

1. Match the original client response. Check that the source still has its later price and click. Read `/srv/recovery/recover_first/web.log` for failed requests or a lost click.
2. Restart `lcb-search-recover_first` and `lcb-site-recover_first` inside the box. Check `/api/health` for `ok: true` and `searches: "daemon"`. Repeat `check_card_visit recover_first` with the new starting count.
3. Before teardown, save the backup age, later changes, visit checks, peak disk use and elapsed time including the source change. Run `$B exec 'cat /sys/fs/cgroup/memory.{peak,swap.peak,events}'` for peak memory in bytes, swap and out-of-memory events. Memory includes file cache.

On failure, keep traffic off. Inspect the failed step and the unit logs. Stop any remaining units for that attempt. Leave its files and database alone. Retry the same good export with a fresh name such as `recover_second`. A damaged or incompatible export needs a known good backup and its matching checkout.

Use `$B down` after each rehearsal, including a failed one. This removes every copy, archive and service in the box.

For the [failure and retry tests](../../deploy/check/test-recovery.sh), prepare the same fixture in a fresh box. Leave the source site off. Run `$B exec /checkout/deploy/check/test-recovery.sh` and use the function above to run `check_card_visit recover_retry`. Save the results before removing this box too.

Ronny reviews the results before deciding whether to route traffic. The rehearsal changes no traffic and sets no production recovery target.
