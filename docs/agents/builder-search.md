# Builder brief: search-word tickets

What a search-word ticket adds to `docs/agents/builder-brief.md`.

- **Build:** a search word follows `docs/agents/search-words.md` step by step.
- **Several searches go in one call:**
  - ours: `npm run search -- --each 'is:bear' '-is:bear'`
  - Scryfall's: `npm run scryfall:search -- 'is:bear' '-is:bear'`

  For several database lookups, put the SQL in one file and run `psql -d localcardboard -f <file>`.
- **Side by side:** the additions that each get their own block are the group file, the `WORD_GROUPS` line, the `words.ts` entries, the fixtures and the research-note block.
- **Notes:** a fix that closes a known gap updates every line naming it in `docs/research/scryfall-search.md` and `docs/research/search-vs-scryfall.md`, rerun on both sides: `rg` both for the card, the word and the issue number, beyond the rows the ticket lists (#158 left six lines still naming Sticker sheet as a gap, Nov 2).
- **Scryfall's answer:** a case is measured by a search built to show it (a misspelling, a bracket, an `and`), on `npm run scryfall:search` or scryfall.com, and ours follows what it shows. "Not measured" goes in a note only for a case no search can show (#180 guessed two cases that searches could show; three of its spellings differed from Scryfall's, Nov 4).
- **Slow searches:** a search marked SLOW or refused by `npm run search -- --every-word` is rerun alone, with no tests running, before anything is built because of it (tests running alongside pushed `f:legacy` from 1.5 s to 3.0 s, Nov 2); report both runs.
- **Report:** each word's count beside Scryfall's, and any gap with Scryfall you couldn't explain as something Ronny must decide.
