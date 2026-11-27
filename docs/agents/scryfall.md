# Asking Scryfall

Where a session gets a Scryfall fact. Every request is under `AGENTS.md`'s hard rules for Scryfall: one a second from the whole machine, every session and import together, so each waits its turn (decision 139). Ask one thing at a time, and plan a batch of searches before sending it.

- **Its API docs:** the Context7 tools, `/websites/scryfall_api`.
- **Its rules, numbers and dates, and any other API answer:** `npm run scryfall:get -- <address>`, which prints a page of scryfall.com or an answer from its API as Scryfall sent it. Read its usage comment (`src/tools/scryfall-get.ts`) first. scryfall.com refuses WebFetch.
- **What its search answers:** `npm run scryfall:search`. Read its usage comment (`src/tools/scryfall-search.ts`) first.
- **MTGJSON:** curl, sending the app's exact User-Agent, which carries the current version: `npx tsx -e "import('./src/lib/http-client/index.ts').then(m=>console.log(m.userAgent))"` prints it; and an Accept header.
- **Building a search word:** `docs/agents/search-words.md`.
