CREATE TABLE "search_publication" (
	"id" smallint PRIMARY KEY,
	"revision" bigint NOT NULL,
	"full_revision" bigint NOT NULL,
	"published_revision" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "search_publication_single_row" CHECK ("id" = 1),
	CONSTRAINT "search_publication_full" CHECK ("full_revision" BETWEEN 0 AND "revision"),
	CONSTRAINT "search_publication_published" CHECK ("published_revision" BETWEEN 0 AND "revision")
);
