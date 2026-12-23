CREATE TABLE "set_symbol" (
	"name" text PRIMARY KEY,
	"svg" text NOT NULL,
	"version" text GENERATED ALWAYS AS (left(md5(svg), 8)) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
