# Stop a price load when its coverage collapses

A partial MTGJSON release can contain too few prices or normal-looking prices with incomplete identifier lists. The importer checks both file volume and the share of prices it can link, then rolls back a suspect load unless someone explicitly accepts it. An empty first file also fails because it has no useful prices and no previous load for comparison.

## Consequences

The two checks need different thresholds. Losing a complete token identifier list affected roughly 1.2% of rows in the recorded trial, below the 5% threshold for a shrinking price file.
