# Match the development and CI database versions

Database tests exercise spatial queries and schema migrations on PostgreSQL 18 with PostGIS 3.6. Ubuntu 26.04 LTS supplies that combination through its standard packages, so development can match CI without maintaining a separate database build.
