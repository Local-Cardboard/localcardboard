# Give each broad search a speed target

A player who searches for all spells should get a first page promptly, even when the daemon cannot answer. On the two-CPU rehearsal server, aim for the following times for **each** [broad search](../../src/tools/bench/broad-searches.txt).

| Search path | Time to receive the first page in 19 of 20 requests |
| --- | --- |
| Search daemon | Under 50 ms |
| Postgres | Under 750 ms |

The [speed check](../agents/server.md#time-broad-searches) times a single player on a quiet server. It times the full page of 175 cards over loopback, including the response body. The player's connection and the browser's drawing time are extra. Treat the numbers as rehearsal targets. [Decision 71](0071-search-length-and-time-limits.md) still gives one search five seconds. [Decision 164](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md) covers many players searching at once.

## Why check each search

On Dec 13, 2026, with 111,114 printings, 16 shops and 88,914 generated stock lines, the 95th percentile over all 280 Tulsa searches in Postgres was 732 ms. That passed the target, but `is:spell` alone took 792 ms at the same percentile.

The old [spell filter](../../src/db/search/is-words.ts) split every printing into rows and checked each face in a subquery. That kept the scan on one CPU. Now an ordinary spell type between spaces can answer at once if the line has no possible exception. Mixed case, unusual word boundaries and possible exceptions go through the full test. A face must have a spell type and none of the words Land, Token, Attraction or Contraption. Only the front counts on a transforming card.

In the same trial after the change, `is:spell` took 422 ms. The slowest search was then `game:paper include:unstocked` at 541 ms. On the daemon the slowest was `-bolt` at 7 ms. The targets leave room for variation on this machine while keeping the normal path well below a tenth of a second and the fallback below a second. Repeat the measurements on the pilot server when it exists.
