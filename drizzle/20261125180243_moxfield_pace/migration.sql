CREATE TABLE "moxfield_pace" (
	"id" smallint PRIMARY KEY,
	"next_allowed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"in_flight_until" timestamp with time zone,
	"blocked_until" timestamp with time zone,
	"last_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moxfield_pace_single_row" CHECK ("id" = 1)
);
