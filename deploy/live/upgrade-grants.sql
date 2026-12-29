\set ON_ERROR_STOP on
BEGIN;
GRANT SELECT, INSERT, UPDATE, DELETE ON deck_submission TO :"api_role";
GRANT SELECT ON card_rulings, set_symbol TO :"api_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON card_rulings TO :"import_role";
GRANT SELECT, INSERT, UPDATE ON set_symbol TO :"import_role";
GRANT SELECT (id), INSERT (search_revision, published_at) ON import_run TO :"import_role";
GRANT SELECT (search_revision, published_at), UPDATE (published_at) ON import_run TO :"publisher_role";
COMMIT;
