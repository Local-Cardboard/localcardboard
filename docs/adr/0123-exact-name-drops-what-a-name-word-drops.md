# Index exact names using search’s normalization rules

Scryfall can match several spellings of the same exact name, while quoted phrases retain distinctions such as punctuation. An expression index on normalized exact names lets even a one-letter lookup use an index, and avoids rewriting every printing when replacing the old generated column. The rarer name-word character checks can use existing indexes to narrow candidates.

## Consequences

A change to exact-name normalization also changes the indexed expression. The index must be rebuilt for queries to benefit from it again.
