# Use separate PostgreSQL clients for queries and imports

An import needs the same physical database session to own its lock and commit the matching snapshot. The application uses postgres.js with Drizzle, while imports use a dedicated node-postgres client that fails writes if its session is lost. This prevents a disconnected older import from reconnecting and overwriting a newer snapshot.

## Considered Options

The project previously used postgres.js for imports because of its built-in COPY support. In an interrupted-save test a queued write reconnected after the old session had lost its lock.
