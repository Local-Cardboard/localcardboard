# Rank autocomplete by match quality before popularity

**Replaced by decision [160](0160-compact-autocomplete-index-and-weighted-scorer.md).** The [weighted scorer](../../src/lib/search/suggest-rank.ts) still favors match quality over popularity and marks more clear typos confident.

## Original decision

The first suggestion should be the name the player most likely meant. A stronger match ranks ahead of a weaker but more popular name, while popularity can decide between close typo matches. A clear typo winner can be confident when the whole-name comparisons distinguish it from the alternatives.

## Considered Options

The earlier rule never marked a typo confident, even when the intended name was unambiguous. Popularity-first ordering also promoted well-known cards above names that better matched the text.
