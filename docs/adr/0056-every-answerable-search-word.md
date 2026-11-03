---
status: accepted
date: Oct 29, 2026
---

# Every search word our data can answer works

Every search word our data can answer works at launch. Words we have no data for (`cube:`, `eur`, `tix`, `order:review`, `display:`, and `is:` words with no card field behind them) are ignored with a warning naming them, and the rest of the search runs, as on Scryfall

**Why:**

- “while the rest runs, so that a search pasted from Scryfall still works.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “Unknown word dropped with a warning” ([`docs/research/scryfall-search.md`, “7. Behaviour the docs don't spell out (measured)”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#7-behaviour-the-docs-dont-spell-out-measured))
- “We keep only MTGJSON's TCGplayer market price [arch]; `eur` and `tix` need other vendors' prices” ([`docs/research/scryfall-search.md`, “6. Data each search word needs”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#6-data-each-search-word-needs))
- “Euro and online-game prices add little for Tulsa players” ([`docs/architecture.md`, “7. Alternatives considered”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered))
- “because Cardmarket and Cardhoarder prices aren't loaded.” ([comment on issue #12](https://github.com/healingpro/localcardboard/issues/12#issuecomment-6483207206))
- “`cube:` can't be supported: Scryfall doesn't publish its cube lists.” ([comment on issue #12](https://github.com/healingpro/localcardboard/issues/12#issuecomment-6480358921))
- “`review` is Scryfall's own order” ([`docs/research/scryfall-search.md`, “6. Data each search word needs”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#6-data-each-search-word-needs))

**Note (Oct 30, 2026):** `kw:` with a keyword Scryfall doesn't know (`kw:fly`) is ignored the same way, with an "unknown keyword" warning. Search knows a keyword from `card_keyword`, which the Scryfall import fills with the keywords of every printing it reads, digital-only ones included, as Scryfall counts those (decision 31's note; [issue #64](https://github.com/healingpro/localcardboard/issues/64)).
