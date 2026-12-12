ALTER TABLE "import_run" ADD COLUMN "search_revision" bigint;--> statement-breakpoint
ALTER TABLE "import_run" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "import_run_pending_idx" ON "import_run" ("search_revision") WHERE "search_revision" IS NOT NULL AND "published_at" IS NULL;
--> statement-breakpoint
-- Date each change on the first verified publication that covers it.
-- A retry can cover several changes or verify a revision an old publisher advanced.
CREATE FUNCTION date_published_imports() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE import_run SET published_at = statement_timestamp()
    WHERE search_revision <= NEW.published_revision AND published_at IS NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER date_published_imports
AFTER UPDATE OF published_revision ON search_publication
FOR EACH ROW
WHEN (NEW.generation IS DISTINCT FROM OLD.generation AND NEW.generation ~ '^[0-9a-f]{64}$')
EXECUTE FUNCTION date_published_imports();
