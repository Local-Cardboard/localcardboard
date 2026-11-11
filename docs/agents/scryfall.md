# Asking Scryfall

Where a session gets a Scryfall fact. Every request follows CLAUDE.md's hard rule: our User-Agent, an Accept header, the rate limit.

- **Its API docs:** the Context7 tools, `/websites/scryfall_api`.
- **Its rules, numbers and dates:** scryfall.com itself, with curl, sending our User-Agent (`userAgent` in `src/lib/http-client.ts`) and an Accept header. scryfall.com refuses WebFetch.
- **What its search answers:** `npm run scryfall:search`, which keeps the rate limit across sessions. Read its usage comment (`src/tools/scryfall-search.ts`) first.
- **Building a search word:** `docs/agents/search-words.md`.
