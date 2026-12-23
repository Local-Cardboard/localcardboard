CREATE TABLE "deck_submission" (
	"id" uuid PRIMARY KEY,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recovered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "deck_submission_claimed_at_idx" ON "deck_submission" ("claimed_at");