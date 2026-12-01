# Use trigram indexes for autocomplete candidates

Autocomplete must find near matches within its response budget while preserving the product’s ranking. Two GIN trigram indexes narrow candidates before ranking, including words at the start of a name and typo matches. A nearest-first GiST scan had to consider thousands of tied names before popularity could break the tie.

## Consequences

The query sets its trigram threshold inside the current transaction. Another similarity query in that transaction must set the threshold it needs.
