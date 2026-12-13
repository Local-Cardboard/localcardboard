# Keep a second search daemon ready

A player should get the same search page when the first daemon stops. A site can now run two copies of [the search daemon](0159-rust-search-daemon.md) on one machine. Both read the **same permanent snapshot** on different sockets. Set `LCB_SEARCH_STANDBY_SOCKET` to opt in. Leaving it empty keeps the single-daemon behavior.

## Why another reader

On Dec 13, 2026 the [two-CPU box](../agents/server.md#the-rehearsal-box) held 111,114 printings, 16 shops and 88,914 generated stock lines. We sent 120 searches, five shop visits and one shop list a second for two 20-second runs. We used the same 32 searches in both trials. The primary socket was unreachable.

| Path | Searches answered | Busy | Visits recorded |
| --- | ---: | ---: | ---: |
| Postgres alone after the failure | 959 of 4,800 | 3,841 | 200 of 200 |
| Second daemon beside the first | 4,800 of 4,800 | 0 | 200 of 200 |

Postgres used about 37 of the 40 CPU seconds available in each run without a spare. With the spare, it used about one. Every page matched the healthy run byte for byte. We also stopped the primary partway through a run, then repeated with the process frozen. All 2,400 searches in each run matched. A second process costs memory and another reload. It cannot cover loss of the machine, the shared file or Postgres.

## One approved price list

- The [client](../../src/db/search/daemon-client.ts) asks Postgres which generation is published. Each reader must serve that generation throughout its own attempt. The first complete answer wins. A request never joins replies across readers.
- Give the preferred reader up to 50 ms or a quarter of the remaining time, whichever is shorter. If it fails earlier, try the other right away. After a standby win, prefer it for a second. One request then tries the primary first. A slow primary need not delay every keystroke.
- A [stock or shop change](0165-record-pending-search-changes-with-the-import.md) can finish publishing while a search waits. On a paired site, recheck about every 40 ms for up to 1.25 seconds per pending generation, only with at least 2.5 seconds left. A missing generation or pending full build gets no such wait. Suggestions have only 200 ms. Never serve the previous prices in place of a pending update.
- One [publisher](../../src/db/publish-search.ts) handles both readers. It can use the standby for a build only if the standby and the file both match the recorded generation. Confirm the new file with that reader before acknowledging the revision. Check the other reader again even if it missed the first probe. Give it the permanent path when it needs to reload. Its last path may have been a temporary file that disappeared after an interrupted build. If it misses the reload, [repair it](../agents/database.md#publish-pending-imports) without undoing the good publication.
- When neither reader can answer, the existing Postgres fallback still applies. With `LCB_SEARCH_FALLBACK=off` the site can use either current reader but cannot fall back to a SQL search. Even then Postgres must confirm the publication.

## Wait within the player's deadline

Keep [the active limits](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md). With a standby, the HTTP route can hold up to four seconds of arrivals at the tested rate, 480 requests per site process. Give each at most four seconds to start. Count the wait against the original five seconds. Release its place on cancellation or expiry. A full waiting line or an expired wait still returns `503 busy` with `Retry-After: 1`. Never promise a result from stale data.

### Ask once for people already waiting

Two people waiting for the same page can share one read. The [search endpoint](../../src/db/search/search-endpoint.ts) checks the database handle, search text, page, page size, location, distance and time limit. Each request still takes a place and can leave on its own. The first one admitted closes the group **before** checking the publication and reading any price. Later requests get a fresh read, even when the first group is still running. Nothing keeps a completed answer.

The read can use the time left for the last player still waiting. Earlier callers stop at their own deadlines. If a read loses its connection, the site can start one fresh read in the same place, with the same deadline. This covers one person or several waiting for the same page. A second failure reaches everyone still waiting. A slow query gets no extra time.

We dropped the database connection during a search for cards with a death trigger. Before the recovery change, all 20 players received an error. After it, the site issued one replacement read and all 20 got the same page as a quiet search. That held in three trials on each build. For a player searching alone, dropping one connection gave an error in all three trials before we extended recovery. All three got the right page afterwards. Dropping both attempts still gave an error each time.

We disconnected both readers on the same two-CPU box. Two runs of 2,400 searches each used the 32 searches from the rush test, 120 per second. Postgres answered 1,303 out of 4,800 before grouping. With grouping it answered all 4,800. Both runs had a median wait near 0.8 seconds and 99% finished within two seconds. We checked the whole page against a healthy answer. All 200 shop visits counted.

Mixing 1,800 different names with 600 searches using eight filters exposed another wait. The last Postgres search used to release up to 24 places. When both readers were down, only four could get through. Some of the others went to the back of the line. Now a Postgres search releases places at the Postgres limit. A successful daemon read can open the line back up.

The first run of that mix finished 525 out of 2,400. Grouping alone finished 2,188. With both changes, two runs finished all 4,800. Median waits were 2.44 and 2.54 seconds. All 200 visits counted. In a third run during other work on the host, 2,300 finished and 100 got busy. Every completed page matched the healthy site.

One run of 2,400 different names without the filters also passed, both before and after. Grouping cannot help when every search needs a different expensive read. The limits above still apply.

Use the [standby rehearsal](../agents/server.md#check-the-search-standby) after changing the readers, publication or admission limits.

### Spend less time on names in Postgres

The [extras filter](../../src/db/search/extras.ts) needs to know whether **any** printing of a card is a joke printing. For a search that requires four letters or digits together in a name, it can [ask that question by card](../../src/db/search/card-printings.ts) for the few matches. Otherwise keep checking membership in the full list. This changes how Postgres looks for the joke printing. The rule for which printings to show stays the same.

On Dec 13, 2026 the most common three-letter fragment appeared on 10,855 printings, against 3,414 for four letters. Asking by card slowed searches for `the` and `ing`, and doing it on all searches made `is:fetchland` take over a second. In nine alternating pairs on the development machine, the median time for the SQL that finds Lightning Bolt went from 6.72 ms to 3.21 ms. Both tests for extras agreed on all 111,114 printings.

On the two-CPU box with both readers disconnected, the two runs with 1,800 different names now took 1.81 and 1.66 seconds at the median. All 4,800 answers matched. In a 90-second run we rotated 3,600 names and eight filters at 120 searches a second. All 10,800 answers matched, 99% took less than 2.2 seconds and all 450 visits counted.

### Look up lands and tagged cards once

The [land lists](../../src/db/search/is-words.ts) use the exact-name index to find possible matches. Only a whole name spelled as listed qualifies. Then we look up every printing of each matching card, including reversible ones. A printing with no shared oracle ID goes by its own ID, so excluding a land list still keeps unrelated reversible cards. The [stock lookup for a deck](../../src/db/stock.ts) uses this same ID check.

For a [function tag](../../src/db/search/tags.ts), Postgres can build a list of matching card IDs once. A direct join could walk the same tags for each printing. Checking each ID against an array helped small tags but made excluding a large tag slower.

On Dec 13, 2026, we alternated seven pairs on a copy with 111,114 printings. The median query for `is:fetchland` took 8.6 ms, down from 195 ms. For `otag:removal or otag:death-trigger` it took 225 ms, down from 4,485 ms. An exact name that already narrowed the search, `is:fetchland !Flooded`, went from 2.4 to 3.1 ms.

With both readers frozen on the two-CPU box, we mixed three names for every search using one of eight filters. At 150 searches a second for 24 seconds, the two runs before this change took 1.99 and 2.27 seconds at the median. The two runs in between took 1.65 and 1.78 seconds. All 14,400 answers matched and all 480 visits counted. These runs used the separate deadlines for waiting players. In an earlier 30-second trial at 210 a second, 31 of 6,300 searches still got a busy reply.

### Read the rules of cards that give themselves a type

A search for `t:rogue` must find Tajuru Paragon. Its type line says Elf. Its text also makes it a Rogue. The [new index](../../drizzle/20261213183541_given_types/migration.sql) lists printings whose rules on any face might give them a type. [The full check](../../src/db/search/sql-helpers.ts) still rejects a type given only under a condition. The index held nine of 111,114 printings and took 16 KiB in the rehearsal.

On Dec 13, 2026, seven alternating pairs on the development machine put the median query for `t:elf` at 32 ms, down from 165. A search by both name and type slowed down when Postgres checked all the cards of that type first. For a name that already narrows the search, use the type test on those matches. With parallel query workers off, the biggest median increase across 40 name and type combinations was under 1 ms. This does not hold for every search. In a separate run with the default worker setting, `t:elf` fell from 71 to 32 ms, but `t:crea` rose from 178 to 191 ms. A name joined by OR, as in `(bolt or shock) t:instant`, still took about 4 ms longer.

With both readers frozen, the box served 6,300 of 6,300 searches at 210 a second, with 150 visits counted. At 240 a second, 193 of 7,200 got a busy answer. The durations, mix of searches and other work on the machine matter. These runs lasted 30 seconds and used three names for each filter.

### Compare a number on each face

For a number such as `pow<3`, ask if 3 is greater than any of the stored powers. This saves expanding the faces into rows for each printing. In particular, `pow!=1` accepts a card with powers 1 and 4 because the second face qualifies. The same card fails `-pow=1` because the first face has power 1. Leave pairs of stats and odd or even values on their own paths.

In five alternating pairs with parallel query workers off on Dec 13, 2026, the median Postgres query for `t:creature mv=3` went from 272 ms to 152 ms. For `pow=3` it went from 248 ms to 116 ms. The change alone made little difference to the whole rush with both readers paused at 240 searches a second. Postgres returned 14,059 of 14,400 pages, up from 14,021. All 600 shop visits across the four runs counted.

### Find a phrase before reading the faces

For `o:"~ enters tapped"`, [look up](../../drizzle/20261213190608_rules_text_lookup/migration.sql) the words after the tilde before checking each face. Replacing a card's own name with `~` leaves those words intact. A printing can still have "enters" and "tapped" on different faces. Only the original test on one face can decide the match. Keep that test alone for `fo:`, patterns, minus signs, negated terms, a narrow name and phrases without three consecutive ASCII letters or digits.

On Dec 13, 2026, five alternating pairs with parallel query workers off gave median times of 280 to 56 ms for `o:"~ enters tapped"` and 295 to 81 ms for `o:"draw a card"`. The index took 24 MiB for 111,114 printings. Rewriting 6,000 catalog rows on the development machine rose from 1.83 to 2.08 seconds including flushing the pending entries. In a separate run, rewriting all 111,114 rows rose from 36.7 to 40.4 seconds. The index adds no work to a stock-only write.

A very common word can make the extra lookup cost more than it saves. In a second set of five alternating pairs, 47 of 55 searches got at least 10% faster. After updating the database statistics, `s:lea o:the`, `cmc=3 o:you` and `is:split o:card` still took 20 to 46 ms longer each.

At 240 searches a second with both readers frozen, Postgres turned away 176 of 28,800 searches, down from 924. We ran four 30-second trials per version, switching the order halfway through. All returned pages matched the reference and all 1,200 shop links counted.

## When neither reader replies

An open connection can outlive a working reader. In the [two-reader rehearsal](../agents/server.md#check-the-rush-with-both-readers-frozen), pausing both services left the first searches waiting about 2.5 seconds before trying Postgres. Only 288 of 2,400 searches finished. Disconnecting both had let all 2,400 finish.

On a paired site with Postgres fallback, give a reader 100 ms before checking it with a small stats request. If the search finishes first, use its answer. If stats answers within 50 ms, let the search continue. Otherwise leave that reader alone for a second. One request checks for recovery while other players can use the other reader or Postgres. A reply to stats can never supply a search result. We still check the published generation on every search.

Check each reader separately. A stale reader can answer stats while its partner is frozen. Skip the extra check with 300 ms or less remaining, since it could take half the remaining time. The pause can delay reuse of a recovered reader. In daemon-only mode both readers still get the chance to answer.

With both frozen, all 2,400 pages matched the healthy site. Repeating recovery checks for every caller still lost 540 answers in the mix with 1,800 different names. Sending one check per reader instead finished that mix twice, 4,800 of 4,800. When the services resumed seven seconds into another run, all 2,400 searches finished and the median wait in the last five seconds was 2.8 ms.

### Leave time for suggestions

The [suggestion route](../../src/db/search/suggest-endpoint.ts) has 200 ms. On a paired site with Postgres fallback it gives the readers up to a third of that budget after checking the publication. The two readers can overlap. If their part runs out, the database gets the time left. The command line, a single reader and daemon-only mode keep their previous limits.

People already waiting for the same spelling on the same database can share one lookup. Stop grouping before reading the names. After one dropped connection the group can try once more within its original time. If the first wait expires, a later player can join one more lookup with their remaining time.

Reuse the Postgres plan for [ordinary names](../../src/db/search/suggest-candidates.ts) of one or two words. Pass probe counts as parameters. Keeping a plan for every count took 51 MB in one test session. The short-name plans took about 11 MB including the session itself. Longer names and names with search operators keep their own plans.

On Dec 13, 2026, all 3,063 typed examples gave the same replies. Median time on Postgres fell from 5.04 to 1.70 ms. On the two-CPU box we paused both readers. In two trials of nine bursts of up to 48 players, 222 of 490 suggestions finished before the change. The rest returned an empty list with `no-store`. After the change all 490 matched the healthy replies. Both versions finished all 2,400 at a steady 120 per second in these trials.
