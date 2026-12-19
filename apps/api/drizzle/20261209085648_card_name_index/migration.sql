CREATE TABLE "card_name_index" (
	"row_id" integer PRIMARY KEY,
	"card_key" uuid NOT NULL,
	"name" text NOT NULL,
	"face" text NOT NULL,
	"folded" text NOT NULL,
	"spaced" text NOT NULL,
	"name_matched" text NOT NULL,
	"prior" integer,
	"named_rank" integer NOT NULL,
	"row_kind" smallint NOT NULL,
	"face_place" smallint,
	"name_length" smallint NOT NULL,
	"face_length" smallint NOT NULL,
	"is_front" boolean NOT NULL,
	"sets" smallint NOT NULL,
	"game_changer" boolean NOT NULL,
	"the_stripped" text,
	"acronyms" text[] NOT NULL,
	"first_char_mask" integer NOT NULL,
	"word_count" smallint NOT NULL,
	"index_version" smallint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "card_name_mwkey" (
	"k" bigint PRIMARY KEY,
	"row_ids" integer[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "card_name_vkey" (
	"k" bigint PRIMARY KEY,
	"word_ids" integer[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "card_name_vocab" (
	"word_id" integer PRIMARY KEY,
	"word" text NOT NULL,
	"doc_freq" integer NOT NULL,
	"first_count" integer NOT NULL,
	"first_min_prior" integer NOT NULL,
	"row_ids" integer[] NOT NULL
);
--> statement-breakpoint
CREATE INDEX "card_name_index_folded_idx" ON "card_name_index" ("folded" text_pattern_ops,"named_rank");--> statement-breakpoint
CREATE INDEX "card_name_index_the_stripped_idx" ON "card_name_index" ("the_stripped","named_rank") WHERE "the_stripped" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "card_name_index_named_rank_idx" ON "card_name_index" ("named_rank");--> statement-breakpoint
CREATE UNIQUE INDEX "card_name_vocab_word_idx" ON "card_name_vocab" ("word" text_pattern_ops);