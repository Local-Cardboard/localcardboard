# Use real Postgres for integration tests wherever available

PGlite cannot expose every PostgreSQL driver or extension failure, including a JSON encoding bug caught in CI. CI and development machines with a local Postgres socket run database tests against real Postgres in a throwaway database. PGlite remains a fallback for machines without Postgres and for explicit compatibility runs.

## Considered Options

Local tests originally defaulted to PGlite. On the development server that skipped tests needing real Postgres, used more memory and ran more slowly than using the installed database.
