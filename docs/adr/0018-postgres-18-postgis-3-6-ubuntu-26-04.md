# Test on PostgreSQL 18 with PostGIS 3.6

Database tests exercise spatial queries and schema migrations on PostgreSQL 18 with PostGIS 3.6. CI runs them in the `postgis/postgis:18-3.6` container, and a development machine's local Postgres should run the same versions, so a test that passes on one passes on the other.
