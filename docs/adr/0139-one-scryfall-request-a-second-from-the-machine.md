---
status: accepted
date: Nov 27, 2026
---

# Every request to Scryfall waits for the machine's turn, at most one a second from all its processes together

Every request our code sends to Scryfall, to `scryfall.com`, `scryfall.io` or any host under them (the API, the site and the file hosts, bulk downloads included), goes through `createHttpClient` (`src/lib/http-client/index.ts`), which sends it in a turn from `src/lib/http-client/scryfall-pace.ts`: at most one request a second from every process this account runs on the machine, the imports, the search tools and every agent's runs together. No caller can go faster: the client takes no gap of its own, and only a test's fake network takes another pace. Turns start every 1,100 ms on the machine's monotonic clock. Each is an empty file, `turn-<n>`, in `.cache/localcardboard/scryfall-pace/` under the account's home as its user record names it (not `HOME`), which a process creates only if it isn't there, before it sleeps, so a process asking later sees it. A request goes out in its turn's first 90 ms or not at all, so two are more than 1,010 ms apart; a process that wakes too late takes another turn, holding one more in a row each time, and its request may go out until the last one's window closes. A 429 from Scryfall makes a `pause-<end>` file there, and every process holds its requests until then, a minute at most; the job that got it still waits and stops as decision 46 says. A person or agent asking Scryfall by hand uses `npm run scryfall:get` or `npm run scryfall:search`, which send through the same client. `test/scryfall-fences.test.ts` keeps Scryfall's addresses to the modules that build its requests and the client's fake network and pace to the tests, and lint keeps the global `fetch` and Node's network modules out of the rest of `src`. Player browsers loading card images from Scryfall are outside this decision.

**Why:**

- Ronny, Nov 27, 2026, 7:52 AM CT: "one request per second is a hard limit, we risk getting banned otherwise." (Linear LOC-115.)
- Scryfall's own limits are looser: 10 requests a second for most of the API, 2 for searches, 10 a minute for `/cards/manifest`, and none on `*.scryfall.io` ([`research/scryfall-card-data.md`](../research/scryfall-card-data.md), "5. Rules and etiquette"). But it counts a client by its address, and every agent and tool on the server shares one. Until now each import kept 100 ms between its own API requests and nothing between it and another process, and the search tools shared a stamp file that two processes could read at once, so several runs together could pass even Scryfall's limits.
- The bulk files are unlimited, but each import downloads one or two a night, and a turn costs it at most a second. One rule for every Scryfall host leaves no host to sort into limited and not.
- The monotonic clock is one for every process on the machine, and setting the date never moves it back, so a turn's time means the same to all of them. Turns kept in files of their own, each made at most once, need no lock and leave nothing half-written when a process is killed (decision 125 keeps Moxfield's in Postgres; here the search tools run without a database, and each checkout's tests have their own).
- A turn whose window has closed, or a pause that has ended, is removed by the next process that reads the folder. A process that stalled may make a removed turn's file again, but it never sends in it: a run of turns counts only if its first turn's window is still open once its files are made.

**Considered options:**

- Rejected: one file holding the last request's time, rewritten under a lock file. A process killed while it holds the lock stops every other until someone removes it, and taking over a stale lock safely needs a second lock.
- Rejected: the wall clock. Setting the date back would let a turn come round twice.
- Rejected: Postgres, as Moxfield's pace does (decision 125). Each checkout's tests use their own database, and the search tools need none.
- Rejected: leaving the file hosts out. Their downloads are a few a night, and a person checking the rule would have to know which hosts it skips.

The costs:

- Turns start 1,100 ms apart, so a run sending nonstop gets about 0.9 requests a second, and a single request waits up to 1.1 seconds for its turn.
- A checkout on an older `main` keeps its old gaps and doesn't take part until it is rebased.
- A process another account runs, or a device elsewhere on the same network, isn't counted.
- A pause is a minute at most, though Scryfall may ask for longer: the job that got the 429 stops, and every other process waits a minute.
- `/cards/manifest` allows 10 requests a minute; code that calls it needs a longer wait of its own on top.
