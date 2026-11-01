CREATE TABLE "tag" (
	"id" uuid PRIMARY KEY,
	"kind" text NOT NULL,
	"slug" text NOT NULL,
	"label" text NOT NULL,
	"aliases" text[] NOT NULL,
	"description" text,
	"parent_ids" uuid[] NOT NULL,
	"child_ids" uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tag_kind" CHECK ("kind" IN ('function', 'art'))
);
--> statement-breakpoint
CREATE TABLE "tagging" (
	"tag_id" uuid NOT NULL,
	"oracle_id" uuid,
	"illustration_id" uuid,
	CONSTRAINT "tagging_one_id" CHECK (num_nonnulls("oracle_id", "illustration_id") = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "tagging_function_idx" ON "tagging" ("tag_id","oracle_id") WHERE "oracle_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tagging_art_idx" ON "tagging" ("tag_id","illustration_id") WHERE "illustration_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "tagging" ADD CONSTRAINT "tagging_tag_id_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "tag"("id") ON DELETE CASCADE;