# Answer repeated copies of a deck submission once

On Dec 16, 2026, Ronny decided that the API treats repeated copies of one deck submission as one check for LCB-386. The engineering thread chose the two-second window, the hold in process memory and the request log flag on his behalf that day.

## What the player sees

A browser can silently resend a post after a connection resets. The [deck route](../../src/lib/deck/deck-endpoint.ts) still answers `busy` before reading the body if the line is full ([decision 164](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md)). After reading valid JSON, one site process treats identical body bytes as the same submission while it makes the answer and for two seconds after that. Even one extra space makes a new submission. Two players can share an answer because the check uses the body and the database. Their addresses play no part in the match.

A copy that joins a check takes no extra place. The check counts against the first copy's client address ([decision 166](0166-limit-concurrent-deck-checks-per-client.md)). If the player presses again within two seconds, they get the answer made at most two seconds earlier. There is no new check or Moxfield read. A repeat never extends the window. After two seconds the site checks again, so it can see changed stock or a changed deck. The [client resend rules](../api/README.md#wait-and-resend) stay the same.

One connection can leave while another waits. Only the last one to leave signals the work to stop. If a new copy joins just as the read stops, it starts the work again. A copy that has already left starts no work. No connected copy inherits another's `aborted` refusal. A read already sent to [Moxfield](../../src/lib/moxfield/gate.ts) is spent, so it is never stopped. Its check finishes even if every copy has left, and the answer is kept, so a resend after a reset reads nothing more.

## What the site holds

The [submission map](../../src/lib/deck/same-submission.ts) lives in one site process. Its key is a SHA-256 digest of a random 32-byte salt followed by the exact body bytes. The process makes its salt on first use. While work runs, the entry counts connected copies and holds the shared promise and its abort controller.

For at most two seconds after completion, the map holds only the salted digest and the reply with its expiry and size. The reply includes the status, headers, body bytes and whether it was late. The body can include deck entries. The map keeps no original post or upstream response. A restart drops everything. The site writes no deck text, link, place, digest or reply to disk or logs. The [request log](../../src/lib/request-log.ts) adds only `repeat: true` when a copy joins work or uses a held reply. Each copy gets its own response with `Cache-Control: no-store`.

Keep up to 64 finished answers and up to 16 MiB of reply bodies in total. Drop the oldest finished answers first to fit both limits. Skip an answer larger than 16 MiB. Never evict work in progress. An evicted or oversized answer needs a fresh check on the next post.

Never keep a 503. That includes `busy`, `upstream-busy`, `paused`, `timed-out`, `unavailable` and `unconfigured`. Copies already waiting get the same 503. A pasted list sent again one second after `busy` needs a real attempt. Never keep `aborted`, which belongs to a lost connection. A thrown error reaches all waiting copies and leaves no entry.

## Evidence and alternatives

On Dec 16, 2026, seven identical posts of a pasted list ran five to seven checks at 5 ms intervals. At 150 ms intervals they ran seven. Seven copies of a link caused one or two reads of a stand-in on one process. The two reads were 1.1 seconds apart. Pacing held.

- Joining only work in progress misses the seven separate checks at 150 ms intervals.
- Refusing repeats can put the refusal on the page. The browser delivers only the last copy's reply.
- A submission ID from the client would distinguish a deliberate second press exactly. It needs a contract change and a web change.
- A shared Postgres record would match across processes but would put a digest of deck content on disk.

## Limits

A resend more than two seconds after the answer starts fresh. Copies split across processes can run one check and one read in each. If a link is read and its check then answers `busy` or `timed-out`, that 503 is not kept, so a resend within two seconds reads the deck again. [Postgres pacing](0125-moxfield-postgres-pace-and-monotonic-gate.md) still spaces the reads. The [route tests](../../test/deck-endpoint.test.ts) use a local stand-in. We have not tested the production route through Cloudflare.
