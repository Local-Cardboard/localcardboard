CREATE TYPE "import_status" AS ENUM('succeeded', 'unchanged', 'failed');--> statement-breakpoint
CREATE TABLE "card_printing" (
	"scryfall_id" uuid PRIMARY KEY,
	"oracle_id" uuid,
	"name" text NOT NULL,
	"set_code" text NOT NULL,
	"collector_number" text NOT NULL,
	"lang" text NOT NULL,
	"released_at" date NOT NULL,
	"finishes" text[] NOT NULL,
	"tcgplayer_id" integer,
	"tcgplayer_etched_id" integer,
	"data" jsonb NOT NULL,
	"missing_since" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "card_set" (
	"scryfall_id" uuid PRIMARY KEY,
	"code" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"set_type" text NOT NULL,
	"released_at" date,
	"block_code" text,
	"block" text,
	"parent_set_code" text,
	"tcgplayer_id" integer,
	"icon_svg_uri" text NOT NULL,
	"data" jsonb NOT NULL,
	"missing_since" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "card_symbol" (
	"symbol" text PRIMARY KEY,
	"english" text NOT NULL,
	"svg_uri" text,
	"represents_mana" boolean NOT NULL,
	"data" jsonb NOT NULL,
	"missing_since" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_run" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "import_run_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"source" text NOT NULL,
	"status" "import_status" NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"file_uri" text,
	"file_updated_at" timestamp with time zone,
	"counts" jsonb NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE INDEX "card_printing_tcgplayer_id_idx" ON "card_printing" ("tcgplayer_id");--> statement-breakpoint
CREATE INDEX "card_printing_tcgplayer_etched_id_idx" ON "card_printing" ("tcgplayer_etched_id");--> statement-breakpoint
CREATE INDEX "card_printing_set_number_idx" ON "card_printing" ("set_code","collector_number");--> statement-breakpoint
CREATE INDEX "card_printing_oracle_id_idx" ON "card_printing" ("oracle_id");--> statement-breakpoint
CREATE INDEX "import_run_source_finished_at_idx" ON "import_run" ("source","finished_at");