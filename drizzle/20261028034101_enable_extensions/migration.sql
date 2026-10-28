-- PostGIS for shop locations and "near me" distance queries.
CREATE EXTENSION IF NOT EXISTS postgis;
--> statement-breakpoint
-- pg_trgm for forgiving card-name search.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
