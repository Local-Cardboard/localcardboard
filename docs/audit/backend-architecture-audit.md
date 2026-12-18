# Backend architecture audit

> **Historical record, landed on `main` on December 16, 2026.** This audit was written on December 15, 2026 at commit `8641a9f8`. Its findings, file paths and line numbers describe that commit. Nobody updates them. Read a cited line as it was with `git show 8641a9f8:<path>`. Linear holds the current state of each finding. LCB-363 (finding 7) is Done.
>
> The branch `lcbapi/backend-architecture-audit` named below was never pushed. LCB-377 recovered these files from a local checkpoint. Two things changed on landing. Five evidence files gained a line that labels their stock as test inventory. One cut-off home folder path was removed from [2-hidden-shop.txt](evidence/2-hidden-shop.txt).

December 15, 2026. This is the API audit from section 1 of the engineering [roadmap](https://github.com/Local-Cardboard/engineering/blob/main/ROADMAP.md). It covers the backend only.

| Compared | Revision |
| --- | --- |
| Backend, branch `lcbapi/backend-architecture-audit` | `8641a9f8c38fb11015b13210fb5d103d23ac0db9` |
| Web app, read for how it uses each reply | `a95364c9` |
| Shared [engineering standard](../engineering/STANDARD.md) | `93314d0d` |

`main` moved to `22f9500a` during the audit. That commit changes guide text and one test (PR #1024). The audit stays on the base. Finding 7 reads the guide at both revisions.

The audit changed no production code, no production record and no shared service. The journey ran on a disposable copy made by [lcb-verify.sh](../../src/tools/lcb-verify.sh). The test suite made its own test databases. One tracked file changed: `knip.jsonc` gains an entry for the table generator, so lint passes with these files in place.

The classification and its script are preserved at the commit that landed this audit.

- [Decision records by enforcement](https://github.com/Local-Cardboard/localcardboard-api/blob/e60d604a38175f341ba31124a908c92e89071efb/docs/audit/decision-classification.md) classifies all 71 records and accounts for the other 99 numbers.
- [decisions.mjs](https://github.com/Local-Cardboard/localcardboard-api/blob/e60d604a38175f341ba31124a908c92e89071efb/docs/audit/decisions.mjs) built and checked the table for the audit.
- The `evidence` folder beside this file holds the commands and raw replies behind each result marked Verified.

## Result

The sampled journey worked on the rehearsal copy. A player can find a card, choose a printing and a shop, check the shop price again, follow the shop's link and check a deck. The records agreed from the import through storage, search and the reply. Launch work for a real shop remains: alerts, scheduled imports and a real stock feed.

- **The December 11 gaps are mostly closed.** Five of its seven recommendations are done, one is partly done and one is open. The [table](#december-11-review-follow-through) has the evidence. The example client now completes the card journey that review found missing.
- **Every base check passes.** Types, lint, guide links, the Rust tests and all 2,775 tests pass with the daemon tests required. One test failed once and passed on six reruns ([finding 13](#13-one-card-pool-test-failed-once-and-passed-on-rerun)).
- **No finding sends a player a wrong shop price.** On the copy, a printing that left the card file stopped the trip with a refusal. A test that passed covers the stop when a shop price changes. An equal price cannot prove the copy is the same one, and the [card guide](../api/cards.md) says so.
- **The top finding is a wrong sentence.** Search tells a player that no shop has a card when the only nearby shop has sent no stock yet. The standard forbids that inference.
- **Most decision records hold.** 64 of 71 are enforced by architecture, types or tests. 36 of those have a stated gap. Five rely on people following prose.

Four choices needed Ronny. He decided all four on December 15, after the report was first written. They are in [Ronny's decisions](#ronnys-decisions).

## How to read the status words

| Word | Meaning |
| --- | --- |
| Verified | The lead ran it on the disposable copy or the test suite at the base revision. The reply is saved in the evidence folder. |
| Read | The code or a test was read. Nothing was run for this claim. |
| Inferred | A consequence that follows from the code. It needs a run before anyone acts on it. |

Seven reviewers read the code in parallel. The lead then ran their strongest claims. An eighth reviewer from another model family checked this report. [How the audit was done](#how-the-audit-was-done) names the claims that did not survive.

## Player journey

The copy held 111,114 printings from the December 7 card file, 16 listed shops and 88,914 made-up stock lines. The site ran as a production build with the search daemon. Replies are in [1-journey.txt](evidence/1-journey.txt) and [0-card-trip.txt](evidence/0-card-trip.txt).

| Step | Route | Records behind the answer | What the player does next | Verified result |
| --- | --- | --- | --- | --- |
| Type a name | `GET /api/suggest` | Card name index, built from shown printings | Open the card key | `lightnig bolt` returns Lightning Bolt first of nine names |
| Choose an area | `POST /api/places` | Local city and ZIP rows | Search inside the area | `Tulsa, OK` returns one city with its point |
| Search | `GET /api/search` | Snapshot of printings, market prices, listed shops and in-stock lines. Postgres holds the same rules as a second reader. | Open the pictured printing, or a shop price | 2 cards. Lightning Bolt lists 14 shops. With the Tulsa point and 10 miles it lists 11, nearest first. |
| Open the card | `GET /api/cards/{cardKey}` | Shown printings, stock lines, arrivals, counted shops | Choose a printing or a shop | The default printing is the one search pictured. Coverage says `all-reported`, 16 of 16. |
| Check the shop price again | `GET /api/cards/{cardKey}` with the offer | The same stock lines, in one read | Follow the link, or see what changed | `unchanged` at 18.55, naming the exact printing and language |
| Follow the shop's link | `GET /api/go?shop={slug}&from=card&printing={id}` | Listed shop, then one `shop_click` row | Arrive at the shop's site | 302 with the shop's address and exactly one visit counted. The example client stops at the redirect. A prefetch counts none. |
| Check a deck | `POST /api/deck` | Pasted lines matched to cards, then stock lines by shop | Open a shop or a card | Subtotal 37.10 for two copies at one shop |

Changed and missing data, each run on the copy:

| Change | What the player sees | Result |
| --- | --- | --- |
| A shop is hidden by `import:shops` | Search, the shop list and the deck check drop it together. Its link answers 404. | Verified with no manual refresh. Restoring the shop brings all four back. [2-hidden-shop.txt](evidence/2-hidden-shop.txt) |
| The same import runs while the daemon is down | Postgres answers with the new shop list. Health says `searches: postgres` once its 5 second answer expires. | Verified. The import exits 1 and names the failed publication. |
| The chosen printing leaves the card file | The card answers 409 `printing-unavailable` with other printings. The printing route answers 404. | Verified. [1-journey.txt](evidence/1-journey.txt) |
| The shop price changes before the player follows the link | The recheck says what changed and stops | Read: `test/card-trip.test.ts:145`. The suite passed. |
| The request log | No query text, coordinates, place or deck words | Verified on the 58 request lines since the site's last start. [8-request-log.txt](evidence/8-request-log.txt) |

## Findings by player impact

| # | Finding | Player impact | Status | Linear |
| ---: | --- | --- | --- | --- |
| [1](#1-search-says-no-shop-has-a-card-when-a-shop-has-sent-no-stock) | Search says no shop has a card when a shop has sent no stock | High | Verified | LCB-357 |
| [2](#2-a-missed-stock-delivery-reaches-no-person) | A missed stock delivery reaches no person | High once real stock starts | Read | LCB-369 |
| [3](#3-after-an-import-that-needs-a-full-build-search-stays-on-postgres-until-someone-publishes) | After an import that needs a full build, search stays on Postgres until someone publishes | Medium | Verified | LCB-361 |
| [4](#4-the-shop-list-has-no-time-limit-and-five-routes-answer-a-bare-500) | The shop list has no time limit, and five routes answer a bare 500 | Medium | Verified | LCB-358 |
| [5](#5-a-stock-line-on-a-printing-that-is-not-shown-is-counted-as-written) | A stock line on a printing that is not shown is counted as written | Low | Verified | LCB-359 |
| [6](#6-a-foil-market-price-filter-matches-a-printing-with-no-foil-finish) | A foil market price filter matches a printing with no foil finish | Low | Verified | LCB-360 |
| [7](#7-the-player-guide-and-the-web-app-send-a-busy-deck-link-again-by-themselves) | The player guide and the web app send a busy deck link again by themselves | Medium | Read, and reproduced in the web app by another agent | LCB-363 |
| [8](#8-a-shop-price-from-made-up-stock-has-no-marker-in-search) | A shop price from made-up stock has no marker in search | Low | Read | LCB-364 |
| [9](#9-ci-can-pass-without-running-the-daemon-tests) | CI can pass without running the daemon tests | None direct | Read | LCB-335 |
| [10](#10-guides-and-decision-records-that-state-the-wrong-thing) | Guides and decision records that state the wrong thing | None direct | Read | LCB-365 |
| [11](#11-health-answers-200-while-search-is-degraded-or-down) | Health answers 200 while search is degraded or down | None direct | Verified | LCB-369 |
| [12](#12-two-verification-recipes-can-reach-real-services) | Two verification recipes can reach real services | None direct | Read | LCB-366, LCB-367 |
| [13](#13-one-card-pool-test-failed-once-and-passed-on-rerun) | One card pool test failed once and passed on rerun | None direct | Verified | LCB-362 |
| [14](#14-rules-with-no-test-behind-them) | Rules with no test behind them | None direct | Read | LCB-368 for one |
| [15](#15-smaller-items-that-still-need-a-run) | Smaller items that still need a run | Low | Read or inferred | Not filed |

Finding 7 was raised from Low to Medium after its first writing, when the web app's resend was confirmed. The numbers stay as they are because the Linear issues cite them.

The commands below assume a verification copy. Start one as the [verification skill](../../.agents/skills/verify-localcardboard/SKILL.md) describes, then set:

```sh
V=src/tools/lcb-verify.sh
BASE=http://127.0.0.1:3100   # the address `$V web prod` prints
```

### 1. Search says no shop has a card when a shop has sent no stock

**Impact.** A player near one shop searches for a card and reads that no shop has it. The shop may have it. It has sent no stock yet. The player gives up on a shop that never answered.

**Evidence, verified.** Search gives the same reply in three different situations. The card route and the shop list tell them apart. Replies are in [search-coverage.txt](evidence/search-coverage.txt).

| Situation in the search area | `GET /api/search` | Card `coverage` | Shop list |
| --- | --- | --- | --- |
| No shop | `total: 0, leftOut: 2` | `no-shops`, 0 counted | empty |
| One shop, no stock arrival | `total: 0, leftOut: 2` | `unknown`, 1 counted, 0 with arrivals | `noStockYet: true` |
| One shop, an accepted empty delivery | `total: 0, leftOut: 2` | `all-reported`, 1 counted, 1 with arrivals | `noStockYet: false` |

- The standard says "Distinguish no shops, no report, incomplete checking, no reported copies and unknown quantity" and "Never infer an unavailable shop has zero copies" (`docs/engineering/STANDARD.md:28`).
- The player guide prescribes the sentence: "Four more cards match, but no shop in your search area has them in stock" (`docs/api/README.md:193`).
- The web app prints it for any `leftOut` above zero (web app `src/components/search-results.tsx:143-151` at `a95364c9`).
- The search command prints "more no shop has" and "not in stock" (`src/db/search/command.ts:46,83`).
- `leftOut` counts groups with no matching in-stock line (`src/db/search/engine.ts:432,467-469`). The search reply has no coverage field (`src/lib/contract.ts:394-408`).

**Check.** On a copy, pick a shop and a 0.1 mile area that holds only that shop.

```sh
NEAR='place=35.960486,-95.976551&miles=0.1'   # brick-and-board-glenpool
KEY=4457ed35-7c10-48c8-9776-456485fdf070      # Lightning Bolt
$V sql lines "DELETE FROM stock_line WHERE shop_id=(SELECT id FROM shop WHERE slug='brick-and-board-glenpool')"
$V sql arrival "DELETE FROM stock_arrival WHERE shop_id=(SELECT id FROM shop WHERE slug='brick-and-board-glenpool')"
$V daemon snapshot --stock-only
curl -qsS "$BASE/api/search?q=lightning+bolt&$NEAR" | jq '{total, leftOut}'
curl -qsS "$BASE/api/cards/$KEY?$NEAR" | jq .coverage
curl -qsS "$BASE/api/shops?$NEAR" | jq '.shops[].noStockYet'
```

Then import an empty stock file for the shop and repeat the three reads. Search does not change. Coverage moves from `unknown` to `all-reported`.

**Follow-up.** Give the search reply the same `coverage` the card route has, from one shared reader, on both search readers. It must cover the partial case, where some counted shops have sent stock and some have not. Change the sentence in the player guide and the search command so `unknown` reads as "no stock reported yet". This changes a player reply, so the web app needs a matching change.

**Decided.** Ronny chose both steps. Change the wording to "no matching copies reported" now. Add `coverage` to both search readers, consistent with the card route, for no shops, no reports, partial reporting and all shops reporting. Ship the web change with the API change.

### 2. A missed stock delivery reaches no person

**Impact.** A shop's file does not arrive. Yesterday's shop prices and quantities stay in every answer, and the offer recheck passes against the same old lines. A player can make a wasted trip. Health stays green. This matters from the day a real shop sends stock.

**Evidence, read.**

- The box check detects a missed day and records an alert and a recovery in a file (`deploy/check/check-stock.ts:45-80,113-136`). Nothing sends that alert to a person. The server guide says "There is no external alert destination" (`docs/agents/server.md:137`).
- A missed delivery creates no new revision, so nothing changes in search or health (`src/lib/health/postgres.ts:14`, `src/lib/health/daemon.ts:20-23`).
- The architecture guide lists "Uptime monitoring and import-failure alerts (M7)" as open before launch (`docs/architecture.md:153`).
- A stock arrival's time is the file's modified time, and a plain copy gets a new one (`docs/adr/0163-a-stock-arrivals-time-is-its-files-modified-time.md:13`). The standard says "A retrieval timestamp cannot prove inventory freshness" (`docs/engineering/STANDARD.md:28`).

**Check.** Not run. The [missed delivery rehearsal](../agents/server.md#rehearse-a-missed-stock-delivery) proves detection inside the box. It cannot prove that a person is told.

**Follow-up.** Before the first pilot shop sends real stock, prove that a missed-delivery alert arrives. LCB-369.

**Decided.** Alerts for a missed stock delivery go to Ronny directly at first. Delivery is verified and escalation is set before the first pilot shop goes live. The channel and the escalation contact are still open.

### 3. After an import that needs a full build, search stays on Postgres until someone publishes

**Impact.** An import that changes cards, tags or market prices asks for a full build. The automatic publisher holds a full build by default, so every search and suggestion skips the daemon until an operator runs `searchd:publish`. Answers stay correct and get slower. A stock import that lands in the meantime commits, then cannot publish. With `LCB_SEARCH_FALLBACK=off`, search answers 503 instead of falling back. An import that changes nothing asks for nothing.

**Evidence, verified.** [7-pending-full-build.txt](evidence/7-pending-full-build.txt) and [6-timing.txt](evidence/6-timing.txt).

```sh
$V sql bump 'UPDATE search_publication SET revision = revision + 1, full_revision = revision + 1'
curl -qsS "$BASE/api/health"       # wait 5 s first; health keeps its answer that long
# 200 {"ok":false,"searches":"postgres",...{"name":"daemon","status":"stale"}}
$V run stock -- npm run -s import:stock -- <shop slug> <stock file>
# exit 1: "database changes committed. Search publication failed: full build held. Run searchd:publish in a quiet window"
```

- A broad first page (`cmc>=0 unique:prints include:unstocked`, 100,141 matches) took about 10 ms from the daemon and about 250 ms from Postgres. Seven requests each on a shared machine. Indicative only.
- The publisher refuses a full build unless `LCB_SEARCH_FULL_BUILD=allow` is set (`src/db/publish-search.ts:131-133,186`). A stock refresh needs the full build to be published first (`src/db/publish-search.ts:130`).
- Each read gives up on the daemon while a publication is pending (`src/db/search/daemon-client.ts:56-57,240`).
- The guide says so: "Nothing schedules it" ([database guide](../agents/database.md#refresh-search-after-an-import)). The hold is on purpose, since a full build is heavy.
- A night where only the market price date changes also asks for a full build (`src/lib/mtgjson/import.ts:98`, test "requests a full build when only the market price date changes"). The snapshot reads prices, never their dates (`src/db/search/closed-sql.ts:133-135`). That build changes nothing a player sees. Read, not run.

**Follow-up.** Stop asking for a full build when only the price date changes.

**Decided.** Schedule `searchd:publish` in a quiet window after the nightly imports. It runs even when an import committed its changes and exited 1 because the full build was held. The daytime hold stays.

### 4. The shop list has no time limit, and five routes answer a bare 500

**Impact.** When Postgres stalls, a player who opens the shop list waits with no answer. When the site cannot open its database, the card, printing, shop list, shop link and deck routes answer 500 with an empty body. The client gets no refusal to read, so it has no retry advice to show. Search and suggestions answer `unavailable` in the same situation.

**Evidence, verified.** With `shop`, `stock_line` and `stock_arrival` locked in another session, and the lock confirmed before the first request ([3-postgres-stalls.txt](evidence/3-postgres-stalls.txt)):

| Route | Reply |
| --- | --- |
| `GET /api/search` | 200 in 14 ms, from the daemon |
| `GET /api/cards/{cardKey}` | 503 `timed-out` in 1.0 s |
| `GET /api/go` | 503 `timed-out` in 1.0 s |
| `GET /api/shops` | No bytes in 8 s. The lock was still held when the client gave up. |

With the site pointed at a database that does not exist ([4-database-unreachable.txt](evidence/4-database-unreachable.txt)):

| Route | Reply |
| --- | --- |
| Search, suggestions | 503 `unavailable`, JSON |
| Cards, printings, shops, shop link, deck | 500, 0 bytes |
| Health | 503 |

Postgres itself stayed up for that run, so it shows a refused connection. A stopped server was not tried.

- The shop list runs its read with no deadline and no statement timeout (`src/db/shops-endpoint.ts:31-35`, `src/db/client.ts:39-48`).
- The card route turns only a timeout into a refusal (`src/db/card-endpoint.ts:140-142`). Search maps a refused connection to `unavailable` (`src/app/api/daemon-failure.ts:7-17,23-33`).
- The contract has no 500 row (`docs/api/README.md:44-48,70-72`).

**Check.**

```sh
DB=$($V doctor | sed -n 's/^database   \([^ ]*\).*/\1/p')
psql -d "$DB" -Xqc "BEGIN; LOCK TABLE shop, stock_line, stock_arrival IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(14); COMMIT" &
until [ "$(psql -d "$DB" -XAtc "SELECT count(*) FROM pg_locks l JOIN pg_class c ON c.oid=l.relation WHERE l.mode='AccessExclusiveLock' AND l.granted AND c.relname IN ('shop','stock_line','stock_arrival')")" = 3 ]; do :; done
curl -qsS -m 8 -o /dev/null -w '%{http_code} %{time_total}\n' "$BASE/api/shops"
```

**Follow-up.** Read the shop list under a deadline like every other route. Answer `unavailable` on the five routes when the database cannot be reached. Add both to the contract's refusal table.

### 5. A stock line on a printing that is not shown is counted as written

**Impact.** A shop has the copy and no player ever sees it. The import reports the line as written, so neither the shop nor the operator learns it is hidden. It needs the card file to drop or flag a printing that a shop still lists.

**Evidence, verified.** After `UPDATE card_printing SET missing_since = current_date` for one printing, a stock file with that printing printed "1 of 1 stock lines written". The row is stored `in_stock` on a missing printing ([9-stock-line-not-shown.txt](evidence/9-stock-line-not-shown.txt)).

- The writer refuses only a printing with no row at all (`src/db/stock.ts:120-122`). Every reader keeps only shown printings (`src/db/stock.ts:355`, `src/db/shown-printings.ts:6`).
- A printing hidden for a content warning behaves the same. That hiding is on purpose (decision 49). The silence is not.

**Follow-up.** Count the stock lines on printings that are not shown and print the count in the import report.

### 6. A foil market price filter matches a printing with no foil finish

**Impact.** A player filters by foil market price and gets a printing that no longer comes in foil. The shop price is not affected. Today's card file has no such printing, so this waits for a finish to be removed.

**Evidence, verified on both readers.** After removing `foil` from one printing's finishes, the card route lists only its etched and nonfoil market prices. `usdfoil=20.28 unique:prints include:unstocked` still returns the printing from the daemon after a full snapshot, and from Postgres ([5-foil-market-price.txt](evidence/5-foil-market-price.txt)).

- The price import keeps earlier rows (`src/db/prices.ts:56,94,112,127`). Card details check current finishes on read (`src/db/prices.ts:267-274`). The filter does not (`src/db/search/copy-words.ts:82-92`, `src/db/prices.ts:187-195,216-223`, `src/db/search/closed-sql.ts:134`).

**Follow-up.** Apply the current finish list where the filter reads market prices: both comparison paths in SQL and the snapshot export. Keep the stored row.

### 7. The player guide and the web app send a busy deck link again by themselves

**Impact.** A `busy` reply to a deck check makes the web app send the same Moxfield link again without the player asking. That can spend a second read of the player's deck from Moxfield. The standard forbids it.

**Evidence.**

- Read: the standard says "Never automate a deck-link submission" and "Send a deck only on explicit submission from the browser" (`docs/engineering/STANDARD.md:27,30`).
- Read: the player guide sends `busy` on the deck route to "Wait and resend once" (`docs/api/README.md:69-70,79-84` at the base).
- Read: PR #1024 merged as `22f9500a` during the audit. It caps each request at one automatic extra attempt and forbids resending a POST after a dropped connection. It still tells clients to resend after a short `busy` wait, and it names no exception for a deck link (line 81 of the player guide at `22f9500a`).
- Read: `busy` can come before the Moxfield read or after it (`test/deck-endpoint.test.ts:1059,1076`).
- Read: the web app's request helper waits and resends once after any refusal that asks for five seconds or less (web app `src/lib/api/request.ts:150-156` at `a95364c9`). The deck check goes through it with no exception for a link (web app `src/lib/api/routes.ts:88-93`).
- Reproduced by another agent, not rerun by this audit: at web `a95364c` and `0746572`, one call to `checkDeck` with a placeholder link and a mocked `busy` reply asking for one second produced two identical POSTs. A simulated dropped connection produced one. No outside request and no real link was involved.

An earlier version of this finding said no evidence was found that the web app resends a link. That was wrong. The audit had read only the web app's search results code.

**Follow-up.** LCB-363. The player guide, the example client and the web client each need the rule, and the web client needs a regression test.

**Decided.** A Moxfield deck link is never resent automatically. It needs another explicit player action. For a pasted list, the first explicit submission permits one automatic retry after a short `busy`. Neither POST is retried after a lost reply.

### 8. A shop price from made-up stock has no marker in search

**Impact.** Low. The web app already labels every made-up shop in search results. It reads `madeUpStock` from the shop list (web app `src/components/search-results.tsx:70,125-127` at `a95364c9`). The search and deck commands print shop prices with no label at all (`src/db/search/command.ts:82-90`, `src/lib/deck/command.ts:168-173`), so an agent or operator reading their output cannot tell made-up prices from real ones.

**Evidence, read.** The standard says "Label test inventory everywhere" (`docs/engineering/STANDARD.md:28`). The contract leaves the marker off a search price on purpose: "A search result's shop price has no marker of its own" (`docs/api/README.md:259`), and `test/contract.test.ts:254-268` asserts it. Decision 162 chose to keep per-shop marks out of search.

**Follow-up.** Label made-up stock in the two commands, LCB-364. Leave the search reply alone unless one shop ever holds both kinds of stock.

### 9. CI can pass without running the daemon tests

**Impact.** A change to how an import publishes search can merge without the tests that compare the daemon with Postgres.

**Evidence, read.** The daemon build step runs only for selected paths and is `continue-on-error` (`.github/workflows/ci.yml:284-322`). The test step does not set `LCB_SEARCH_DAEMON_TESTS=required`, so the daemon tests skip when the binary is missing (`test/search-daemon-fixture.ts:52-79`). The workflow comments say the step blocks "after two clean weeks", written December 7 and 10. The path filter leaves out `src/imports/command.ts`, which runs the publication step (`src/imports/command.ts:74-96`).

Locally the full suite passed with the flag set: 2,775 of 2,775, none skipped.

**Follow-up.** Evidence added to LCB-335, which already tracks the skipped daemon checks.

### 10. Guides and decision records that state the wrong thing

**Impact.** None for players. An agent following these lines rejects a valid reply or follows the wrong record. `npm run check:guides` passes on all of them, because each link resolves.

**Evidence, read.**

| Statement | What is true |
| --- | --- |
| `docs/api/cards.md:33` says a result's shop price covers only its pictured printing | With `unique:art`, the price can belong to another card that shares the art. `docs/api/cards.md:111` says so and `test/card-offer.test.ts:233` asserts it. The recheck narrows to one card. |
| `docs/architecture.md:154` cites decisions 52 and 95 for Drizzle 1.0 and TypeScript 7 | Decision 52 is about lookup columns. Decision 95 is about Oxlint. |
| `docs/agents/journeys.md:15` says the default printing is the one an unfiltered search pictures | `test/card-default-printing.test.ts:205-218` opens a stocked printing that a plain search leaves out as an extra. |
| The verify skill says "not answering on <socket> means Postgres answered" (`SKILL.md:66`) | With `LCB_SEARCH_FALLBACK=off` the request failed (`src/tools/lcb-verify.sh:674`). |
| The verify skill lists the imports among commands that call Scryfall or MTGJSON (`SKILL.md:77`) | `import:shops` and `import:stock` read local files. |
| `features/search-daemon.md:31,36` uses the dev site and `curl -s`, and expects `{"mode":"name"` first | The skill says to use the production site and `curl -q`. The reply starts `{"ok":true,"mode":"name"`. |
| `features/README.md:23` asks recipe authors to cover every player entry point | No recipe covers `POST /api/places`. |
| Decision 152 sets a five-minute hard stop for the required CI check | The job's limit is ten minutes (`.github/workflows/ci.yml:137`). |
| The decision index says "Gaps reflect the original numbering" (`docs/adr/README.md:3`) | 79 records were removed. The file that mapped them was deleted in `4760ef04`. [The table](https://github.com/Local-Cardboard/localcardboard-api/blob/e60d604a38175f341ba31124a908c92e89071efb/docs/audit/decision-classification.md#numbers-that-are-no-longer-in-docsadr) restores the map. |
| Nine index rows link a test that does not hold the rule | Records 27, 30, 35, 43, 55, 58, 124, 125 and 127. Each record's block in the [table](https://github.com/Local-Cardboard/localcardboard-api/blob/e60d604a38175f341ba31124a908c92e89071efb/docs/audit/decision-classification.md) names the test that does, or says none exists. |
| Decision 1 names only one route and gives a reason that decision 159 weakened | The table quotes the lines. |

Decision 4 says the site will serve its own copies of card symbols. Nothing in the backend does. Whether the web app does was not checked.

**Follow-up.** One docs issue, LCB-365.

### 11. Health answers 200 while search is degraded or down

**Impact.** None direct. An uptime check that reads only the status code would miss slow search, and with the fallback off it would miss a search outage.

**Evidence.** Verified: with a publication pending and Postgres answering, health answered HTTP 200 with `ok: false` and `searches: postgres` ([7-pending-full-build.txt](evidence/7-pending-full-build.txt)). Read: `test/health.test.ts:200-225` asserts 200 with `searches: "unavailable"` when the fallback is off. The status code turns 503 only when Postgres fails (`src/lib/health/index.ts:85-87,97-110`).

**Follow-up.** LCB-369, with finding 2.

**Decided.** The monitor reads the health body, `ok` and `searches`, as well as the status code. It is set up with the missed-delivery alert (finding 2).

### 12. Two verification recipes can reach real services

**Impact.** None for players today. Neither thing happened during the audit. They are two separate hazards.

**Evidence, read.**

- **A visit counted on the shared site.** The example client accepts any loopback host, then follows the shop link once (`docs/api/card-trip.ts:61-64,185-203`). The shared development site is also on loopback, at port 3000, and agents must never drive it (`docs/agents/local-dev.md:39,70`). LCB-366.
- **A deck link in npm's logs.** The deck recipe says to run `npm run deck -- --link <Moxfield deck link>` (`.agents/skills/verify-localcardboard/features/deck.md:28`). The same file warns that npm keeps arguments (line 63). Agents send Moxfield no requests (`docs/agents/data-sources.md:33`). LCB-367.

### 13. One card pool test failed once and passed on rerun

**Impact.** None for players. A red local run that says nothing about the change.

**Evidence, verified.** The first full run failed 1 of 2,775: `test/pools.test.ts`, "lets a card burst through after a short pause and frees abandoned places", expected `ok: true` and got `busy`. The machine's load average was about 8. The file alone then passed five times in a row. The full suite passed with the same seed, `1797361097279`, at a load average near 7.6. The same seed passing argues against test order. Load is the likely cause. Neither was isolated by experiment.

**Follow-up.** LCB-362, to find the cause.

### 14. Rules with no test behind them

**Impact.** None direct. Each rule holds today. Nothing fails when a change breaks it.

**Evidence, read, each confirmed by a search of the tests.**

| Rule | Record | Gap | Filed |
| --- | --- | --- | --- |
| A change to how Scryfall requests are paced must raise the client version | 36 | `test/version-bump.ts:5-14` does not match `scryfall-pace.ts` or `scryfall-transport.ts`, so the check passes when either changes | LCB-368 |
| Imports run under a memory cap | 35, 43 | No test mentions `max-old-space-size` | No |
| Moxfield requests are spaced across processes | 125 | No test runs two processes or two gates to show the spacing | No |
| A CI failure alert lands in Triage | 150 | `test/ci-failure-alert.test.ts` does not assert the state | No |
| A search stops at 5 seconds | 71 | The time-limit test uses a 0 ms limit. No test pins the 5 s value. | No |

**Follow-up.** The version check is a check that passes while the thing it checks is broken, so it has an issue. The other four are missing tests. They are listed here and in the [table](https://github.com/Local-Cardboard/localcardboard-api/blob/e60d604a38175f341ba31124a908c92e89071efb/docs/audit/decision-classification.md), which carries a gap note for 36 enforced records in all.

### 15. Smaller items that still need a run

None of these has an issue. Only the deep page row was measured.

| Item | Why it may matter | First check |
| --- | --- | --- |
| Moxfield pacing statements have no time limit (`src/lib/moxfield/pace.ts:24-46`, `src/lib/moxfield/gate.ts:149,170`) | A stalled Postgres holds one deck check until the player leaves | Hold `moxfield_pace` `FOR UPDATE` in a second session and call the reader with a loopback stand-in |
| `db:migrate` can rebuild the card name index without a search revision (`src/db/migrate.ts:59-73`) | The daemon and Postgres could suggest different names until the next full build | Set `index_version = 0`, run `db:migrate`, compare `full_revision` with `published_revision` |
| The daemon's refusal text is logged as sent (`src/db/search/daemon-client.ts:206,255-261`) | A player's pattern could reach the log. No such input was found. | Stub a refusal that quotes a pattern and read the warning |
| A failed import loses its reason when logging the failure also fails (`src/db/import-run.ts:176-187`) | The operator sees only a connection error | Make the second session reject and read the message |
| SQL and the daemon can break a tie between printings differently (`src/db/search/representative.ts:81-92`) | A different picture after a switch to Postgres | Compare both readers on two printings with the same collector number |
| The daemon reader trusts shop and price pairs (`src/db/search/daemon-search.ts:723-732`) | A shop with no price field. The Rust writer always sends pairs today. | Truncate a row in the daemon stand-in |
| The deck check loops over up to 20,000 stock lines per shop set (`src/lib/deck/cover.ts:84-119`) | One large deck could hold Node's thread | Time a 250-card deck against the made-up stock |
| Suggestions have no admission line before the two-connection pool | A burst queues until the deadline | Send 50 concurrent suggestions and read the wait |
| Deep search pages | Measured small: 20 to 24 ms on the daemon and about 380 ms on Postgres for the last page of 100,141 matches ([6-timing.txt](evidence/6-timing.txt)). Seven requests on a shared machine. | Repeat as a controlled benchmark before acting |
| Fallback filters without an index, and backreference patterns | Bounded only by the statement timeout | `EXPLAIN (ANALYZE, BUFFERS)` on the slowest fallback filters |
| Trigram indexes on `card_name` that no query may use | Write cost on every card import | `pg_stat_user_indexes` after a day of searches |
| Imports download to the system temp folder (`src/lib/http-client/index.ts:335`) | On the box `/tmp` is memory and counts against 4 GB | Read peak memory during `import:scryfall` in the box |
| `TEST_DATABASE=pglite` is ignored when `DATABASE_URL` is exported (`test/test-database.ts:79-83`) | A run that claims PGlite coverage used Postgres | `env -u DATABASE_URL TEST_DATABASE=pglite npm test` |
| A restore rehearsal exists. A release rollback rehearsal does not. | The standard asks that old clients keep working through rollback | Return to the previous release in the box after a migration |
| The 4 GB memory budget was last rehearsed on December 11 | The API heap, a stock import and a full build have not been measured together since | Read the cgroup peak in the box during a mixed load with an import |

## Decision records

The [decision table](https://github.com/Local-Cardboard/localcardboard-api/blob/e60d604a38175f341ba31124a908c92e89071efb/docs/audit/decision-classification.md) has one row and one detail block for every record. Each block gives the rule, the reason the record gives for it, what holds it, the evidence and any gap.

| Class | Records |
| --- | ---: |
| Enforced by architecture, types or tests | 64, of which 36 have a stated gap |
| Active without enforcement | 5: decisions 3, 6, 150, 152 and 158 |
| Retained for historical context | 0 |
| Superseded | 2: decisions 138 and 154, both replaced by decision 160 |

The numbers run to 170. 71 records are present. 79 were removed and 20 were never filed.

- **No record is only history.** Every record still states a rule in force or was replaced. Decision 3 (one server in Dallas) is a plan that still guides the work, with nothing deployed to check it.
- **Prior rationale is preserved.** Every removed record is still in git. The December 1 inventory that mapped 57 of them was deleted in `4760ef04`. The table restores that map and adds the 22 removed since. Eleven rows name a destination that no longer exists: six files and two guide sections. The table marks each one.
- **Historical coverage check.** `node docs/audit/decisions.mjs --check` checked for missing or duplicate records in the table, unaccounted numbers from 1 to 170, git history for never-filed numbers and broken evidence references. It checked 354 evidence files and 181 test titles.
- **Two exceptions.** Decision 5 (credit MTGJSON and TCGplayer for prices) is held by a test in the web app, `test/pages.test.tsx:307` at `a95364c9`. Nothing in this repository checks it. Decision 167 (speed targets) is held only during a box rehearsal, where a probe fails when one search misses its target.
- **Uncertainty.** Reviewers read each test. The suite passed as a whole. No test was run alone to prove it fails when its rule is broken.

## Assessment by area

### Ownership

Sound. Each player route has one module that chooses its records, and the API owns prices, stock, matching and allocation as the standard asks. The card and printing routes share one function. Paste and Moxfield feed one deck check. Search and suggestions are the exception: two readers make the same choices, covered next.

### Dependency direction

Sound, with one edge to watch. Of 168 source files and 585 runtime imports, no route reaches a tool or an import command, and there is no runtime cycle. The reviewer counted distinct file pairs. Rows import columns.

| From, to | app | db | lib | imports | tools |
| --- | ---: | ---: | ---: | ---: | ---: |
| app | 2 | 15 | 14 | 0 | 0 |
| db | 0 | 230 | 103 | 0 | 1 |
| lib | 0 | 29 | 96 | 0 | 0 |
| imports | 0 | 3 | 14 | 5 | 0 |
| tools | 0 | 33 | 34 | 0 | 6 |

`db` and `lib` import each other in both directions, as they did on December 11. The one `db` to `tools` edge is new: the publisher calls the snapshot builder (`src/db/publish-search.ts:24,140`). It runs only on the command path.

### Complexity and duplication

The largest cost in the backend is that search is written twice. Filters, grouping, the pictured printing, ordering and suggestion scoring exist in TypeScript with SQL and again in Rust. Decision 159 chose this for speed and keeps Postgres as the reference. Parity tests hold the two together: "searches $text as Postgres does", "suggests for %j as Postgres does" and "answers /api/search as Postgres does" in `test/search-daemon.test.ts`. They passed here with the daemon required. They do not always run in CI (finding 9), and finding 6 is a case both readers got wrong the same way.

Both Knip runs are clean. No dead implementation was found, and every setting in `.env.example` has a reader. The longest functions are the two fuzzy scorers, 331 lines in TypeScript and 430 in Rust, which must match each other.

### Database and import correctness

Sound. Every import path saves in one transaction, records a revision with the save and converges when run again. A refused stock file changes nothing. Withdrawal is per source, so an empty `import-stock` file leaves `made-up` lines alone (decision 142, verified). A failed publication after a commit is reported, and the next read falls back. Findings 3 and 5 are the gaps.

### Reliability and recovery

Mostly sound. Search, suggestions, cards, the deck check and the shop link each run under a deadline and name a refusal. The shop list does not (finding 4). The publication fix for the December hidden-shop bug holds: all four routes agreed immediately after every listing change tried. Restore is rehearsed. Rollback of a release is not (finding 15).

### Performance and resource use

No player-facing regression was found. The daemon answered a broad search in about 10 ms on the copy. Postgres took about 250 ms for the same page. The limits are in code and mostly tested: seven named pools, 11 connections by default, per-route deadlines. The 4 GB budget rests on a December 11 rehearsal that did not include everything running today. No command stores a benchmark baseline, and `bench:suggest` exits 0 when it misses its target. Timings in this report are a few requests on a shared machine. Treat them as indicative.

### Verification

Strong for behavior, weaker for conditions. 2,775 tests cover the contract, the journey and both search readers, and the verification tool makes a disposable copy in minutes. The gaps are that CI may skip the daemon tests (finding 9), five rules have no test (finding 14) and one test failed once without a known cause (finding 13). `npm run audit:tests` marks 9 test files to trim and 6 to review out of 145.

### Operations

Not ready for a real shop yet, and the guides say so. Scheduled imports, alerts, uptime monitoring, backups and the tunnel exist as box rehearsals or plans. Findings 2, 3 and 11 are the parts a player would feel. PostGIS is 3.7.0 on this machine, while decision 18 and CI pin 3.6. Nothing failed because of it.

### Agent instructions

Usable, with stale lines. An agent can follow `AGENTS.md` to the right guide for each task, and the guide check keeps links and decision references valid. Finding 10 lists lines that pass the check and still say the wrong thing. Finding 12 lists two recipes that are unsafe as written. The standard's shared commands (`setup`, `doctor`, `check`, `verify`, `test:integration`, `perf`) are not in `package.json` yet. That work is tracked outside this audit.

## December 11 review follow-through

The [December 11 review](../backend-review.md) made seven recommendations at `7c3388b`.

| Recommendation | State | Evidence |
| --- | --- | --- |
| Search | Done | Real comparisons now open offers and check the endpoint (`test/search-daemon.test.ts:549,558,594-606,794`) |
| Card data | Done | One face and image reader feeds the card page and the development tool (`src/db/card-details.ts:111-124`) |
| Shops and stock | Done | `cardStockRows` serves the chosen printing (`src/db/card-page.ts:116`). `cardStock` itself still has only test callers. |
| Search area | Done | One URL reader for search, shops and both card routes (`src/lib/search-area.ts:3`) |
| Frontend contract | Done | Generated types, an example client, refusal rules and decimal dollars (`test/contract.test.ts:32`) |
| Events | Open | Oinkers Island events at a second address still have no venue field (`data/shops.json:557-646`). The architecture guide lists it as an open question. |
| Imports and operations | Partly done | Lock, atomic save, revision and log are together (`src/db/import-run.ts:122-139`). Scheduling and alerts are launch work. |

## Ronny's decisions

Ronny decided these on December 15, 2026. An agent in another T3 thread relayed them, and Ronny then asked for them to be recorded here and in Linear. He approved each recommendation.

| # | Question | Decision | Options not taken |
| ---: | --- | --- | --- |
| 1 | Search wording when a shop has sent no stock (finding 1, LCB-357) | Change the wording to "no matching copies reported" now. Add `coverage` to both search readers, consistent with the card route, for no shops, no reports, partial reporting and all shops reporting. Coordinate the web change with the API change. | Changing only the sentence |
| 2 | Publishing after nightly imports (finding 3, LCB-361) | Schedule `searchd:publish` in a quiet window after the nightly imports, including when an import committed its changes and exited 1 on the hold. Keep the daytime hold. | Letting one scheduled import run its own full build. Keeping the manual step. |
| 3 | Sending a deck check again after `busy` (finding 7, LCB-363) | Never resend a Moxfield deck link automatically. Require another explicit player action. A pasted list may be retried once after a short `busy`, because the first submission was explicit. Neither POST is retried after a lost reply. | One automatic resend for links, with a change to the standard |
| 4 | Who is told when a stock file does not arrive (findings 2 and 11, LCB-369) | Alert Ronny directly at first. Monitor the health body too. Verify delivery and set escalation before the first pilot shop goes live. | None |

Still open under row 4: the alert channel and the escalation contact.

Work that follows from row 3 beyond this repository: the web client resends a busy deck link today and needs a fix with a regression test. The standard needs a sentence on the pasted-list retry. That change was handed to the frontend engineering thread, since the standard changes through the engineering repository.

## Remaining verification gaps

- **No browser journey.** The audit drove the API and the example client. It did not run the web app against this backend. The web app was read at `a95364c9` for how it uses each reply.
- **Nothing on the server.** No box rehearsal ran. Memory under load, the stock timers, restore and rollback are unverified at this revision.
- **No real shop data.** All stock was made-up. Resolving a real feed's identifiers to printings is untested.
- **A stopped Postgres was not tried.** Finding 4 used a locked table and a missing database. Postgres on this machine is shared, so it was not stopped.
- **Decision tests were read, not broken.** No test was mutated to prove it fails.
- **Timings are a few requests on a shared machine.** No number here is a benchmark.
- **Most items in finding 15 were not run.**
- **The search fallback model check was not run.** `bash .agents/skills/verify-search-fallback/check.sh` can download tools, so it was left alone.
- **Reviewer reads were sampled.** The lead ran the strongest claims and checked every decision evidence pointer by script. The lead did not reread every line the reviewers cited in the assessment sections.
- **`main` moved by one commit.** The findings were not rerun at `22f9500a`. That commit changes guide text and one test.

## Repeat the checks

These are the historical commands from the audit checkout. The classification check requires the audit files and the source and test titles as they stood then.

```sh
bun install --frozen-lockfile
npm run typecheck && npm run lint && npm run check:guides
npm run searchd:build && npm run searchd:test
LCB_SEARCH_DAEMON_TESTS=required npm test
node docs/audit/decisions.mjs --check
```

For the journey, follow the [verification skill](../../.agents/skills/verify-localcardboard/SKILL.md) and the [journey guide](../agents/journeys.md) on a fresh copy, then run the check under each finding. Run `$V cleanup` afterward.

Results at the base revision:

| Check | Result |
| --- | --- |
| `npm run typecheck` | Pass, 345 files |
| `npm run lint` | Pass: Oxlint, Oxfmt, Knip and Knip production |
| `npm run check:guides` | Pass |
| `npm run searchd:test` | Pass |
| `LCB_SEARCH_DAEMON_TESTS=required npm test` | 2,775 of 2,775 on the rerun, none skipped. One failure on the first run (finding 13). |
| `npm run audit:tests` | 145 files: 130 keep, 6 review, 9 trim |

## How the audit was done

The lead read the standard, the glossary, the architecture guide, the decision index, the December 11 review, the player guide and the journey guide, then ran the base checks and the journey on a disposable copy.

Seven reviewers read the code in parallel. None ran a suite or changed a file. An eighth then reviewed this report and the table.

| Reviewer | Model | Scope |
| --- | --- | --- |
| Decisions, group 1 | Claude Opus 5.5 | Shops, stock, imports, prices |
| Decisions, group 2 | Claude Opus 5.5 | Search, publication, decks |
| Decisions, group 3 | Claude Opus 5.5 | Catalogue, tags, running the backend |
| Architecture | GPT-6.3 Astra | Ownership, dependency direction, duplication |
| Database and imports | Claude Opus 5.5 | Import correctness and request reliability |
| Performance | Gemini 4 Neon | Limits, memory, speed |
| Operations | GPT-6.3 Astra | Operations, verification gaps, agent instructions |
| Review of this report | GPT-6.3 Astra | Claims, classifications, coverage, wording |

The lead ran the strongest findings on the copy and saved each reply. Four reviewer claims did not survive:

- A reviewer said the tag import never asserts its search revision. It does, at `test/import-tags.test.ts:1234`, `1252` and `1265`.
- A reviewer said nothing tests decision 5's credit. The web app tests it.
- A reviewer said no test covers a waiting import's second look at its file date (decision 85). `test/import-run.test.ts:171` covers it in three cases.
- A reviewer classed decision 167 as not enforced. Its rehearsal probe fails over target, and `test/broad-search.test.ts:67` proves that.

The review of this report also found that the table checker skipped every quoted test title, and that several results marked Verified had no saved reply. The checker now checks and counts the titles. Each Verified result was run again and saved in the evidence folder.

Linear was searched for each finding before filing. Related open issues are LCB-335 (CI and the daemon checks), LCB-337 (a visit counted twice under Bun), LCB-338, LCB-341 and LCB-342 (deck load), LCB-349 (idle connections) and LCB-353 to LCB-355 (places).
