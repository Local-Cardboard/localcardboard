# Each heavy kind of request gets a pool of its own

**Shipped.** The [shop redirect](../../src/db/go-endpoint.ts) in decision [161](0161-clicks-counted-by-our-own-redirect.md) has one second for lookup and click storage together. A lookup timeout returns 503. After a successful lookup, the route still returns 302 if the write fails or stores no row. The [request log](../../src/lib/request-log.ts) then includes `clickLost: true`.

The site uses up to 11 Postgres connections by default. Deck checks, searches and name suggestions each get 2. Card details, shop lists, Moxfield pacing and health checks each get 1. The main pool gets 1 for shop links and their clicks. Commands also use the main pool. Set its size with `DATABASE_POOL_MAX`. See [`POOL_SIZES`](../../src/db/client.ts) and the [pool tests](../../test/pools.test.ts).

## Deck checks during a full build

Four [deck checks](../../src/lib/deck/deck-endpoint.ts) can be in progress at once. Two use the database. Up to 44 more can wait in order [while the line moves](#when-a-group-checks-decks-together). The original 16 places from LCB-307 let checks wait past their five-second limit during a full build.

A [full build with a socket](../../src/tools/searchd-snapshot.ts) uses one database connection. A first build without a socket still uses four. With the site, one import, the [publication lock](../../src/db/publish-search.ts) and an online build, allow 14 connections. Stock-only refreshes are unchanged.

[Exact-name lookups](../../src/db/written-cards.ts) can read the GIN index once per different deck line. Its pending pages cost time on each read, even after rolled-back printing writes. The [migration](../../drizzle/20261213074339_exact_names_index_fastupdate_off/migration.sql) updates just this index in place. It sends writes straight to the index and clears the pending pages once.

On Dec 13, 2026, for LCB-314, five pairs of 6,000 printing updates on a disposable copy took a median 1,691 ms before the change and 1,725 ms after. Pending pages fell from 25 to zero. With a pending list, the query for 1,000 distinct names took a median 396 ms. After the migration it took 83 ms and returned the same matches.

The two-CPU rehearsal server took 80 deck checks of 1,000 different cards, 60 searches, two shop visits and one shop list per second for 55 seconds. A full build and 6,000 staged printing changes ran alongside them. With four deck places, three trials each gave these medians. Times for the 99th percentile count successful answers only.

| Build readers | Build time | Decks answered out of 4,400 | Deck p99 | Shop visit p99 |
| --- | --- | --- | --- | --- |
| 4 | 34 s | 348 | 2,192 ms | 692 ms |
| 2 | 40 s | 399 | 1,212 ms | 299 ms |
| 1 | 48 s | 405 | 902 ms | 209 ms |

Extra deck checks got `busy`. None timed out. All 990 visits were counted. One reader costs about 14 more seconds per full build. Six deck places with one reader put the median deck p99 back above a second.

We then ran four full [publications](0165-record-pending-search-changes-with-the-import.md) with 300 or 1,000 deck entries. Two started with a pending revision. All four ended on the new generation. Of 24,240 deck checks, 4,511 got results within 1.51 seconds and the rest got `busy` within 367 ms. All 606 visits counted. Even without a pending revision, 27 of 4,500 searches got `busy` around one reload. A new generation cannot answer until Postgres confirms it.

## Checking a pasted deck

A list of names has no printing IDs or set codes. [Name lookup](../../src/db/written-cards.ts) skips those lookups unless an entry supplies the information. It checks for joke printings of a matching card instead of reading the whole index of joke printings. A whole card name still takes precedence over the name of a face.

On Dec 13, 2026, we compared both queries on a disposable Postgres 18 copy with 111,114 printings and synthetic stock. In nine alternating pairs, median time for the 16-entry query fell from 17.73 to 8.18 ms. The plan reported 796 shared buffer hits, down from 6,182. Planning alone took 4.2 ms on both. All nine lists gave the same answers, including lists with set codes, repeated names and digital IDs.

On the two-CPU rehearsal server, each 20-second run also sent ten searches, two shop lists and two visits per second. We alternated the builds. The table shows answers across all runs and the median of the runs' 95th-percentile times for answered checks.

| Entries | Checks per second | Runs per build | Answers before | Answers after | Before | After |
| --- | --- | --- | --- | --- | --- | --- |
| 16 | 100 | 5 | 7,636 of 10,000 | 10,000 of 10,000 | 56 ms | 14 ms |
| 300 | 60 | 3 | 2,118 of 3,600 | 3,118 of 3,600 | 131 ms | 88 ms |

The other checks got `busy`. No check timed out. All 640 visits counted. We kept the four places and both database connections.

## When a group checks decks together

The fifth player used to get `503 busy` even when the first four would finish a moment later. Let up to 44 wait for one of the four places. Give the line four seconds of the five-second check limit. When no place opens for 200 ms, let everyone waiting go. A full or stopped line gives `busy` with `Retry-After: 1`. A player who leaves frees a waiting place.

Check the line before reading the body and again when the deck is ready. Charge both waits to the same limit. Hold no place during an upload or a call to Moxfield. [Two per address](0166-limit-concurrent-deck-checks-per-client.md) still applies in tunnel mode, including those waiting.

On the two-CPU rehearsal server we sent different decks in groups of 4 to 48. Each of two trials per build covered 432 checks of 16, 65 and 300 entries. The old site finished 84 per trial. The new one finished 432, with every answer matching its quiet run. All 84 shop visits counted. In a separate group of 48 different 1,000-entry decks, all 48 finished within 2.43 seconds, up from four.

We repeated four groups of 48 large decks during a full catalog build, a stock refresh and a run without updates. All 576 finished within 3.92 seconds. All 1,152 searches, 384 suggestions and 144 price checks matched their quiet answers. All 252 visits counted. A search took up to 1.50 seconds during the stock refresh. A sustained flood can still fill the line.

## Card details

The [card and printing routes](../api/cards.md) share one connection. Both read a page of summaries, the selected printing and its market prices from one database snapshot. Card details raise the site default from 10 to 11 connections. That adds 32 MiB at the allowance used in the original rehearsal below.

The [card endpoint](../../src/db/card-endpoint.ts) admits four reads across both routes, including the one using Postgres. Another 44 requests can wait in order. They have up to 750 ms to get a place. This leaves 250 ms for the four admitted requests to share. The one-second deadline includes both waits. When no read finishes for 200 ms, let everyone waiting go. A full line, stalled line or expired wait gives `busy`. A late read gives `timed-out`. Both ask for a one-second delay before trying again. Leaving the page frees a waiting place. The [pool test](../../test/pools.test.ts) blocks the market price table and checks that a shop link still counts.

On the two-CPU rehearsal server we opened 4, 8, 16, 24, 32 and 48 different cards together. We asked for pictures, printings, offers and a mix of the three, twice each. We compared every answer with the same request sent alone. With immediate refusal, 193 of 1,056 requests got the right page on the first attempt. A fixed 320 ms wait got 1,016 through. Waiting while the line moved got all 1,056 through. The slowest of 48 different offers together took 569 ms.

A sustained flood still fills the line. In two 12-second runs at 75 offers plus 32 other card opens per second, 2,568 of 2,568 finished, up from 2,545. At 140 offers plus the same 32 opens, 3,306 of 4,128 finished, up from 3,102. With the longer line, some players waited about half a second in that flood. All 360 shop visits in the three load steps counted on each version. The searches, shop lists and short deck checks also worked.

## Reusing plans for deck and card reads

Postgres can reuse the plan for a [deck check](../../src/lib/deck/check.ts) or a [card page](../../src/db/card-page.ts). Each request still reads the current rows. A price check can contain a whole search, so two different filters can require different plans. Keep a plan only when the same statement comes up twice in a row among eligible statements. Limit these offer plans to 12 per site process and 24 KiB of SQL each. Use ordinary reads for other offers.

Preparing every price lookup grew one Postgres session from 2.24 to 115.67 MiB over 140 different colour filters. With the limits, the same run ended at 3.86 MiB with no offer plans. A separate run repeating each of 64 filters seven times kept 12 plans and ended at 19.58 MiB.

We ran the builds in both orders on the two-CPU rehearsal server with synthetic stock. Each 12-second round requested 140 offers, 16 card pages and 16 printings per second for Lightning Bolt. We also sent 120 searches, 12 short deck checks, five shop visits and two shop lists per second. Preparing repeated reads took the card answers from 3,455 to 4,128 of 4,128. All 120 visits counted on each build. Different cards and less frequent searches may see smaller gains.

With the same two builds we sent 100 checks per second for the 16-entry deck and 60 for the 300-entry deck in separate 20-second rounds. All 4,000 short checks passed on each version. The two medians fell from 12.7 and 12.5 ms to 4.3 ms each. On the 300-entry deck, 2,377 of 2,400 checks finished, up from 1,998. The other 23 got `busy`. Each build counted all 160 shop visits.

### Lists of card names

For a [list of names](../../src/db/written-cards.ts), skip matching by ID, set or Arena code. A single entry with one of those clues needs the full lookup. Sort the [requests for specific printings](../../src/lib/deck/cover.ts) first just once per deck. Group each shop's copies by card or printing once, keeping a separate count of the copies left at each shop.

We repeated the 300-entry deck in two 20-second rounds per version at each load, switching the order. At 60 checks a second, 2,382 of 2,400 finished, up from 2,278. At 75 a second, 2,697 of 3,000 finished, up from 2,407. The rest got `busy`. The gain varied. In one 60-per-second pair, 13 checks got `busy` where the old version answered every check. All answers matched. Each version served all 800 searches, returned all 160 shop lists and counted all 160 visits.

## Searches

The [HTTP route](../../src/db/search/search-endpoint.ts) allows 24 searches at once in a site process. When Postgres is answering even one search, new arrivals see a limit of four. Two connections can run the queries and one more pair can wait. The command line has no queue.

Even a daemon search reads the published generation through these connections. Check the line before that read. If several searches then need Postgres at once, check again before starting the SQL search. The [fallback rule](0165-record-pending-search-changes-with-the-import.md) still decides which engine to use.

With one daemon or Postgres alone, a full line returns `503 busy`, `Retry-After: 1` and `Cache-Control: no-store`. Keep the search and try again. Invalid URL parameters still give 400. An admitted search that runs past five seconds still gives `200` with `timed-out` (decision 71).

With a [standby](0168-search-standby.md), the same limits apply to active work. Up to 480 more requests can wait for a place for at most four of their five seconds.

On Dec 13, 2026, we sent the two-CPU rehearsal server 120 searches a second in two 20-second runs per version. With the daemon down, the old site answered 2,920 of 4,800 searches, only 80 within one second. The other 1,880 timed out. The new site answered fewer searches, 1,033, all within one second. The rest got `busy` within 69 ms. With the daemon up, all 4,800 succeeded within 19 ms.

During a full snapshot build with deck checks and searches, a shared limit of 16 turned away 8 of 6,600 searches on a healthy daemon. With the daemon down it let 6 time out. The separate limits kept all 6,600 healthy searches and let the server refuse excess work before it queued for a connection.

In a separate 20-second run we sent 80 deck checks of 1,000 different cards, 60 searches, five card opens and two shop visits a second. The daemon answered 1,200 of 1,200 searches. With the daemon stopped, Postgres answered 207 and 993 got `busy`. Neither run had a search timeout. The 200 card opens matched the offers and all 80 shop visits counted.

## Rehearsal before review

On the rehearsal box, the main pool had 3 connections shared by shop links and shop lists. Deck checks and Moxfield pacing shared the deck pool. The box was the planned server's size (2 CPUs, 4 GB), with load sent from beside it. The site ran at the same CPU priority as Postgres, except where a line says it ran at idle priority, which slows its answers. Each flood was raised past 4 times the rate where throughput stops rising. 300-card and 1,000-card decks, searches and the two floods below ran with the daemon on and off. The forest paste, 16-entry decks and `/api/shops` ran with it off only, since deck checks read Postgres either way. With the daemon on, searches reached 120 a second with the box at 0.34 CPU, so their limit was not reached.

- **On main.** Past about 32 deck-300 checks a second, Postgres used both CPUs. Shop links waited about 1 s in line behind deck checks. 11 to 37 of 40 per step answered 503, and clicks were lost: 3 stored for 29 forwarded.
- **With these pools and 16 places.** Every shop link answered 302 and every click was stored, up to 160 checks a second. Shop link p99 stayed at or under 65 ms. The same held for 16-entry decks (64 cards) up to 320 a second, 1,000-card decks up to 80 a second, and searches up to 120 a second. The worst shop link p99 in those was 174 ms.
- **Two floods at once.** 1,000-card deck checks at 80 a second and 60 searches a second through Postgres fill both CPUs. With these pools but the old 40-place line, the shop link's p99 was 1.20 to 1.37 s in 5 of 5 runs, over its 1 s limit. 14 to 29 deck checks a run got in and then ran out of time, and searches answered up to 6.4 s after they were sent. With 16 places and busy before the body, the shop link's p99 was 204 to 460 ms, every click was stored, no deck check ran out of time, and searches answered within 5.25 s, at most 0.25 s past their limit. Deck throughput stayed the same, 7.35 checks a second. With the daemon on, the same flood gave the shop link a p99 of 89 to 119 ms.

The first rehearsal's scripts, logs and tables are in `~/.t3/userdata/attachments/lcb-307/`. The decision log in `.audit/lcb-307.tsv` points to the evidence for each run.

## Changes after review

Three slow shop lists could take all 3 main connections. On a local 16-CPU machine, 256 clients repeatedly asking for lists left 181 of 250 shop links with a 503. Giving shop lists their own connection fixed the wait in Postgres. The driver could still send up to 100 queries at once, leaving Node busy formatting the replies while shop links waited. The shops pool now sends one query at a time. After the change, all 250 shop links in five local runs answered 302 and stored a click. The slowest took 399 ms. The tradeoff was fewer shop lists per second, 344 to 380 against 397 to 402 before.

On the 2-CPU rehearsal box, the same 256 clients ran for 5 s three times. All 150 shop links answered 302 within 396 ms and stored a click. With 80 deck checks of 300 cards and 60 searches a second through Postgres for 8 s, all 80 shop links answered 302 within 402 ms and stored a click. The deck line refused 535 checks as busy and finished the other 105. Of 479 searches, 465 hit the time limit (LCB-311).

Two slow deck checks could delay a Moxfield request or keep the site from sharing a pause before its reservation expired ([decision 125](0125-moxfield-postgres-pace-and-monotonic-gate.md)). A separate connection now handles the reservation and its result. With both deck connections busy, a second process saw the pause after a simulated 429 and made no request.

A shop can leave the list between the redirect lookup and the click insert. The insert returns a row only if it stored a click. A missing row and a failed write both set `clickLost` on the redirect log. Prefetches still count nothing and report no loss.

## Considered Options

- **LCB-307's options A, B and C.** A lane in the shared line for the shop link, fewer deck checks holding connections, or a small pool for the shop link alone. Each guards one route, and Ronny called them workarounds. The initial design gave each heavy kind a pool and left the light reads together. The review showed why the shop list also needs a pool.
- **One shared pool, made bigger.** LCB-307 had already ruled it out: with 40 connections the shop link still answered 503. On 2 CPUs Postgres CPU is the limit, so more connections only make each read slower. In the pool-size sweep, 2 deck connections finished 33.95 checks a second and 3 finished 33.70. The shop link's slowest answer per run was 24 to 31 ms with 2, against 56 to 101 ms with 3. With the site at idle priority, 4 finished 33.70 and the shop link's p99 reached 231 ms.
- **Priority classes in the shared gate.** These also kept every shop link within 120 ms, with the site at idle priority. But `/api/shops` reads around the gate, searches were not capped, and the gate needs a sorting policy to maintain. Pools cap every heavy kind with no policy.
- **Postgres roles with a connection limit and their own statement timeout per kind.** These give the same split as pools, but add roles and settings that must be set up on the server. Each read already sets its own statement timeout from its time limit (`src/db/query.ts`).
- **The shop link from memory, with clicks written in batches.** Not needed. The plain read and write in the main pool met the bar at every step. A batch would lose its clicks in a crash, and a website kept in memory can be stale.
- **Fewer places alone, or busy before the body alone.** In the prototype runs of the two floods, 16 places with the body read first kept the shop link's p99 at 357 to 738 ms, and no check ran out of time. 40 places with busy before the body kept it at 417 to 858 ms, but let in 19 to 42 checks a run that then ran out of time. Together they gave 199 to 323 ms and none. A refused post no longer has its paste read and parsed on the site's one thread, which the shop link needs too: the site's CPU fell from 0.57 to 0.44. 16 places alone also met the bar. But the shop link comes first, and busy-first cut its p99 from 431 to 249 ms (medians of 5 runs) for three lines of code.
- **A deck line that adapts to measured time, or skips waiters that can't finish in time.** The fixed 16 places let in no check that ran out of time in any deck or search flood, and deck throughput didn't drop: 7.35 checks a second in the two floods on the final build, the same as with 40 places. A line that measures time could do no better there, and it adds code to maintain. The [later build trials](#deck-checks-during-a-full-build) showed where 16 places were too many.
- **Postgres at a lower CPU priority than the site.** In the two floods, with Postgres 5 nice levels below the site and the 40-place line, the shop link's p99 was still 0.69 to 1.42 s. So more CPU priority for the site did not fix it on the box. A CPU weight for the site's service on the server was not tested.
- **Dropping just the set scan.** The first plan for 300 entries spent 5 ms on `card_set`. [Later measurements](#checking-a-pasted-deck) found more work we could skip, especially on short lists.
- **The search daemon answers deck checks.** Not needed: without it, every shop link was forwarded in time, and deck checks answered busy rather than timing out, except during a snapshot build (below).
- **A limit per client on deck posts.** It works with a trusted key: during a one-script flood, with the site at idle priority, 215 of 215 simulated players were served with 2 checks in flight per key, against 31 of 215 with no limit. [Decision 166](0166-limit-concurrent-deck-checks-per-client.md) sets out when the site can trust a client address. The limit stays off until the tunnel is in place.

## Consequences

- **Who is refused first.** When its own line is full, a search or deck check answers busy. A deck link refused then makes no call to Moxfield. The rehearsal found no refusals for shop links or shop lists. The local shop-list runs above exposed a different case.
- **Original deck throughput with 16 places.** A 300-card check tops out near 34 a second on this size, and a 1,000-card check near 14. Past that, a post either finishes in time or answers busy within milliseconds. In no deck or search flood did a check that got in run out of time. A full build exposed the limit of that setting. The heaviest paste got its answer within 1.3 s at p99, against 3.1 s with 40 places. 16-entry checks peaked at 77 a second, against 82 with 40 places, in one ladder each.
- **Original rehearsal budget.** Splitting the original 3 main connections across shop links, shop lists and Moxfield pacing kept the default at 10. A full daemon snapshot build added 4, and an import added 1, for 15 at the time. Postgres allows 97. In rehearsal, with 9 of the 15 working at once (2 main and 2 deck under 80 deck checks a second, 4 for a snapshot build, and 1 for a stand-in of an import's write), process memory peaked at 617 MiB of the 4 GB, and 2,712 MiB counting all file cache. Allowing 32 MiB for each of the other 6 and 197 MiB for a real importer, about 1 GB stays spare, so the 4 GB server stays. In earlier runs a warm connection held 4 MiB (main) to 14 MiB (deck).
- **Before the online build limit (LCB-314).** A full build used four connections for about 24 seconds. In one of three trials, 25 admitted deck checks timed out. The [one-reader trials](#deck-checks-during-a-full-build) above include the cost of reserving more CPU for players.
- **Before the search limit (LCB-311).** When the daemon was down, excess requests could wait five seconds and tell the player to narrow the search. Under that flood and the two floods, some successful searches reached the player up to 0.18 s after their limit (at most 5,181 ms), and the handler itself ran up to 0.12 s over: 748 successful searches ended past 5 s. With the 40-place line answers took up to 6.4 s.
- **The site's own CPU.** All routes share one Node thread. At 600 shop lists a second, shop links, searches and deck checks once took up to 36 seconds. After reusing [time zone formatters](../../src/lib/schedule.ts) for LCB-312, two 20-second trials at that rate served all 24,000 lists. Shop link p99 was 61 ms and 85 ms. All 200 visits counted.
- **A new heavy kind needs a pool.** A new kind of request that reads Postgres heavily needs its own pool, or it shares the main pool with the shop link. `test/pools.test.ts` fails if the deck pool and the main pool are ever one again.
- `npm run bench:deck` reads through the deck pool, so `--at-once` measures the line the site has.
- Each connection shows up as `localcardboard-<pool>` in `pg_stat_activity`, even when `DATABASE_URL` sets `application_name`.
