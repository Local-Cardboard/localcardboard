# Asking Scryfall

Where a session gets a Scryfall fact. Every request is paced across the whole machine. Sessions and imports share one turn at most each second (decision 139). Ask one thing at a time, and plan a batch of searches before sending it.

- **Its API docs:** the Context7 tools, `/websites/scryfall_api`.
- **Its rules, numbers and dates, and any other API answer:** `npm run scryfall:get -- <address>`, which prints a page of scryfall.com or an answer from its API as Scryfall sent it. Read its usage comment (`src/tools/scryfall-get.ts`) first. scryfall.com refuses WebFetch.
- **What its search answers:** `npm run scryfall:search`. Read its usage comment (`src/tools/scryfall-search.ts`) first.
- For MTGJSON requests, use the [shared HTTP client](data-sources.md).
- **Building a search word:** `docs/agents/search-words.md`.
