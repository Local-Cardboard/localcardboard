---
status: accepted
date: Nov 27, 2026
---

# Every request to Scryfall waits for the machine's turn, at most one a second from all its processes together

Every request our code sends to Scryfall, to `scryfall.com`, `scryfall.io` or any host under them (the API, the site and the file hosts, bulk downloads included), goes through `createHttpClient` (`src/lib/http-client/index.ts`), which sends it in a turn from `src/lib/http-client/scryfall-pace.ts`: at most one request a second from every process this account runs on the machine, the imports, the search tools and every agent's runs together. It sends through a transport of its own, `src/lib/http-client/scryfall-transport.ts`, on Node's `http` and `https` modules: one request for each call, on a connection of its own, never sent again by itself as `fetch` sends one after a 421. No caller can go faster: the client takes no gap of its own, and only a test's fake network or stand-in server takes another pace. Turns start every 1,250 ms on the machine's monotonic clock, as Node reads it; under Bun, whose clock counts from the process's start, a request to Scryfall is refused. Each turn is an empty file, `turn-<n>`, in `.cache/localcardboard/scryfall-pace/` under the account's home as its user record names it (not `HOME`), which a process creates only if it isn't there, before it sleeps, so a process asking later sees it. A request goes out in its turn's first 50 ms or not at all, so two calls to the transport are more than 1,200 ms apart; a process that wakes too late takes another turn, holding one more in a row each time, and its request may go out until the last one's window closes. The client follows every redirect itself, not the transport, so each hop that reaches Scryfall, from Scryfall or from another host, takes a turn of its own. A 429 from Scryfall makes a `pause-<end>` file there, and every process holds its requests until then, a minute at most; the job that got it still waits and stops as decision 46 says. A person or agent asking Scryfall by hand uses `npm run scryfall:get` or `npm run scryfall:search`, which send through the same client. No test sends to Scryfall: `vitest.config.ts` sets `REFUSE_SCRYFALL` for every test and each command a test runs, and while it is set the client's real network refuses a Scryfall address at once, before a turn; a test answers through a fake network, or through a stand-in server, its own HTTPS server on this machine that the real transport sends Scryfall's request to (`test/scryfall-transport.test.ts`). `test/scryfall-fences.test.ts` keeps Scryfall's addresses to the modules that build its requests, curl, wget and the name `fetch` in a string out of the code, the client's fake network, stand-in and pace to the tests, the transport and the machine's pace to the client, and `REFUSE_SCRYFALL` to where it is set, read and lifted for a fake; lint keeps the global `fetch` out of the rest of `src` and Node's network modules in the two transports, Moxfield's and Scryfall's, and `test/moxfield-fences.test.ts` the network modules' names. Player browsers loading card images from Scryfall are outside this decision.

**Why:**

