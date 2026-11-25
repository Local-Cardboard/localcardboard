# Asking Scryfall

Where a session gets a Scryfall fact. Every request is under `AGENTS.md`'s hard rule for Scryfall and MTGJSON requests.

- **Its API docs:** the Context7 tools, `/websites/scryfall_api`.
- **Its rules, numbers and dates:** scryfall.com itself, with curl, sending the app's exact User-Agent, which carries the current version: `npx tsx -e "import('./src/lib/http-client/index.ts').then(m=>console.log(m.userAgent))"` prints it; and an Accept header. A curl to MTGJSON sends the same one. scryfall.com refuses WebFetch.
- **What its search answers:** `npm run scryfall:search`, which keeps the rate limit across sessions. Read its usage comment (`src/tools/scryfall-search.ts`) first.
- **Building a search word:** `docs/agents/search-words.md`.
