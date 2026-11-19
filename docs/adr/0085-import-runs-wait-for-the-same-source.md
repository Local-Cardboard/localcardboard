---
status: accepted
date: Nov 19, 2026
---

# Import runs for the same source wait for one another

`runImport` takes a PostgreSQL advisory lock keyed by the source name before looking up the file. One physical connection holds the lock through staging and the transaction that commits the snapshot and its run log entry ([decision 12](0012-postgres-js-driver.md)). Once it has the lock, the waiting run checks its file date against the newest one successfully loaded for that source. An equal or older file is logged as `unchanged` under decision 34. With `--force`, the run waits its turn and then loads the file regardless of its date.

**Why:** A nightly run and a manual run could both pass the freshness check before either saved. The older file could then overwrite the newer snapshot and mark new printings missing. Waiting lets a newer file that arrives second load without a retry. The lock starts before the lookup because Scryfall also fetches sets, symbols and types there, and saves them even when its card file is unchanged. [Issue #455](https://github.com/Local-Cardboard/localcardboard/issues/455)

**Considered options:** Stopping the second run with a busy message would free its connection sooner. Someone would have to rerun the import to pick up a newer file.