- Ronny, Nov 27, 2026, 7:52 AM CT: "one request per second is a hard limit, we risk getting banned otherwise." (Linear LOC-115.)
- Scryfall's own limits are looser: 10 requests a second for most of the API, 2 for searches, 10 a minute for `/cards/manifest`, and none on `*.scryfall.io` ([`research/scryfall-card-data.md`](../research/scryfall-card-data.md), "5. Rules and etiquette"). But it counts a client by its address, and every agent and tool on the server shares one. Until now each import kept 100 ms between its own API requests and nothing between it and another process, and the search tools shared a stamp file that two processes could read at once, so several runs together could pass even Scryfall's limits.
- The bulk files are unlimited, but each import downloads one or two a night, and a turn costs it at most a second and a quarter. One rule for every Scryfall host leaves no host to sort into limited and not.
- Two calls more than 1,200 ms apart leave 200 ms over the rule for what comes after the call: a request goes out once its connection is open, tens of milliseconds later (a first connection took up to 68 ms to a local server on this machine under load, Nov 27, 2026), and the system may stop a process between the check and the call. An adversarial review of a first version, with 10 ms to spare, found arrivals 958 to 994 ms apart.
- The monotonic clock is one for every process on the machine, and setting the date never moves it back, so a turn's time means the same to all of them. Turns kept in files of their own, each made at most once, need no lock and leave nothing half-written when a process is killed (decision 125 keeps Moxfield's in Postgres; here the search tools run without a database, and each checkout's tests have their own).
- A turn whose window has closed, or a pause that has ended, is removed by the next process that reads the folder; a turn not yet closed is never removed, however far ahead. A process that stalled may make a removed turn's file again, but it never sends in it: a run of turns counts only if its first turn's window is still open once its files are made.
- `fetch` sends a request again by itself after a 421, on a new connection, and its caller sees one call: two requests to Scryfall in one turn (Node 24.22.1 and its undici 7.30.1, Nov 27, 2026: one call to a local server that answers 421, two requests received; decision 124 found the same). Node's `http` and `https` modules send each request they are given once, and `agent: false` gives each a connection that no other request shares.
- Until then, a test that forgot its fake network sent to Scryfall itself. The refusal comes before the turn, so such a test fails at once and takes none of the machine's turns, and a command a test runs inherits it with its environment.
- `fetch` would follow a redirect at once: a second request to Scryfall in the same turn, or, when another host sends a request there, one with no turn at all. Scryfall redirects `format=image` and `format=file` requests to its file hosts, and `http://` to `https://`.

**Considered options:**

- Rejected: one file holding the last request's time, rewritten under a lock file. A process killed while it holds the lock stops every other until someone removes it, and taking over a stale lock safely needs a second lock.
- Rejected: the wall clock. Setting the date back would let a turn come round twice.
- Rejected: Postgres, as Moxfield's pace does (decision 125). Each checkout's tests use their own database, and the search tools need none.
- Rejected: one transport for every host, MTGJSON's too. Only Scryfall's hosts have the one-a-second rule, and MTGJSON's downloads would go from `fetch`'s decoding to none.
- Rejected: refusing in the transport itself. The client would take the machine's turn first, then retry the refusal three times as a network error.
- Rejected: leaving the file hosts out. Their downloads are a few a night, and a person checking the rule would have to know which hosts it skips.

The costs:

- Turns start 1,250 ms apart, so a run sending nonstop gets 0.8 requests a second, and a single request waits up to 1.25 seconds for its turn.
- What leaves the machine after the call is the network's: a request held back more than 200 ms on its way can still reach Scryfall closer to the next.
- A process that has passed its last check when another records a pause still sends that once; every later request waits.
- The fences read what code writes: an address put together from pieces, or a program other than curl or wget run with one, gets past them, and only a reviewer would see it.
- A checkout on an older `main` keeps its old gaps and doesn't take part until it is rebased.
- A process another account runs, or a device elsewhere on the same network, isn't counted.
- A pause is a minute at most, though Scryfall may ask for longer: the job that got the 429 stops, and every other process waits a minute.
- `/cards/manifest` allows 10 requests a minute; code that calls it needs a longer wait of its own on top.
- The transport asks for no encoding (`Accept-Encoding: identity`) and decodes none, so Scryfall's API answers come uncompressed. An answer in an encoding it didn't ask for keeps its status and headers, so a 429 still holds every process, and its body fails when read. Each request opens a connection, and a TLS session, of its own.
- MTGJSON and every other host still go through `fetch`, which sends a request again after a 421.
- A test can lift the refusal, as two do with the pace and the transport stubbed; `test/scryfall-fences.test.ts` lists where `REFUSE_SCRYFALL` may be named, and a reviewer judges a new one.

**Changes:**

- Nov 27, 2026 (Linear LOC-172 and LOC-171): Scryfall's requests go through a transport of their own on Node's `http` and `https` modules, as `fetch` sent a request again after a 421, a second one in the same turn; and no test sends to Scryfall, as `REFUSE_SCRYFALL` makes the real network refuse it under Vitest. Version 0.5.4 (decision 36).
