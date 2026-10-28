CREATE TABLE "card_price" (
	"scryfall_id" uuid,
	"provider" text,
	"finish" text,
	"price" numeric(10,2) NOT NULL,
	"currency" text NOT NULL,
	"price_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_price_pkey" PRIMARY KEY("scryfall_id","provider","finish"),
	CONSTRAINT "card_price_finish" CHECK ("finish" IN ('nonfoil', 'foil', 'etched')),
	CONSTRAINT "card_price_price" CHECK ("price" > 0)
);
--> statement-breakpoint
ALTER TABLE "card_price" ADD CONSTRAINT "card_price_scryfall_id_card_printing_scryfall_id_fkey" FOREIGN KEY ("scryfall_id") REFERENCES "card_printing"("scryfall_id");