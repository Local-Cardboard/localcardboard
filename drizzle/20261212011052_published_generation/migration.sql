ALTER TABLE "search_publication" ADD COLUMN "generation" text;
--> statement-breakpoint
CREATE FUNCTION clear_unconfirmed_search_generation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.generation := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clear_unconfirmed_search_generation
BEFORE UPDATE OF published_revision ON search_publication
FOR EACH ROW
WHEN (OLD.published_revision <> NEW.published_revision AND OLD.generation IS NOT DISTINCT FROM NEW.generation)
EXECUTE FUNCTION clear_unconfirmed_search_generation();
