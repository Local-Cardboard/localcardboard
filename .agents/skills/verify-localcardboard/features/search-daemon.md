# Search daemon and fallback

The Rust search daemon answers a player's searches and name suggestions when the app is pointed at it, and Postgres answers them when the daemon is down. The player sees the same cards, shops and warnings either way. The daemon answers from a snapshot of the database, so a change to shops or stock reaches it only after a snapshot reload.

## Sub-features

- `daemon-search` answers the search command from the daemon.
- `daemon-suggest` answers the suggest command from the daemon.
- `daemon-site` answers the site's `/api/suggest` and `/api/search` from the daemon.
- `daemon-same` gives the same answer from the daemon and from Postgres.
- `daemon-fallback` answers from Postgres, with a warning, when the daemon is down.
- `daemon-fallback-off` fails with the daemon's error instead, under `LCB_SEARCH_FALLBACK=off`.
- `daemon-site-fallback` keeps the site's suggestions and searches working while the daemon is down, and warns in its log.
- `daemon-reconnect` sends the dev site's requests to the daemon again once it is back, without a restart.
- `daemon-reload` keeps answering from the old snapshot after a write, and from the new one after `daemon snapshot`.

## How to get to it (user POV)

- Set `LCB_SEARCH_SOCKET` to the daemon's socket for any search, suggest or dev site process. `$V launch --daemon` and `$V run` do this for the run.
- Start or stop the daemon with `$V daemon start` and `$V daemon stop`, as a crash or a deploy would.
- Set `LCB_SEARCH_FALLBACK=off` in front of a command to refuse the fallback.
- Reload the snapshot with `npm run searchd:snapshot -- --socket <socket>`, which `$V daemon snapshot` runs on the run's database.

## Driving it with lcb-verify

Preconditions:

- `$V launch --daemon --web` has run, and `$V doctor` exits 0 with a `search     daemon pid` line and `searching on daemon` on its `dev site` line.
- Read the dev site's port from doctor's `dev site` line and the run folder from its `run folder` line. The steps call them `<port>` and `<run folder>`.

