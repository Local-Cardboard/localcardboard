# Preserve a stored row when one input record is bad

A single bad record should not undo every other change in a night’s import. When the importer can identify the affected row, it preserves the stored data and reports the error. It rejects the snapshot when the errors indicate a changed file format.

## Considered Options

The project considered a daily job to watch each provider’s changelog. The imports already detect format changes in the files they receive, and separate watchers would cost more to set up than the team judged the risk warranted.

## Consequences

A card line without a readable ID cannot keep its old printing from being marked missing. Identical duplicate printing IDs can be coalesced. When one MTGJSON identifier names different printings, the import withholds its prices because file order cannot tell which printing they belong to.
