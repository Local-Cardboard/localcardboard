# Server

The planned production server is Vultr Shared CPU Cloud Compute `vc2-4c-8gb` in Dallas, with 4 vCPUs, 8 GB RAM, a 160 GB SSD and 4 TB of transfer a month. **Tune for this size.** It is not running yet and its real capacity is unmeasured.

The local box uses **4 CPUs, 8 GiB and no swap** to expose contention and test recovery at that size. It [cannot predict performance there](#what-the-box-cannot-show). Until December 22, 2026 the box had 2 CPUs and 4 GB. Label results with the box size and compare runs only at the same size.

## The rehearsal box

Use rootless Podman (`sudo agent-pkg-install podman` if missing). Run examples from the checkout root in one Bash session unless marked otherwise. For application rehearsals, install dependencies and build the production site and release daemon before `up`.

```bash
B=deploy/check/box.sh
URL=http://127.0.0.1:3000
$B help
$B up
```

Help lists commands, the box name and the host evidence folder. Each checkout path has its own box, network and numbered `up` and `reboot` reports. Expect systemd `running`. For a degraded boot or 60-second timeout, inspect `$B exec 'systemctl --failed'`.

The bare box needs Node 26 at `/usr/local/bin/node`, zoneinfo and disposable Postgres for the application. Package installs can start services. Keep real credentials and unrelated `.env` settings out of the checkout.

The official Node 26 binary needs the `libatomic1` package, which the bare box lacks. If the host runs that binary, install the package and copy Node in:

```bash
$B exec 'apt-get update && apt-get install -y libatomic1'
$B put "$(node -p process.execPath)" /usr/local/bin/node
$B exec '/usr/local/bin/node --version'
```

- Writes to the `/checkout` overlay stay out of the host checkout and disappear on reboot. Host edits may not appear. Send later files with `put`. Probes see the host checkout read-only.
- Use `/srv` for files that must survive reboot. Unpack there and set `TMPDIR` to a writable directory there for bulk imports. `/tmp` consumes the memory allowance.
- Before moving the checkout or finishing even a failed rehearsal, save probe output and use `get` for logs and captures. Run `$B down`. It removes this checkout's box, helpers and network, including all in-box data. Host evidence survives.

### The cap

Require `up` to pass both Podman and host cgroup checks. On failure, compare its report with `memory.max=8589934592`, `memory.swap.max=0` and `cpu.max=400000 100000`. Check that the user's slice has CPU and memory controllers. In-box `nproc` and `free` can show host resources. `reboot` checks boot only.

### Older boxes

`box.sh` warns about older boxes and leaves them alone. Folder names could collide across checkouts. Old reports default to `~/lcb-box/<folder>/evidence/`. Use the name from the warning and identify the mounted checkout.

```sh
OLD=lcb-box-example
podman inspect -f '{{range .Config.CreateCommand}}{{println .}}{{end}}' "$OLD" | grep :/checkout:
```

**Stop if ownership or use is uncertain.** Only for your own unused box, save needed files with `podman cp`, then remove it directly. An older `box.sh down` can delete a sibling's box.

```sh
podman ps -aq --filter "label=lcb.box=$OLD" --filter label=lcb.box.helper=yes | xargs -r podman rm -f -t 0
podman rm -f -t 10 "$OLD"
podman network rm "$OLD-net"
```

## The live services

[deploy/live](../../deploy/live/) holds the live server's systemd units and Postgres memory settings. No live server exists yet. The unit files are the list of settings each service runs with, and the [recovery](#rehearse-a-restore) rehearsal runs copies of the same files, so change a setting there and nowhere else.

| File | Job |
| --- | --- |
| `postgresql-localcardboard.conf` | [Postgres memory](#postgres-memory) drop-in for `/etc/postgresql/18/main/conf.d/` |
| `lcb-player-api.service` | The site, on loopback port 3000 |
| `lcb-searchd.service` | The search daemon |
| `lcb-photon.service` | City and ZIP [lookup](#place-lookup-data), on loopback port 2322 |
| `lcb-search-publish.timer` | [Publishes pending imports](database.md#publish-pending-imports) at 4:30 am America/Chicago, including full builds that imports held, and rebuilds a damaged snapshot |

They expect a `lcb` system account, this checkout installed and built at `/opt/localcardboard/current`, Node 26 at `/usr/local/bin/node`, zoneinfo, and a migrated database with [import and publication rights](database.md#publish-pending-imports). Put `DATABASE_URL` in `/etc/lcb/database.env`, readable only by root. Name the server, user and database in it, as in `postgresql://lcb@/localcardboard?host=/run/postgresql`. The snapshot builder [refuses an address](../../apps/api/searchd/src/db.rs) when the site or its imports could fill in a missing part differently. `/etc/lcb/moxfield.env` can hold `MOXFIELD_USER_AGENT`. The units leave out `LCB_DECK_CLIENT_SOURCE` and `LCB_SEARCH_CLIENT_SOURCE`. Each needs its own check first, for [deck checks](#per-client-deck-check-limit) and [searches](#per-visitor-search-share). [Build the place lookup data](#place-lookup-data) before enabling its service.

```bash
install -m 644 -o postgres -g postgres \
  /opt/localcardboard/current/deploy/live/postgresql-localcardboard.conf \
  /etc/postgresql/18/main/conf.d/localcardboard.conf
systemctl restart postgresql@18-main.service
install -d -m 700 -o lcb /var/lib/lcb
systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p EnvironmentFile=/etc/lcb/database.env \
  -p WorkingDirectory=/opt/localcardboard/current/apps/api \
  /usr/local/bin/node --import tsx src/tools/searchd-snapshot.ts --out /var/lib/lcb/search.lcb-snap.bin
install -m 644 /opt/localcardboard/current/deploy/live/lcb-* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now lcb-searchd.service lcb-photon.service lcb-player-api.service lcb-search-publish.timer
timeout 10 bash -c 'until test -S /run/lcb/search.sock; do sleep 0.2; done'
curl -qfsS --noproxy '*' --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:2322/status
systemctl start lcb-search-publish.service
```

Require `ok: true` and `searches: "daemon"` from `/api/health` after six seconds. To rehearse on a [box](#the-rehearsal-box), link `/opt/localcardboard/current` to `/checkout` and use the [recovery seed](#prepare-the-copy).

**Other commands.** tsx keeps compiled code in the shared `/tmp` and runs what it finds there. Run any other repository command on the server as `lcb` through `systemd-run` with `-p PrivateTmp=yes`, as above.

**Releasing an update.** Do this on every release. A release can change a land list or what an `is:` word finds without changing the data, and publishing alone then says `idle` and leaves the daemon on the old answers. After installing and building the release and migrating, run this as root.

```bash
(
  set -eu
  app=/opt/localcardboard/current/apps/api
  site=/var/lib/lcb/search.lcb-snap.bin
  next=/var/lib/lcb/next.lcb-snap.bin
  rm -f "$next" /run/lcb/next.sock
  trap 'systemctl stop lcb-searchd-next || true' EXIT
  systemd-run --collect --unit=lcb-searchd-next -p User=lcb -p UMask=0077 \
    "$app/searchd/target/release/lcb-search" serve \
    --snapshot "${START:-$site}" --socket /run/lcb/next.sock --threads 1
  timeout 10 bash -c 'until test -S /run/lcb/next.sock; do sleep 0.2; done'
  systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p UMask=0077 \
    -p EnvironmentFile=/etc/lcb/database.env -p Environment=LCB_SEARCH_SOCKET=/run/lcb/next.sock \
    -p WorkingDirectory="$app" \
    /usr/local/bin/node --import tsx src/db/publish-search.ts --out "$next" --socket /run/lcb/next.sock
  runuser -u lcb -- flock "$site.lock" mv "$next" "$site"
  systemctl stop lcb-searchd.service
  systemctl start lcb-searchd.service
  timeout 10 bash -c 'until test -S /run/lcb/search.sock; do sleep 0.2; done'
  systemctl restart lcb-player-api.service
  systemctl start lcb-search-publish.service
)
```

The publisher does a full build because `next.lcb-snap.bin` doesn't exist yet. It confirms the build on a temporary daemon from the new release, so the site's daemon keeps answering from the old file until Postgres records the new generation. Only the move and the restart come after that. The old site runs on the migrated database until then, about half a minute in a rehearsal. Expect `"refresh":"full"` from the publisher, then `ok: true` and `searches: "daemon"` from `/api/health` after six seconds.

- **The first `timeout` fails.** Read `journalctl -u lcb-searchd-next`. If it says `not an LCBNAT`, the release changed the snapshot format. If it says a section `fails its checksum`, the file is damaged. Either way, run the `systemd-run` build command above with `--out /var/lib/lcb/start.lcb-snap.bin`, then the block again in a shell with `START=/var/lib/lcb/start.lcb-snap.bin` set. Delete that file afterward.
- **It stops before the publisher prints `published`.** The site's daemon and file are unchanged, so searches stay on it, unless it or the site restarts after a release that changed the snapshot format or the daemon's message version (`MESSAGES`). Fix the cause and run the block again. If the publisher says another one is running, wait for that one first.
- **It stops later.** Searches use Postgres until the site's daemon serves the new file and, if the release changed `MESSAGES`, the site has restarted. Set `site` and `next` as above and run the remaining lines yourself, starting with the one that failed. If anything has published since, delete `$next` and skip the `mv` line. If that doesn't work, start `lcb-search-publish.service`, which does another full build.
- **An import finishes meanwhile.** Its changes wait, so searches use Postgres until the last line publishes them. Its own publication can exit 1. Changed stock then takes about a second, but changed cards, tags or market prices need another full build. Don't release while an import or a delivery is due.
- **With a [standby](#check-the-search-standby).** Keep `LCB_SEARCH_STANDBY_SOCKET` out of the block. Restart the standby once the primary's socket is back.

**Migrations can stall readers or fail against them.** `db:migrate` applies every pending migration in one transaction. A table that the first one locks stays locked until the last one commits, and Postgres reads of it wait that long or run out of time. A read that holds one table while it waits for another can end the migration with `deadlock detected`. Nothing is applied then, and it can run again. The six from December 26, 2026 took about 27 s on a development machine with 111,114 printings (LCB-519). With the API answering a few requests a second, 5 of 6 attempts deadlocked. During the one that worked, card pages and the shop list failed for 34 s while the search daemon kept answering searches and suggestions. Before a release that adds migrations, time them on a [disposable copy](../../.agents/skills/verify-localcardboard/SKILL.md#launch) of the database. If they lock a large table for more than a second, stop `lcb-player-api` while they run and start it again afterward. A database migrated before its first import has nothing to rewrite.

**On the first real release**, check what a rehearsal with one account's own systemd units, not root's, couldn't show.

- `journalctl -u lcb-searchd -u lcb-searchd-next -u lcb-player-api -o short-precise` shows roughly how long searches were off the daemon: from the stop of `lcb-searchd` to its start, or to the restart of `lcb-player-api` if the release changed `MESSAGES`. They leave it slightly before the stop, once the publisher records the new build in Postgres, which the journal doesn't show. The rehearsal took about 0.15 seconds in all at 4 CPUs, and 0.32 at worst. The site can log `Trying Postgres instead` only during that time.
- The build's length, and search times during it, on the server's shared CPUs.
- Free memory during the build, as a second daemon runs beside the usual services.
- `/var/lib/lcb` still belongs to `lcb` afterward, and `systemctl status lcb-searchd-next` finds no unit.

**Nightly imports.** No schedule exists yet. Make each one a `Type=oneshot` service with `Before=lcb-search-publish.service`, `PrivateTmp=yes` and a `TimeoutStartSec`. The publisher then waits for an import that is still running, whether it succeeds or exits 1. Finish them before 4:30 am. Daytime imports still hold a full build.

**If publishing fails**, the service tries again after five minutes, up to five tries a night. Searches stay on Postgres meanwhile. Read `journalctl -u lcb-search-publish`, fix the cause and wait for the next night. To publish sooner, in a quiet window, run `systemctl reset-failed lcb-search-publish` and start the service. Nothing alerts anyone yet.

**Check the site's connections** after changing its unit or the tunnel. The first command must list `LCB_DB_IDLE_CONNECTIONS=keep`. Thirty seconds after one search, the count must be above 0.

```bash
systemctl show lcb-player-api -p Environment
runuser -u postgres -- psql -XAt -c "SELECT count(*) FROM pg_stat_activity WHERE application_name LIKE 'localcardboard-%'"
```

Cloudflare Tunnel keeps idle connections for 90 seconds unless its `keepAliveTimeout` says otherwise. The site must keep them longer, or a deck check sent as the site closes one is lost as a 502. From the host, send deck checks on connections left idle past both limits. Every line must say `"ok":true`.

```bash
$B probe deploy/check/idle-post.mjs "$URL" 6 30 60 95
```

This proves the site keeps the connection. It doesn't exercise a real tunnel.

### Place lookup data

`lcb-photon.service` runs [Photon](../architecture.md) over data we build ourselves. The [build](../../apps/api/src/tools/places-index.ts) needs Java 21 or later at `/usr/bin/java` and `unzip`. It downloads about 170 MB of Photon, GeoNames and Census files, so [check their terms](data-sources.md#terms-re-reads) first. Then, as root:

```bash
install -d -m 700 -o lcb /var/lib/lcb /var/lib/lcb/photon
systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p UMask=0077 \
  -p WorkingDirectory=/opt/localcardboard/current/apps/api \
  /usr/local/bin/node --import tsx src/tools/places-index.ts --out /var/lib/lcb/photon
```

`/var/lib/lcb/photon/current` names a build only after ten test lookups pass on it. The running service keeps its old build until it restarts. Lookups are down for about 15 seconds while it starts.

- **Refresh.** Do this each quarter with the terms re-read, in a quiet window. Delete `/var/lib/lcb/photon/downloads`, run the build again and restart `lcb-photon.service`. The site needs no restart.
- **Go back.** In `/var/lib/lcb/photon` run `mv -T --exchange current previous`, then restart `lcb-photon.service`.
- **Free disk space.** Delete folders in `builds` that neither `current` nor `previous` names.

Require `places` to be `ok` in `/api/health`, and [look up a city and a ZIP code](../api/README.md#choose-a-search-area). If the service is down, lookups return 503 `unavailable`, health reports `places` as `failed` with `ok: false`, and card search keeps working. What players type must never leave the server, so keep Photon on loopback.

### Postgres memory

[postgresql-localcardboard.conf](../../deploy/live/postgresql-localcardboard.conf) sets Postgres's memory for the 4-CPU, 8 GiB server, installed under `/etc/postgresql/18/main/conf.d/` (which Ubuntu's stock PostgreSQL 18 cluster reads via `include_dir = 'conf.d'`). Changing `shared_buffers` requires restarting `postgresql@18-main.service`.

| Setting | Value | Stock | Reason |
| --- | --- | --- | --- |
| `shared_buffers` | `2GB` | `128MB` | `card_printing` alone is 585 MB (214 MB heap, 299 MB TOAST, 66 MB indexes) and the database is 804 MB with 16 shops and 88,914 listings. Stock 128 MB thrashes during varied deck checks; 512 MB still rereads 1.4 GB per full search build. `1GB` measured the same as `2GB` today; `2GB` (25% of 8 GiB) leaves room for catalog growth, bulk imports and a second database during restore. |
| `work_mem` | `16MB` | `4MB` | Stops disk sorts in full search snapshot builds at today's catalog size (`printingRanks` peaked at 16,379 kB, so future sets may spill again harmlessly) and cuts temp bytes by 83% across broad SQL fallback searches, reducing temp-file churn without the doubled ceiling that `32MB` would bring. |
| `maintenance_work_mem` | `128MB` | `64MB` | Allows a second parallel worker on `card_printing` and `tagging` index builds (about 0.5 s / 27% faster across three index builds), while capping three concurrent autovacuum workers (`autovacuum_max_workers = 3`) at 384 MB. `256MB` and `512MB` were no faster. |
| `jit` | `off` | `on` | Ubuntu's stock `postgresql-18` recommends `postgresql-18-jit`. Background queries (`searchd` `printings`, rulings `totals`, card-name `nameSources`, and other catalog scans) cross `jit_above_cost` (`100000`) and `jit_optimize_above_cost` (`500000`); turning JIT off server-wide avoids LLVM compile spikes on one-shot scans, backing up the session-level `SET jit = off` in imports, `db:migrate`, `lcb-search` and API reads. |

**Leave everything else at stock.** That includes `effective_cache_size` (stock `4GB`; tested from `1GB` to `6GB` with no plan changes on the 804 MB database), durability settings (`fsync`, `synchronous_commit`, `full_page_writes`, which claims rely on) and statement logging (`log_statement` and `log_min_duration_statement` must stay off so query parameters such as deck submission IDs are never written to Postgres logs).

**Memory budget (8 GiB, no swap).** The site opens at most 25 Postgres connections (`deck` 2, `search` 2, `longSearch` 2 for searches with a pattern or many terms, `suggest` 2, `cards` 4, `shops` 4, `main` 4, `health` 1, `moxfield` 1, plus `publication` 2 and `claims` 1 for single-row statements). Nightly `lcb-search-publish` uses `--jobs 1` with up to 2 parallel workers on `printingRanks`, and each shop runs its own `lcb-stock-check@<slug>` every five minutes ([spread over three minutes](#stock-alerts), ~72 MiB and 1 Postgres connection per shop for about a second; with 16 shops on the rehearsal box at most two overlapped and used up to 181 MiB with file cache, against 637 MiB when all 16 started together).

- **Expected peak:** On the rehearsal box with all four services, a varied deck rush, concurrent searches, suggestions, offers, place lookups, shop visits, a full search build and a 5,461-line stock import running together, whole-box peak memory was 2.11 GiB (with 759 MiB of `shared_buffers` populated), 0 swap and 0 out-of-memory kills. Summed sort and hash memory per query measured ~1.7 MiB per 1,000-entry deck check, ~24 MiB per broad SQL search, ~0.5 MiB per SQL suggestion and ~39 MiB for `printingRanks` (~90 MiB combined across active pools). Combining a full 2,048 MiB `shared_buffers`, the highest peak seen per service across runs (API 641, Photon 620, publish 461, stock import 140 MiB), 520 MiB for the search daemon, ~90 MiB active `work_mem`, and allowances for Postgres backends (~300 MiB, plus ~125 MiB for the 2 pattern search connections), autovacuum (384 MiB) and the OS (~200 MiB) gives ~5.4 GiB, or ~5.6 GiB with two stock checks that happen to overlap (excluding catalog imports). A release also runs a temporary daemon that answers no searches. It peaked at 174 MiB on a development machine, for ~5.7 GiB in all. The 2.11 GiB peak, the service peaks and the ~90 MiB were measured before pattern searches had 2 connections of their own. The ~125 MiB is how much those raised median Postgres backend memory (244 to 370 MiB, 6 runs each) with every pool busy, on 4 CPUs and 8 GiB with the live Postgres settings. The API's figure comes from 20 s rushes of 40 to 80 deck checks a second: 641 MiB before the deck waiting line and 623 MiB with it. The search daemon's 520 MiB is an allowance for two large searches at once, not a measurement: with `--threads 2` it runs two workers for ordinary searches, two for searches with a pattern and two for others with many terms. Only a pattern makes a search large.
- **Theoretical ceiling:** Multiplying every `Sort`, `Hash`, `Memoize` and hashed `Aggregate` node in each API pool's heaviest query plus `printingRanks` by `work_mem` (`hash_mem_multiplier = 2.0`, including parallel workers) gives ~5.1 GiB for `work_mem` alone (816 MiB/deck × 2, 592 MiB/search × 2, 592 MiB/long search × 2, 448 MiB/suggest × 2, 176 MiB/cards, 32 MiB/shops, 80 MiB/`printingRanks`), putting a literal node-by-node ceiling around 10.1 GiB+ including one stock import, before other importers and per-shop stock checks. Most of those nodes run over small bounded inputs (16 shops, 1,008 sets or one card per `LATERAL` row) and cannot approach `16MB`, which is why `16MB` fits while `32MB` would double the ceiling unnecessarily.

**Check that the settings are applied** after installing or rebooting. Require every row to show `configuration file`, the drop-in path and `pending_restart = f`.

```bash
runuser -u postgres -- psql -X -c "
  SELECT name, setting, unit, source, sourcefile, pending_restart
  FROM pg_settings
  WHERE name IN ('jit', 'maintenance_work_mem', 'shared_buffers', 'work_mem')
  ORDER BY name;
"
```

**Revisit these values when:**

- The database grows past ~1.5 GB (more Magic sets, many more shops and listings, or heavier bulk-import bloat), or `pg_stat_database.blks_read` rises steadily during normal varied deck checks.
- Enough shops enable `lcb-stock-check@<slug>.timer` that their [spread checks](#stock-alerts) often overlap (~72 MiB and 1 Postgres connection each).
- The server moves off 8 GiB RAM (re-budget `shared_buffers` around 25% of RAM after accounting for the API, search daemon, Photon, nightly publish and stock checks) or the database grows toward `effective_cache_size` (`4GB`).
- Connection pool sizes or concurrent writers increase (recheck both expected and theoretical `work_mem` sums before raising `work_mem` or pool limits).

## Load probes

Use the [box setup](#the-rehearsal-box) above. Run the production site on box loopback with a migrated disposable database and synthetic stock. `probe` shares loopback but runs outside the cap. Keep the data fixed. Save original settings and restore them after each rehearsal, even on failure.

For `/api/suggest`, read the JSON even on success. With eight players typing, require zero `non200` and `late`. Compare `foundAt6to8Letters` before and during fallback. Under flood, inspect those failure counts and `errors`.

```bash
$B probe deploy/check/suggest-load.mjs "$URL" apps/api/src/tools/bench/card-names.txt 8 suggest-8
$B probe deploy/check/flood.mjs "$URL" 64 20 flood-64
```

## Check the search standby

After reader, publication or admission changes, run both rush tests. Use the [load setup](#load-probes) with Lightning Bolt in stock. Give the site user a writable `/run/lcb`. Run these commands as that user in separate box services, `lcb-searchd` and `lcb-standby`. Both need the same binary and absolute path to the permanent [published snapshot](database.md#publish-pending-imports). Never copy it for the standby.

```bash
/checkout/apps/api/searchd/target/release/lcb-search serve --snapshot "$LCB_SEARCH_SNAPSHOT" --socket /run/lcb/search.sock --threads 2
/checkout/apps/api/searchd/target/release/lcb-search serve --snapshot "$LCB_SEARCH_SNAPSHOT" --socket /run/lcb/standby.sock --threads 2
```

Give the site, importers and publisher `LCB_SEARCH_SOCKET=/run/lcb/search.sock` and `LCB_SEARCH_STANDBY_SOCKET=/run/lcb/standby.sock`. Start the site with `LCB_SEARCH_FALLBACK=off` so Postgres cannot mask a failure.

Freeze the primary with `STOP`. Stopping a service closes connections and misses the wait on a silent reader. Allow six seconds for cached health to expire.

```bash
(
  set -eu
  mode=standby
  units=lcb-searchd
  probe=deploy/check/search-rush.mjs
  reference=$($B probe "$probe" "$URL" both)
  trap '$B exec "systemctl kill -s CONT $units"' EXIT
  $B exec "systemctl kill -s STOP $units"
  sleep 6
  printf '%s\n' "$reference" | $B probe "$probe" "$URL" "$mode"
)
```

Require a successful exit and `"matched":2400`. At 120 searches per second for 20 seconds, every first page must match its healthy answer, including prices and order. The probe checks health before and after. Expect `ok: false`, primary `failed`, standby `ok` and `searches: "daemon"`.

**After either rush**, even on failure, ensure the trap resumed the frozen units. If interrupted, send `CONT` to those units manually. After six seconds run `$B probe deploy/check/search-rush.mjs "$URL" both` on the same site. Require healthy readers, daemon search and fresh answer hashes. If a reader is stale, [check publication](database.md#publish-pending-imports). Restore original settings and restart the site. Remove the standby setting from all three callers before retiring a temporary standby.

## Check the rush with both readers frozen

Use the [same setup and rush block](#check-the-search-standby). Start the site with both readers and `LCB_SEARCH_FALLBACK=postgres`. In the block set `mode=postgres` and `units="lcb-searchd lcb-standby"`. Expect both readers `failed`, `ok: false` and `searches: "postgres"` before and after the rush. Require all 2,400 matches, then verify recovery and restore settings as above.

## Time broad searches

Use a quiet [box site](#load-probes) with the full catalog and enough offers within 30 miles of the benchmark point (36.154, -95.9928) to fill page one (175 cards) for every [query](../../apps/api/src/tools/bench/broad-searches.txt).

1. Use one published daemon with `LCB_SEARCH_FALLBACK=off`. Run `$B probe deploy/check/broad-search.mjs "$URL" daemon`.
2. Restart the same site with both socket settings empty. Run `$B probe deploy/check/broad-search.mjs "$URL" postgres`. Restore the original settings and restart.

Compare totals and hashes **by query across runs**. The probe checks health and rejects refusals, short pages and changes from each warmup within a run. Each query must finish in **under 50 ms on the daemon and under 750 ms on Postgres** in at least 19 of 20 timed requests. These limits were set on the older 2-CPU, 4 GB box. A pooled p95 can hide a slow query.

## What the box cannot show

The box caps this machine's CPU time and memory. It cannot copy the planned server's shared CPU scheduling, where other customers can slow it down, or its CPU model, disk or network. Verify capacity and timing on the real server. Check the provider firewall, backups and Cloudflare Tunnel separately.

## Per-client deck check limit

Leave `LCB_DECK_CLIENT_SOURCE` empty in development and anywhere the backend accepts direct traffic. Before trusting visitor addresses, verify the real route.

- Browsers post directly to `/api/deck` on the player site. A UI proxy could give everyone one address.
- Cloudflare Tunnel is the only way in. The backend listens only on loopback on a trusted host. Confirm from outside that the origin is unreachable directly.
- Cloudflare supplies one visitor IP in `CF-Connecting-IP`. No Worker or rule removes or rewrites it.

Set `LCB_DECK_CLIENT_SOURCE=cloudflare-tunnel` and restart the backend. Before opening traffic, use two browsers on separate networks with different public addresses. Send distinct pasted lists to the same process. While two checks from one address run or wait in line, expect `503 busy` for a third and a result for the other network. Swap roles and repeat. Players behind one IPv4 address, or one IPv6 /64, share two places, including places in the waiting line. One player with enough addresses can still fill the line.

This setting covers deck checks only. Searches have [a setting of their own](#per-visitor-search-share), because the website's own server sends them.

For `unavailable`, check the server log for the setting or header name. **If verification fails or routing changes**, clear `LCB_DECK_CLIENT_SOURCE` and restart to restore the global limit alone.

## Per-visitor search share

`LCB_SEARCH_CLIENT_SOURCE` stops one visitor from taking every search place. It is off while empty. The website's own server sends players' searches, so it must pass each visitor's address to the API. [Privacy](../architecture.md#6-privacy-and-shop-clicks) limits what may happen to that address.

Before turning it on, check the same route rules as for [deck checks](#per-client-deck-check-limit) for both the website and the API. Also confirm these two.

- `API_BASE_URL` on the website is a loopback address such as `http://127.0.0.1:3000`. The website passes no address anywhere else. Through the tunnel, the API would count every player as the website's own server.
- No proxy, error reporter or debug log on the machine records request headers.

Set `LCB_SEARCH_CLIENT_SOURCE=cloudflare-tunnel` on the website and the API, then restart both. One visitor then runs up to six ordinary searches at once, and one long search. While Postgres answers any ordinary search, each visitor runs one of those at a time. Up to 20 more of each kind wait their turn for up to four seconds, then get `503 busy`. Players behind one IPv4 address, or one IPv6 /64, count as one visitor. Someone with many addresses can still fill the places.

To verify, use two networks with different public addresses. From one, send 30 different pattern searches at once. While they run, a pattern search from the other must still get an answer. Swap roles and repeat. Then search the site's logs and the database for both addresses and expect none.

If the API logs `Some searches came without one valid CF-Connecting-IP`, those searches are answered without a share. Check the setting and `API_BASE_URL` on the website. **If verification fails or routing changes**, clear the setting on both and restart.

## Rehearse a missed stock delivery

Check stock separately. `/api/health` can stay green through a missed delivery. [Another monitor](#watch-the-health-reply) reads the health reply.

Use a migrated [box database](#the-rehearsal-box) with `rehearsal-shop` listed. The `rehearsal` account needs import and [publication rights](database.md#publish-pending-imports), a verified daemon and snapshot it owns, and read access to the stock file.

Create `/srv/stock/target` inside the box as a root-only systemd environment file with this copy's `DATABASE_URL`, `LCB_SEARCH_SOCKET` and absolute `LCB_SEARCH_SNAPSHOT`. The [import timer](../../deploy/check/schedule-stock.sh) discards `LCB_SEARCH_FULL_BUILD`. The check and the sender are copies of the [live units](#stock-alerts).

Start with no file or import history for this synthetic shop. Set `FIRST` to the first due date in the shop’s time zone (America/Chicago). Yesterday gives an immediate missed deadline. Save the date for reboots.

```bash
FIRST=$(TZ=America/Chicago date -d yesterday +%F)
$B exec "/checkout/deploy/check/schedule-stock.sh $FIRST"
$B exec "systemctl list-timers 'lcb-*'"
```

The check and the sender run once now, then all three timers start. The import runs daily at 6 am America/Chicago. The [check](../../apps/api/src/tools/check-stock.ts) runs every five minutes, each shop at its own [fixed point](#stock-alerts). Its first run after 6 am starts between 6:01 and 6:04. By 6 am each day from `FIRST`, require an accepted file dated since local midnight. A late file counts for its own day. An empty list counts. Rejection or unconfirmed publication can alert before the first deadline.

Run this check now and after every retry. Initially expect `missed` and one local alert. Read the latest journal entry for the current cause. The capture starts at the first alert and records one alert and one recovery per incident, even across restarts.

```bash
$B exec 'systemctl start lcb-stock-check@rehearsal-shop.service'
$B exec 'journalctl -q -u lcb-stock-check@rehearsal-shop.service -o cat -n 5'
$B exec 'capture=/var/lib/lcb-stock/rehearsal-shop.jsonl
if test -f "$capture"; then tail -2 "$capture"; fi'
```

Read the source and UTC times together.

| Field | Meaning |
| --- | --- |
| `attemptedAt` | When the latest recorded attempt took the source lock, or its start time if it never did |
| `receivedAt` | Modified time of the latest accepted file |
| `savedAt` | When the importer saved that delivery |
| `publishedAt` | Latest publication confirmation, possibly for an older save |

A rejected file takes precedence over a missed delivery. A failed run of a file no newer than the last accepted one rejects nothing. Only a current delivery without a later rejection can get time to publish. For pending publication inspect `$B exec 'systemctl show lcb-import-rehearsal-shop.service -p ActiveState -p Result'`.

| Issue | Action |
| --- | --- |
| `failed-save` | Check the rejected file and its date. Supply a valid delivery newer than the last accepted one. |
| `missed` | Check the timer and file date. Supply the missing delivery. |
| `publishing` | The unit is `activating` and the save is under five minutes old. The capture stays unchanged. Recheck after completion. |
| `failed-refresh` | The unit failed with a save still pending. Check daemon, paths and grants. Repair and retry the same file. [Publish held full builds in a quiet window](database.md#publish-pending-imports). |
| `unconfirmed` | If still running five minutes after `savedAt`, check for a blocking publisher. Retry an inactive unit or fix systemd access if unreadable. |

Unit state alone cannot identify the revision. For a stopped or failed unit the check rereads the save and retries once if it changed. If it changes again and the check fails, history stays intact. Recheck after import.

For a legacy save without a revision, overlapping attempts leave publication unconfirmed. Only a rejection of a newer file, logged after the save, takes precedence. An unchanged retry cannot date the old publication. Supply the next genuine delivery.

Inside the box, copy a current fixture to `/srv/stock/rehearsal-shop.json` with `cp -p` to preserve arrival time. Retry **through the service**. A direct run can leave a stale `failed` state and a false `failed-refresh`. Starting an active unit won't launch another import. An unchanged file preserves `receivedAt` and `savedAt` but can finish pending publication.

```bash
$B exec 'systemctl start lcb-import-rehearsal-shop.service'
```

Repeat the check above. Require `issue: null` and a recovery after the alert. [Find a delivered card](journeys.md#find-a-card), confirm its price and [verify one click](journeys.md#follow-a-shop-link). Stop at the redirect. After an empty list verify withdrawal of this source's copies.

Stop the timers with `$B exec 'systemctl stop lcb-import-rehearsal-shop.timer lcb-stock-check@rehearsal-shop.timer lcb-stock-alerts.timer'`. Reboot drops the timers. Reschedule with the same date. Save the capture before teardown.

Without a receiver address, alerts stay in the box. To send them to a stand-in, [rehearse the push](#rehearse-the-push).

## Stock alerts

A missed or failed stock delivery reaches the maintainer in two steps, so a bad receiver can't lose an alert or hold up a check.

1. `lcb-stock-check@<slug>` checks one shop every five minutes. It records each alert and recovery in `/var/lib/lcb-stock/<slug>.jsonl`.
2. `lcb-stock-alerts` [sends](../../apps/api/src/tools/send-stock-alerts.ts) what the receiver hasn't accepted yet, once a minute. `<slug>.sent.json` holds its progress.

| Setting | File on the server, readable only by root |
| --- | --- |
| `LCB_ALERT_URL`, the receiver's `https` address, without a username or password | `/etc/lcb/alerts.env` |
| `FIRST_DAY`, the first day a delivery is due, as `YYYY-MM-DD` | `/etc/lcb/stock/<slug>.env` |
| `DATABASE_URL` | `/etc/lcb/database.env` |

**The address is a secret.** Anyone who has it can send alerts. Never put it in the repository, a unit file, a command line, a log, an issue or a chat. The sender logs a status or an error code, never the address.

**What leaves the server** is the shop's slug, the day the delivery was due, the kind of problem, when the check opened and cleared it and the alert's random ID. Send no more than that.

After the [live services](#the-live-services) are installed, start one check per shop and one sender. Name each shop's import `lcb-import-<slug>.service`, because the check reads its state.

```bash
systemctl enable --now lcb-stock-check@<slug>.timer lcb-stock-alerts.timer
journalctl -u lcb-stock-alerts
```

- **Timing.** Each shop is checked every five minutes at its own fixed point, spread over three minutes so the checks don't all start together. Two shops can still share a second by chance. The first check after the 6 am deadline starts between 6:01 and 6:04, and none starts in the minute before it. If the receiver is up, a missed delivery reaches it by about 6:05, and a recovery within about six minutes of the delivery being published. A shop keeps its point through restarts and reboots. `systemctl list-timers 'lcb-stock-check@*'` shows each one.
- **Not configured.** The sender says once that alerts are staying on the server. Once an address is set, it sends everything recorded so far, oldest first.
- **Receiver down, slow or refusing.** Each request ends after 10 seconds. The sender tries again after 1, 2 and 4 minutes, then every 5 until the receiver accepts. It never gives up or skips a notice. Only a 2xx reply counts as accepted.
- **Order.** One run sends at most one notice per shop, so a recovery follows its alert by about a minute. Notices follow the file's order, not their times. Each incident keeps one `alert_uid`, so a repeated notice updates the same alert.
- **Deleted records.** You can delete a shop's file or any of its records. The sender goes by each record's ID, so it neither skips nor repeats one that is left. It leaves out a recovery with no alert above it. If you delete one record of an incident, resolve its alert at the receiver. If you delete `<slug>.sent.json`, every record is sent again.
- **A clock set back.** A check on a clock that is less than five minutes behind the last record changes nothing, and a later check records the change. On a clock further behind, as when a wrong clock is put right, checks record as usual, so a record can be dated before the one above it. If a stock file was loaded with a date that is now ahead, real deliveries can't replace it until that date. Until then the check reports `missed`.
- **Going back to a release whose records have no `id`.** Its sender goes on after the last record accepted. If an alert is open then, resolve it at the receiver, because its recovery comes with another `alert_uid`.
- **A failed `lcb-stock-alerts` unit** means someone must fix the address or a file. An unreachable receiver doesn't fail it, so read the journal.

Nothing reports a check or sender that stops running. Check both timers after any server change.

### Connect Grafana

The receiver is planned as a **Formatted Webhook** in Grafana Cloud's IRM. The fields come from [its guide](https://grafana.com/docs/grafana-cloud/observe-and-act/respond-to-incidents/integrations/custom-integrations/incoming-webhooks/oncall-webhooks/), read December 23, 2026. **No stack exists yet, so nothing here has been tried against Grafana.** The maintainer does these steps.

1. In Grafana IRM add a **Formatted Webhook** integration. In its template settings keep the default grouping by `alert_uid` and turn on [automatic resolution](https://grafana.com/docs/grafana-cloud/observe-and-act/respond-to-incidents/escalation-and-routing/customize-alert-templates/alert-template-reference/) for `state` equal to `ok`.
2. Set the escalation for a missed delivery. Push at once, then SMS after 15 minutes if nobody has acknowledged it.
3. Run `install -m 600 /dev/null /etc/lcb/alerts.env`. Open that file in an editor, so the address stays out of the shell history, and add `LCB_ALERT_URL=<address>`.
4. Run the [missed delivery rehearsal](#rehearse-a-missed-stock-delivery) with that line in the box's `/srv/stock/alerts` and no stand-in receiver. Require one alert group in Grafana that opens, then resolves by itself.

**Before the first pilot shop goes live**, all of these are still open in [LCB-369](https://linear.app/local-cardboard/issue/LCB-369).

- Rehearse both escalation paths on the maintainer's phone. The other one, for search unavailable or the server down, is push and SMS at once, then a call after 15 minutes.
- Verify that acknowledging an alert stops its escalation.
- Confirm that an email arrives when the problem clears, including after an acknowledgment.

### Watch the health reply

This monitor lives in Grafana and doesn't exist yet. It must read the body of `/api/health`, even on HTTP 200.

| Reply | Meaning |
| --- | --- |
| `ok: true` and `searches: "daemon"` | Healthy |
| `ok: false`, or `searches: "postgres"` | Degraded. A failed nightly search publish shows up here as `searches: "postgres"`. |
| `searches: "unavailable"`, an error status or no reply | Search is unavailable or the server is down |

### Rehearse the push

The [stand-in receiver](../../deploy/check/alert-receiver.mjs) listens on the box's loopback at a random secret path and records every notice. Never point a rehearsal with a stand-in at a real address. Make the address once, before `schedule-stock.sh`.

```bash
$B exec 'bash -se' <<'BOX'
install -d -o rehearsal -m 700 /srv/alerts
umask 077
echo "LCB_ALERT_URL=http://127.0.0.1:8099/$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')/" >/srv/stock/alerts
BOX
```

Start the receiver. Run this again after you stop it or reboot.

```bash
$B exec 'systemd-run --unit=lcb-alert-receiver --uid=rehearsal -p EnvironmentFile=/srv/stock/alerts \
  /usr/local/bin/node /checkout/deploy/check/alert-receiver.mjs /srv/alerts'
```

After `schedule-stock.sh` has run, read what arrived and what the sender says.

```bash
$B exec 'cat /srv/alerts/received.jsonl'
$B exec 'journalctl -q -u lcb-stock-alerts -o cat | grep "^Stock"'
```

Choose its answer with `$B exec 'echo 500 >/srv/alerts/mode'`. Use `ok`, a status, or `slow` to never answer. Stop `lcb-alert-receiver` to refuse connections. For each failure, require the check to finish on time and the capture to keep the record. Once the receiver answers `ok`, require every notice in order, each accepted once.

- **Two shops.** Give a second shop its own check. Require two different `alert_uid` values.
- **Reboot.** Copies made by `live-unit.sh` go at a reboot. Install the real units and their settings as on the [live server](#stock-alerts), copy `/srv/stock/alerts` to `/etc/lcb/alerts.env` and enable the timers, with the receiver answering 500. Reboot, start the receiver again, set `ok` and require each notice once.
- **The secret.** Before any reboot, which empties the box's journal, search the journal, `/var/lib/lcb-stock`, `/srv/alerts` and saved evidence for the path in `/srv/stock/alerts`. Require no match.

## Rehearse a restore

Only the rootless box owner runs [recovery](../../deploy/check/recover.sh), as root inside the box. **Use only trusted local dumps you made.** They execute SQL as the database administrator. Checksums detect damage but cannot authenticate a backup. Keep traffic and timers off. Stop on any error.

### Prepare the copy

Start a fresh [box](#the-rehearsal-box) with PostgreSQL 18, ICU, PostGIS and matching client tools. Run a fresh cluster at `/srv/pgdata` with peer authentication on `/run/postgresql`, port 5432. Allow space for two databases, the backup, write-ahead log and two snapshots.

On the host, have `jq` and set `SEED` to a custom-format dump of a migrated offline catalog with synthetic shops and stock. List `rehearsal-1` within 30 miles of the benchmark point (36.154, -95.9928). Put two copies of Lightning Bolt on its single cheapest line.

```bash
$B put "$SEED" /srv/seed.dump
$B exec 'bash -se' <<'BOX'
useradd --create-home rehearsal
runuser -u postgres -- createuser rehearsal
# The live services connect as lcb.
runuser -u postgres -- createuser --member-of=rehearsal lcb
runuser -u postgres -- createdb -T template0 -E UTF8 --locale=C.UTF-8 rehearsal
runuser -u postgres -- pg_restore --exit-on-error --no-owner --no-acl -d rehearsal </srv/seed.dump
rm /srv/seed.dump
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d rehearsal <<'SQL'
GRANT SELECT ON ALL TABLES IN SCHEMA public TO rehearsal;
GRANT INSERT ON shop_click, import_run TO rehearsal;
GRANT UPDATE(published_at) ON import_run TO rehearsal;
GRANT INSERT, UPDATE, DELETE ON deck_submission TO rehearsal;
GRANT UPDATE(updated_at) ON shop TO rehearsal;
GRANT INSERT, UPDATE ON search_publication, stock_arrival TO rehearsal;
GRANT INSERT, UPDATE, DELETE ON stock_line, dropped_stock_line TO rehearsal;
ANALYZE;
SQL
BOX
```

Start the source site from the [live unit](#the-live-services). Require `ok: true` and `searches: "postgres"` before the first visit.

```bash
$B exec '/checkout/deploy/check/live-unit.sh lcb-player-api lcb-source' <<'UNIT'
Environment="DATABASE_URL=postgresql:///rehearsal?host=/run/postgresql" LCB_SEARCH_SOCKET= LCB_PHOTON_URL=
UNIT
$B exec 'curl -qfs --noproxy "*" --max-time 5 --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/api/health'
```

Define this function on the host. It saves a new random marker as the shop's phone in the named database. The [client](../api/card-trip.ts) stops unless the site shows that marker, and never follows the 302. Each call can count a visit. Run each planned check once. Never replay a visit, even after a lost reply.

Require `step: "visit"` and one new `rehearsal-1` card click for the first offered printing. Save each reply to compare picture, printing switch, offer, price, warnings, exact two-copy subtotal and redirect location.

```bash
check_card_visit() {
  local before marker trip printing last
  [[ $1 =~ ^(rehearsal|recover_[a-z0-9]{1,24})$ ]] || return 1
  before=$($B exec "runuser -u rehearsal -- psql -XAt -d $1 -c 'SELECT count(*) FROM shop_click'") || return 1
  marker=$(</proc/sys/kernel/random/uuid)
  $B exec "runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d $1" \
    <<<"UPDATE shop SET phone='$marker' WHERE slug='rehearsal-1'" || return 1
  trip=$($B probe docs/api/card-trip.ts http://127.0.0.1:3000 rehearsal-1 "$marker") || return 1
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
$B exec 'journalctl -q -u lcb-source -o cat' | grep -F '"route":"/api/deck"'
```

### Export and recover

In a second terminal, sample disk use through the first recovered visit. Save the highest observed total in bytes and stop with Ctrl+C.

```bash
while deploy/check/box.sh exec 'du -scB1 /srv/pgdata /srv/recovery 2>/dev/null | tail -1'; do sleep 1; done
```

Use fresh names for both backup and target. Each takes 1 to 24 lowercase letters or digits, with an additional `recover_` prefix for the target.

```bash
start=$(date +%s)
$B exec '/checkout/deploy/check/recover.sh export morning'
```

Save the export output with UTC time, checksums, counts and ordered digests. The archive and manifest in `/srv/recovery/backup_morning` share one database snapshot.

Now change the source. Set `STOCK` to a complete [stock file](database.md#shops-and-stock) with a different lowest price for those same two copies. Use a later modification time than the previous delivery. The importer skips equal or older dates and rejects future ones.

Changing only the price leaves the client's `POST /api/deck` body unchanged. The same process can [reuse the reply](../api/README.md#wait-and-resend) for two seconds after completion. For a [fresh check](journeys.md#publish-stock), wait at least three seconds after the previous deck reply before running `check_card_visit rehearsal` below.

```bash
$B put "$STOCK" /srv/later.json
$B exec 'cd /checkout/apps/api && chmod 644 /srv/later.json && runuser -u rehearsal -- env \
  DATABASE_URL="postgresql:///rehearsal?host=/run/postgresql" \
  /usr/local/bin/node --import tsx src/imports/stock.ts rehearsal-1 /srv/later.json'
sleep 3
check_card_visit rehearsal
$B exec 'journalctl -q -u lcb-source -o cat' | grep -F '"route":"/api/deck"'
$B exec 'systemctl stop lcb-source'
```

**Stop unless both checks pass.** A new click alone proves nothing about the import.

- Compare the source journal with the first visit. Require a new `/api/deck` line with status 200 and no `"repeat":true`.
- Require `offer.currentPrice` to have changed to the new price and `pricedSubtotal` to equal twice that price.

Keep imports stopped and port 3000 free. Restore to a new directory and database, never over the source.

```bash
$B exec '/checkout/deploy/check/recover.sh restore morning recover_first' &&
  check_card_visit recover_first &&
  echo "$(( $(date +%s) - start )) seconds from export through the click check"
```

Expect a backup age in seconds. Recovery verifies checksums and migration hashes before creating the database. It then compares restored migrations, counts and [record digests](../../deploy/check/recovery.sql) for shops, printings, listings, arrivals and clicks. Require a rebuilt, published snapshot with a verified generation and a complete health reply from the recovered loopback site with fallback off.

### Check the recovered site

Match the **pre-export** visit. Verify the later price and click remain in the source's `stock_line` and `shop_click`. Reconcile changes since export separately. Check `/srv/recovery/recover_first/web.log` for errors and lost clicks.

Restart both units. Once ready, require `ok: true` and `searches: "daemon"` again before repeating `check_card_visit recover_first` for one more matching click.

```bash
$B exec 'systemctl restart lcb-search-recover_first lcb-site-recover_first'
$B exec 'curl -qfs --noproxy "*" --max-time 5 --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/api/health'
```

Save the backup age, later changes, visits, sampled disk peak and elapsed time including the source change. Save `$B exec 'cat /sys/fs/cgroup/memory.{peak,swap.peak,events}'` for peak bytes including file cache, swap and out-of-memory events.

**On failure**, keep traffic off. Inspect the failed step and unit journals. Stop surviving units for that attempt. Preserve its directory and database. Retry a good export under a fresh name such as `recover_second`. For damage or incompatibility use a known good backup with its matching checkout.

For [failure and retry tests](../../deploy/check/test-recovery.sh), load the same seed in a fresh box. Leave the source site off. Define only the function above. Skip the source visit and journal check. Run `$B exec /checkout/deploy/check/test-recovery.sh`. After success, run `check_card_visit recover_retry`.

[Save evidence and tear down](#the-rehearsal-box) each box, including failed runs. This sets no production recovery target. **The maintainer must review the results and approve any traffic switch.**
