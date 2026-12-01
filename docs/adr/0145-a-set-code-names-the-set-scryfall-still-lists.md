# Identify a printing’s set by ID and resolve searches by current set code

Scryfall can assign a retired set code to a different set while shops still hold printings from the original. Each printing keeps its set identity, while a search for a code resolves the current listed set. Preserving the old rows and observed code history lets the import handle reuse without relabelling old printings.

## Consequences

Earlier imports overwrote old codes. The catalogue can distinguish assignments it has observed since the migration but cannot reconstruct every historical assignment.
