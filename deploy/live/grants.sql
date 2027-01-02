-- Least-privilege PostgreSQL 18 grants for Local Cardboard runtime roles.
--
-- Idempotent: revokes existing privileges on the managed roles (and any legacy
-- direct privileges on the operational service login) before granting the exact
-- least-privilege matrix so reruns remove any accidental drift.
--
-- Parameterized via psql variables (override with `-v api_role=...`, etc.):
--   api_role       (default: lcb_api)
--   import_role    (default: lcb_import)
--   publisher_role (default: lcb_publish)
--   monitor_role   (default: lcb_monitor)
--   backup_role    (default: lcb_backup)
--   service_login  (default: lcb; direct privileges revoked, CONNECT retained)

\set ON_ERROR_STOP on

\if :{?api_role}
\else
\set api_role lcb_api
\endif

\if :{?import_role}
\else
\set import_role lcb_import
\endif

\if :{?publisher_role}
\else
\set publisher_role lcb_publish
\endif

\if :{?monitor_role}
\else
\set monitor_role lcb_monitor
\endif

\if :{?backup_role}
\else
\set backup_role lcb_backup
\endif

\if :{?service_login}
\set service_login_explicit 1
\else
\set service_login lcb
\set service_login_explicit 0
\endif

BEGIN;

SELECT set_config('lcb.api_role', :'api_role', true);
SELECT set_config('lcb.import_role', :'import_role', true);
SELECT set_config('lcb.publisher_role', :'publisher_role', true);
SELECT set_config('lcb.monitor_role', :'monitor_role', true);
SELECT set_config('lcb.backup_role', :'backup_role', true);
SELECT set_config('lcb.service_login', :'service_login', true);
SELECT set_config('lcb.service_login_explicit', :'service_login_explicit', true);

-- ---------------------------------------------------------------------------
-- 1. Clean reset: revoke prior privileges on managed roles & service login
-- ---------------------------------------------------------------------------

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public
  FROM :"api_role", :"import_role", :"publisher_role", :"monitor_role", :"backup_role";

REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public
  FROM :"api_role", :"import_role", :"publisher_role", :"monitor_role", :"backup_role";

REVOKE ALL PRIVILEGES ON TABLE public.card_name
  FROM :"api_role", :"import_role", :"publisher_role", :"monitor_role", :"backup_role";

REVOKE ALL PRIVILEGES ON SCHEMA public
  FROM :"api_role", :"import_role", :"publisher_role", :"monitor_role", :"backup_role";

-- Keep the SECURITY DEFINER trigger function non-executable by PUBLIC and runtime roles
-- even after a `pg_restore --no-acl` recreates it with default PUBLIC EXECUTE.
REVOKE ALL ON FUNCTION public.sync_card_printing_image()
  FROM PUBLIC, :"api_role", :"import_role", :"publisher_role", :"monitor_role", :"backup_role";

DO $$
DECLARE
  db_name                text := current_database();
  api_role               text := current_setting('lcb.api_role');
  import_role            text := current_setting('lcb.import_role');
  publisher_role         text := current_setting('lcb.publisher_role');
  monitor_role           text := current_setting('lcb.monitor_role');
  backup_role            text := current_setting('lcb.backup_role');
  service_login          text := current_setting('lcb.service_login');
  service_login_explicit boolean := current_setting('lcb.service_login_explicit') = '1';
  has_service_login      boolean := EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = service_login
  );
  has_drizzle            boolean := EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'drizzle'
  );
  role_name              text;
