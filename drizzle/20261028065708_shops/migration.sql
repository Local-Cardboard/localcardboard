CREATE TYPE "event_format" AS ENUM('commander', 'cedh', 'standard', 'pioneer', 'modern', 'legacy', 'vintage', 'pauper', 'draft', 'sealed', 'other');--> statement-breakpoint
CREATE TYPE "inventory_route" AS ENUM('none', 'store_access', 'scheduled_export', 'spreadsheet_export');--> statement-breakpoint
CREATE TABLE "shop" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "shop_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"slug" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"street" text NOT NULL,
	"city" text NOT NULL,
	"state" char(2) NOT NULL,
	"postal_code" text NOT NULL,
	"phone" text,
	"website" text NOT NULL,
	"location" geography(Point,4326) NOT NULL,
	"time_zone" text NOT NULL,
	"inventory_route" "inventory_route" DEFAULT 'none'::"inventory_route" NOT NULL,
	"listed" boolean DEFAULT true NOT NULL,
	"hours" jsonb,
	"schedule_checked_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shop_weekly_event" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "shop_weekly_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"shop_id" integer NOT NULL,
	"day_of_week" smallint NOT NULL,
	"starts_at" time NOT NULL,
	"format" "event_format" NOT NULL,
	"name" text,
	"fee_cents" integer,
	"note" text,
	CONSTRAINT "shop_weekly_event_day_of_week" CHECK ("day_of_week" BETWEEN 1 AND 7),
	CONSTRAINT "shop_weekly_event_fee_cents" CHECK ("fee_cents" >= 0)
);
--> statement-breakpoint
CREATE INDEX "shop_location_idx" ON "shop" USING gist ("location");--> statement-breakpoint
CREATE INDEX "shop_weekly_event_shop_id_idx" ON "shop_weekly_event" ("shop_id");--> statement-breakpoint
ALTER TABLE "shop_weekly_event" ADD CONSTRAINT "shop_weekly_event_shop_id_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shop"("id");