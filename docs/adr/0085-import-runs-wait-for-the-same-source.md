# Serialize imports by data source

A scheduled and a manual run can both pass a freshness check before either saves, allowing the older snapshot to overwrite the newer one. A PostgreSQL lock for the source covers lookup, staging and commit on one connection. The waiting run then rechecks freshness and can load a newer file without a manual retry.