BEGIN
  -- Revoke default PUBLIC TEMPORARY right so only import_role (and DB owner) can stage temp tables.
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', db_name);

  FOREACH role_name IN ARRAY ARRAY[
    api_role, import_role, publisher_role, monitor_role, backup_role
  ] LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I', db_name, role_name);
    IF has_drizzle THEN
      EXECUTE format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA drizzle FROM %I', role_name);
      EXECUTE format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA drizzle FROM %I', role_name);
      EXECUTE format('REVOKE ALL PRIVILEGES ON SCHEMA drizzle FROM %I', role_name);
    END IF;
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', db_name, role_name);
  END LOOP;

  -- Strip any legacy direct privileges on the operational service login (e.g. `lcb`) so its
  -- effective privileges come strictly from its explicit least-privilege role membership.
  IF service_login_explicit AND NOT has_service_login THEN
    RAISE EXCEPTION 'service_login role "%" does not exist', service_login;
  END IF;
  IF has_service_login AND service_login NOT IN (
    api_role, import_role, publisher_role, monitor_role, backup_role
  ) THEN
    EXECUTE format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM %I', service_login);
    EXECUTE format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM %I', service_login);
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.card_name FROM %I', service_login);
    EXECUTE format('REVOKE ALL PRIVILEGES ON SCHEMA public FROM %I', service_login);
    EXECUTE format('REVOKE ALL ON FUNCTION public.sync_card_printing_image() FROM %I', service_login);
    EXECUTE format('REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I', db_name, service_login);
    IF has_drizzle THEN
      EXECUTE format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA drizzle FROM %I', service_login);
      EXECUTE format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA drizzle FROM %I', service_login);
      EXECUTE format('REVOKE ALL PRIVILEGES ON SCHEMA drizzle FROM %I', service_login);
    END IF;
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', db_name, service_login);
  END IF;

  -- Only importers create TEMP staging tables.
  EXECUTE format('GRANT TEMP ON DATABASE %I TO %I', db_name, import_role);
END
$$;

-- ---------------------------------------------------------------------------
-- 2. api_role: player API
--    - SELECT on the 22 read-only player-serving tables + card_name + spatial_ref_sys
--    - INSERT (shop_id, scryfall_id, page) ONLY on shop_click (no SELECT)
--    - SELECT, INSERT, UPDATE, DELETE on deck_submission
--    - SELECT, INSERT, UPDATE on moxfield_pace
--    - ZERO access to import_run, card_printing_hash, dropped_stock_line,
--      card_symbol, drizzle.__drizzle_migrations
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO :"api_role";

GRANT SELECT ON
  public.shop,
  public.shop_weekly_event,
  public.card_printing,
  public.card_printing_image,
  public.card_set,
  public.set_symbol,
  public.card_keyword,
  public.digital_printing,
  public.card_type,
  public.card_name_index,
  public.card_name_vocab,
  public.card_name_vkey,
  public.card_name_mwkey,
  public.card_search_facts,
  public.printing_search_facts,
  public.search_facts_state,
  public.search_publication,
  public.card_price,
  public.stock_line,
  public.stock_arrival,
  public.tag,
  public.card_rulings,
  public.tagging,
  public.card_name,
  public.spatial_ref_sys
  TO :"api_role";

GRANT INSERT (shop_id, scryfall_id, page) ON public.shop_click TO :"api_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON public.deck_submission TO :"api_role";
GRANT SELECT, INSERT, UPDATE ON public.moxfield_pace TO :"api_role";

-- ---------------------------------------------------------------------------
-- 3. import_role: all 7 catalog & stock importers + post-import search publish
--    - TEMP on current database (granted above)
--    - SELECT, MAINTAIN on card_name (PostgreSQL 18 MAINTAIN for REFRESH MV)
--    - Post-import publishImports() support (used by lcb-import@.service):
--        * UPDATE (published_revision, generation) on search_publication
--        * UPDATE (published_at) on import_run (for date_published_imports() trigger)
--        * SELECT on all snapshot/search relations (already covered below)
--    - Trigger side-effects covered:
--        * card_printing / card_set / digital_printing / card_price -> search_facts_state
--        * card_printing -> card_printing_image (sync_card_printing_image)
--        * card_printing -> stock_line (card_printing_sync_stock_card_key)
--        * stock_line -> card_printing (stock_line_set_card_key)
--    - ZERO access to shop_click, deck_submission, moxfield_pace, card_symbol, drizzle
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO :"import_role";

