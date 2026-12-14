# Search daemon and fallback

The Rust search daemon answers a player's searches and name suggestions when the app is pointed at it, and Postgres answers by default when no configured daemon can. An optional standby can answer from the same published file. Both paths should give the same cards, shops and warnings. The app checks the published generation before using the daemon. The daemon answers from a snapshot of the database, so a change to shops or stock reaches it only after a snapshot reload.

## Sub-features

- `daemon-search` answers the search command from the daemon.
- `daemon-suggest` answers the suggest command from the daemon.
- `daemon-standby` keeps a search on the verified generation when the primary stops.
- `daemon-site` answers the site's `/api/suggest` and `/api/search` from the daemon.
- `daemon-same` gives the same answer from the daemon and from Postgres.
- `daemon-fallback` answers from Postgres, with a warning, when the daemon is down.
- `daemon-fallback-off` fails with the daemon's error instead, under `LCB_SEARCH_FALLBACK=off`.
- `daemon-site-fallback` keeps the site's suggestions and searches working while the daemon is down, and warns in its log.
- `daemon-reconnect` sends the dev site's requests to the daemon again once it is back, without a restart.
- `daemon-pending` skips an unverified snapshot and returns 503 on both routes with fallback off.
- `daemon-reload` sees a listing change after a shop import and retries a failed publication on replay.

## How to get to it (user POV)

