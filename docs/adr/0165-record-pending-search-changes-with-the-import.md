# Record pending search changes with the import

An import can commit and then stop before the search daemon learns about a hidden shop or a new shop price. The import saves its data, run log, and pending search change in one Postgres transaction. A rollback leaves no new work. The failed run still gets its own log entry.

The first change creates one row in `search_publication`. Each change advances `revision` once. Postgres holds the row lock through commit. Imports from different sources can stage and save in parallel until that last write. They keep their [source locks](0085-import-runs-wait-for-the-same-source.md). Import run IDs can be assigned in a different order than commits. Snapshot generations identify files and have no order.

Shop edits and new stock arrivals need a stock refresh. An empty arrival can withdraw stock. A replay changes nothing. Changes to printings, sets, types, keywords, tags, taggings, or market prices set `full_revision` to the new revision. Even when the card file is unchanged, sets and types can change. Replacing a table with the same rows needs no refresh.

## Consequences

Work is pending when `revision` exceeds `published_revision`. It needs a full build when `full_revision` also exceeds `published_revision`. A publisher must advance only to the revision it verified. If a full build covers revision 4 and stock changes at revision 5, acknowledging 4 leaves the stock refresh pending.

Imports record changes even without a daemon. The original migration made no claim about earlier imports. With a daemon configured, the command [publishes after commit](0159-rust-search-daemon.md). Only the publisher records a verified generation and advances `published_revision`. A missing generation requires a full build even when the revisions match.

Postgres dates a run when it grants the source lock. A run that never gets the lock keeps the time its process started. A failure logged in a later session can have a higher ID than a successful retry. The [stock check](../agents/server.md#rehearse-a-missed-stock-delivery) orders attempts by start time and uses the ID to break ties. Before this change, attempts started before taking the lock. Only a rejection that started after the earlier save finished proves a later failure in that history.

A run that changes search keeps its revision in `import_run.search_revision`. The [publication trigger](../../drizzle/20261212050803_import_publication/migration.sql) records `published_at` once, when the publisher confirms a new generation covering that revision. An older publisher advancing the revision alone leaves the time empty. So do runs before this migration. The importer uses the table's identity default. The publisher needs [access to the confirmation columns](../agents/database.md#publish-pending-imports).
