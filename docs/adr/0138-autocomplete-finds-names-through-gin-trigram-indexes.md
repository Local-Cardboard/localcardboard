# Use trigram indexes for autocomplete candidates

**Replaced by decision [160](0160-compact-autocomplete-index-and-weighted-scorer.md).** The [current query](../../src/db/search/suggest-candidates.ts) reads compact index tables and no longer sets a trigram threshold.

## Original decision

Autocomplete must find near matches within its response budget while preserving the product’s ranking. Two GIN trigram indexes narrow candidates before ranking, including words at the start of a name and typo matches. A nearest-first GiST scan had to consider thousands of tied names before popularity could break the tie.

## Consequences

The old query set its trigram threshold inside the current transaction. Another similarity query in that transaction had to set its own threshold.