GRANT SELECT ON public.spatial_ref_sys TO :"import_role";
GRANT SELECT, MAINTAIN ON public.card_name TO :"import_role";

GRANT SELECT, INSERT, UPDATE (published_at) ON public.import_run TO :"import_role";

GRANT SELECT, INSERT, UPDATE (revision, full_revision, published_revision, generation)
  ON public.search_publication TO :"import_role";

GRANT SELECT, INSERT, UPDATE ON
  public.shop,
  public.card_printing,
  public.card_set,
  public.search_facts_state,
  public.card_price,
  public.set_symbol,
  public.stock_arrival
  TO :"import_role";

GRANT SELECT, INSERT, DELETE ON
  public.shop_weekly_event,
  public.card_keyword,
  public.card_type,
  public.tagging
  TO :"import_role";

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.card_printing_hash,
  public.card_printing_image,
  public.digital_printing,
  public.card_name_index,
  public.card_name_vocab,
  public.card_name_vkey,
  public.card_name_mwkey,
  public.card_search_facts,
  public.printing_search_facts,
  public.tag,
  public.card_rulings,
  public.stock_line,
  public.dropped_stock_line
  TO :"import_role";

-- ---------------------------------------------------------------------------
-- 4. publisher_role: searchd snapshot builder & publisher
--    - SELECT on the 16 snapshot/search relations + search_facts tables + spatial_ref_sys
--    - SELECT, INSERT, UPDATE (published_revision, generation) on search_publication
--    - SELECT (search_revision, published_at), UPDATE (published_at) on import_run
--      for the SECURITY INVOKER date_published_imports() trigger
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO :"publisher_role";

GRANT SELECT ON
  public.card_printing,
  public.card_printing_image,
  public.card_set,
  public.card_keyword,
  public.digital_printing,
  public.card_type,
  public.card_name,
  public.card_name_index,
  public.card_name_vocab,
  public.card_name_vkey,
  public.card_name_mwkey,
  public.card_price,
  public.shop,
  public.stock_line,
  public.stock_arrival,
  public.tag,
  public.tagging,
  public.card_search_facts,
  public.printing_search_facts,
  public.search_facts_state,
  public.spatial_ref_sys
  TO :"publisher_role";

GRANT SELECT, INSERT, UPDATE (published_revision, generation)
  ON public.search_publication TO :"publisher_role";

GRANT SELECT (search_revision, published_at), UPDATE (published_at)
  ON public.import_run TO :"publisher_role";

-- ---------------------------------------------------------------------------
-- 5. monitor_role: stock check & watchdog read-only monitor (zero writes)
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO :"monitor_role";

GRANT SELECT ON
  public.shop,
  public.stock_arrival,
  public.search_publication
  TO :"monitor_role";

GRANT SELECT (
  id,
  source,
  status,
  started_at,
  finished_at,
  file_updated_at,
  search_revision,
  published_at
) ON public.import_run TO :"monitor_role";

-- ---------------------------------------------------------------------------
-- 6. backup_role: read-only backup role via pg_read_all_data (plus schema USAGE)
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO :"backup_role";

DO $$
DECLARE
  backup_role   text := current_setting('lcb.backup_role');
  has_drizzle   boolean := EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'drizzle'
  );
  can_grant_all boolean := EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'pg_read_all_data'
  ) AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper
  );
BEGIN
  IF has_drizzle THEN
    EXECUTE format('GRANT USAGE ON SCHEMA drizzle TO %I', backup_role);
  END IF;

  IF can_grant_all THEN
    EXECUTE format('GRANT pg_read_all_data TO %I', backup_role);
  ELSE
    -- Fallback when applied without superuser privileges (e.g. non-superuser testing).
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA public TO %I', backup_role);
    EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', backup_role);
    IF has_drizzle THEN
      EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA drizzle TO %I', backup_role);
      EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA drizzle TO %I', backup_role);
    END IF;
  END IF;
END
$$;

COMMIT;