- **Daemon answers a search.** Run `LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=bolt-daemon $V search 'name:/^Lightning Bolt$/'`. Expect exit 0, `1 card, page 1 of 1`, a Lightning Bolt line with its shops, and `search daemon: sent N replies during this command` with N of 1 or more in the evidence file.
- **Daemon answers suggestions.** Run `LCB_SEARCH_FALLBACK=off $V run suggest-daemon -- npm run -s suggest -- lightn`. Expect exit 0, `"lightn": 10 names, none confident`, and N of 1 or more on the `search daemon:` line.
- **The dev site asks the daemon.** Run `$V run endpoint-daemon -- curl -s 'http://127.0.0.1:<port>/api/suggest?q=lightn'`. Expect a body that starts `{"mode":"name","query":"lightn","names":[`, `search daemon: sent 1 replies during this command`, and no fallback warning in `web.log`.
- **The site searches on the daemon.** Run `$V run search-endpoint-daemon -- curl -s 'http://127.0.0.1:<port>/api/search?q=lightning%20bolt&place=36.154,-95.9928&miles=30'`. Expect a body that starts `{"ok":true,`, `search daemon: sent N replies during this command` with N of 1 or more, and no fallback warning in `web.log`. A site's first search sends two requests, the tables read and the search.
- **Daemon down, Postgres answers.** Run `$V daemon stop`. Expect `stopped the search daemon (process group <pid>)` and a line saying the run still sends searches to its socket. Run `LCB_VERIFY_LABEL=bolt-postgres $V search 'name:/^Lightning Bolt$/'`. Expect exit 0, the stderr line `can't reach the search daemon at <run folder>/search.sock (ENOENT); Postgres answers instead (said once a minute)`, and `search daemon: not answering on <run folder>/search.sock` in the evidence file.
- **Same answer.** Compare the stdout of the two searches, from the files they printed after `kept in`. Run `$V run same-answer -- bash -c 'diff <(sed -n "/^--- stdout/,/^--- stderr/p" "$1") <(sed -n "/^--- stdout/,/^--- stderr/p" "$2")' same <bolt-daemon file> <bolt-postgres file>`. Expect exit 0 and no output.
- **Fallback refused.** With the daemon still stopped, run `LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=fallback-off $V search bolt`. Expect exit 1, no card lines, and `search: can't reach the search daemon at <run folder>/search.sock (ENOENT)`.
- **The dev site falls back.** Run `$V run endpoint-postgres -- curl -s 'http://127.0.0.1:<port>/api/suggest?q=sol%20ri'`. Expect a body with `"name":"Sol Ring"` and `search daemon: not answering` in the evidence file. Run `$V run site-warning -- grep -n 'Postgres answers instead' <run folder>/web.log`. Expect exit 0 and at least one `can't reach the search daemon` line.
- **The site's search falls back.** Run `$V run search-endpoint-postgres -- curl -s 'http://127.0.0.1:<port>/api/search?q=lightning%20bolt&place=36.154,-95.9928&miles=30'`. Expect the same body as `search-endpoint-daemon` and `search daemon: not answering` in the evidence file. Compare the two with the **Same answer** step's `diff`.
- **Daemon back.** Run `$V daemon start`. Expect `search daemon ready on <run folder>/search.sock (snapshot generation <generation>)`. Run `$V run endpoint-daemon-again -- curl -s 'http://127.0.0.1:<port>/api/suggest?q=sol%20rin'`. Expect `search daemon: sent 1 replies during this command` and no new fallback warning in `web.log`, with no restart of the dev site.
- **Stale snapshot.** Unlist one shop in the run's database: `$V sql unlist "UPDATE shop SET listed = false WHERE slug = 'board-wipe-owasso'"`. Expect `UPDATE 1`. Run `LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=stale $V search 'shop:board-wipe-owasso !"Lightning Bolt"'`. The daemon still answers from its snapshot, so expect `1 card, page 1 of 1` and a line listing `board-wipe-owasso`.
- **Reload.** Run `$V daemon snapshot --stock-only`. Expect exit 0 and one JSON line with `"shops":16`, a `"previousGeneration"` and a `"reloaded"` object with `"ok":true`. Run `LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=reloaded $V search 'shop:board-wipe-owasso !"Lightning Bolt"'`. Expect `0 cards, page 1 of 1`, then `Matches nothing:` and `  shop:board-wipe-owasso: no shop matches "board-wipe-owasso"`, which is what Postgres answers.
- **Put the baseline back.** Run `$V sql relist "UPDATE shop SET listed = true WHERE slug = 'board-wipe-owasso'"`, then `$V daemon snapshot --stock-only`. `$V search 'shop:board-wipe-owasso !"Lightning Bolt"'` lists `board-wipe-owasso` again.

## Gotchas

- `LCB_SEARCH_FALLBACK=off` reaches only the command it prefixes. The dev site was started without it, so it always falls back.
- The dev site warns about a fallback at most once a minute. A second fallback within the minute leaves no new line in `web.log`. Use the `search daemon:` line or `$V daemon` counts instead.
- `/api/suggest` answers with `Cache-Control: public, max-age=3600`. A browser can answer a repeated query from its cache without asking the site. Use a new query for each step that must reach the site.
- A dev site request can land in the next command's count. Read `$V daemon` before and after it and subtract 1 for the first read.
- The unlisting step writes the `shop` table directly. It stands in for `npm run import:shops` with `"listed": false`, and it runs only on the run's database.
- `daemon snapshot --stock-only` rewrites shops and stock only. After a change to cards, tags or prices, run `$V daemon snapshot` without the flag.
- A change under `searchd/` or `src/db/search/` makes doctor print `STALE`. Run `$V daemon stop`, then `$V daemon start`, which rebuilds the binary and the snapshot.
- Nothing in the app runs `searchd:snapshot` after an import yet (decision 159). Outside this run, a daemon answers from its last snapshot until someone reloads it.