- Set `LCB_SEARCH_SOCKET` to the daemon's socket for any search, suggest or dev site process. `$V launch --daemon` and `$V run` do this for the run.
- Start or stop the daemon with `$V daemon start` and `$V daemon stop`, as a crash or a deploy would.
- Set `LCB_SEARCH_FALLBACK=off` in front of a command to refuse the fallback.
- Use `$V run` for imports so the command gets the same socket and snapshot as this run.
- The tool runs one daemon and clears `LCB_SEARCH_STANDBY_SOCKET`. For two daemons use the [standby rehearsal](../../../../docs/agents/server.md#check-the-search-standby).

## Driving it with lcb-verify

Preconditions:

- `$V launch --daemon --web` has run, and `$V doctor` exits 0 with a `search     daemon pid` line and `searching on daemon` on its `dev site` line.
- Read the dev site's port from doctor's `dev site` line and the run folder from its `run folder` line. The steps call them `<port>` and `<run folder>`.

- **Daemon answers a search.** Run `LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=bolt-daemon $V search 'name:/^Lightning Bolt$/'`. Expect exit 0, `1 card, page 1 of 1`, a Lightning Bolt line with its shops, and `search daemon: sent N replies during this command` with N of 1 or more in the evidence file.
- **Daemon answers suggestions.** Run `LCB_SEARCH_FALLBACK=off $V run suggest-daemon -- npm run -s suggest -- lightn`. Expect exit 0, `"lightn": 10 names, none confident`, and N of 1 or more on the `search daemon:` line.
- **The dev site asks the daemon.** Run `$V run endpoint-daemon -- curl -s 'http://127.0.0.1:<port>/api/suggest?q=lightn'`. Expect a body that starts `{"mode":"name","query":"lightn","names":[`, `search daemon: sent 1 replies during this command`, and no fallback warning in `web.log`.
- **The site searches on the daemon.** Run `$V run search-endpoint-daemon -- curl -s 'http://127.0.0.1:<port>/api/search?q=lightning%20bolt&place=36.154,-95.9928&miles=30'`. Expect a body that starts `{"ok":true,`, `search daemon: sent N replies during this command` with N of 1 or more, and no fallback warning in `web.log`. A site's first search normally sends two requests, the tables read and the search.
- **Daemon down, Postgres answers.** Run `$V daemon stop`. Expect `stopped the search daemon (process group <pid>)` and a line saying the run still sends searches to its socket. Run `LCB_VERIFY_LABEL=bolt-postgres $V search 'name:/^Lightning Bolt$/'`. Expect exit 0, the stderr line `can't reach the search daemon at <run folder>/search.sock (ENOENT). Trying Postgres instead (said once a minute)`, and `search daemon: not answering on <run folder>/search.sock` in the evidence file.
- **Same answer.** Compare the stdout of the two searches, from the files they printed after `kept in`. Run `$V run same-answer -- bash -c 'diff <(sed -n "/^--- stdout/,/^--- stderr/p" "$1") <(sed -n "/^--- stdout/,/^--- stderr/p" "$2")' same <bolt-daemon file> <bolt-postgres file>`. Expect exit 0 and no output.
- **Fallback refused.** With the daemon still stopped, run `LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=fallback-off $V search bolt`. Expect exit 1, no card lines, and `search: can't reach the search daemon at <run folder>/search.sock (ENOENT)`.
- **The dev site falls back.** Run `$V run endpoint-postgres -- curl -s 'http://127.0.0.1:<port>/api/suggest?q=sol%20ri'`. Expect a body with `"name":"Sol Ring"` and `search daemon: not answering` in the evidence file. Run `$V run site-warning -- grep -n 'Trying Postgres instead' <run folder>/web.log`. Expect exit 0 and at least one `can't reach the search daemon` line.
- **The site's search falls back.** Run `$V run search-endpoint-postgres -- curl -s 'http://127.0.0.1:<port>/api/search?q=lightning%20bolt&place=36.154,-95.9928&miles=30'`. Expect the same body as `search-endpoint-daemon` and `search daemon: not answering` in the evidence file. Compare the two with the **Same answer** step's `diff`.
- **Daemon back.** Run `$V daemon start`. Expect `search daemon ready on <run folder>/search.sock (snapshot generation <generation>)`. Run `$V run endpoint-daemon-again -- curl -s 'http://127.0.0.1:<port>/api/suggest?q=sol%20rin'`. Expect `search daemon: sent 1 replies during this command` and no new fallback warning in `web.log`, with no restart of the dev site.

### Check a pending publication

Use `$V web prod` for the HTTP checks. Keep the daemon running. Do only the hide step of the [shop import](../../../../docs/agents/journeys.md#publish-stock) with `SHOP=board-wipe-owasso`. Expect a published stock refresh. Run `LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=hidden $V search 'shop:board-wipe-owasso !"Lightning Bolt"'`. Expect no cards and a warning about the shop. Check the saved [price and shop links](card-trip.md#reopen-the-original-price) before relisting.

Run `$V run relist -- env LCB_SEARCH_SNAPSHOT= npm run -s import:shops -- data/shops.json`. Expect exit 1 after the database commit. Run `$V doctor` and keep the pending work in place. A healthy process can still serve an older generation.

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
REVISIONS="SELECT status, search_revision, published_at, revision, published_revision
  FROM import_run CROSS JOIN search_publication WHERE source='shops'
  ORDER BY started_at DESC, import_run.id DESC LIMIT 3"
$V sql pending "$REVISIONS"
LCB_VERIFY_LABEL=pending-pg $V search 'shop:board-wipe-owasso !"Lightning Bolt"'
LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=pending-off $V search 'shop:board-wipe-owasso !"Lightning Bolt"'
```

The save succeeded. Its revision exceeds `published_revision` and has no `published_at`. Both searches report `search publication is pending or unverified`. Expect zero daemon replies on an idle copy. Postgres shows the shop. The last command exits 1 with no cards.

```sh
$V web start prod LCB_SEARCH_FALLBACK=off
BASE=$($V doctor | awk '/^prod site / {print $3}')
$V run pending-health -- curl -qsSi "$BASE/api/health"
$V run pending-search -- curl -qsSi "$BASE/api/search?q=lightn"
$V run pending-suggest -- curl -qsSi "$BASE/api/suggest?q=lightn"
```

Expect health 200 with `ok: false`, daemon `stale` and searches `unavailable`. Both player requests must give 503, `no-store`, `"refusal":"unavailable"` and the message `The search daemon is unavailable right now. Try again later.`

```sh
$V web start prod
BASE=$($V doctor | awk '/^prod site / {print $3}')
$V run stale -- curl -qfsS "$BASE/api/health"
$V run retry -- npm run -s import:shops -- data/shops.json
LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=retried $V search 'shop:board-wipe-owasso !"Lightning Bolt"'
$V sql retried "$REVISIONS"
$V run idle -- npm run -s searchd:publish -- --out "$RUN/search.lcb-snap.bin" --socket "$RUN/search.sock"
sleep 6
$V run fresh -- curl -qfsS "$BASE/api/health"
```

Expect `stale` with searches on Postgres before retry. The unchanged file publishes the pending stock revision. The shop returns. Check that the original save now has a publication date, the retry has no new revision, and the two revision counters agree. A second publish returns `idle`. After the health cache expires, expect `ok: true` and searches on the daemon.

## Gotchas

- `LCB_SEARCH_FALLBACK=off` reaches only the command it prefixes. Use `web start` to change the setting for the site.
- The dev site warns about a fallback at most once a minute. A second fallback within the minute leaves no new line in `web.log`. Use the `search daemon:` line or `$V daemon` counts instead.
- `/api/suggest` answers with `Cache-Control: public, max-age=3600`. A browser can answer a repeated query from its cache without asking the site. Use a new query for each step that must reach the site.
- A dev site request can land in the next command's count. Read `$V daemon` before and after it and subtract 1 for the first read.
- A change under `searchd/src/` or `src/db/search/`, or to `searchd/Cargo.toml` or `searchd/Cargo.lock`, makes doctor print `STALE`. Run `$V daemon stop`, then `$V daemon start`, which rebuilds the binary and the snapshot.
