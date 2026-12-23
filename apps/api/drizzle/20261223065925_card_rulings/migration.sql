CREATE TABLE "card_rulings" (
	"oracle_id" uuid PRIMARY KEY,
	"rulings" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
