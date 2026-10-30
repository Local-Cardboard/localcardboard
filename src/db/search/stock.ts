import { sql, type SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import { countedShops } from "@/db/shops";
import { stockSummary } from "@/db/stock";

// What stock adds to a search (decisions 60 and 74): which counted shops have a copy
// of each matching card. Pieces of the engine's one statement, which names its
// matching printings `matching`, one row per printing with its `card`.

// A shop with a copy of the card.
export interface SearchShop {
  slug: string;
  name: string;
  // Only when the search has an area.
  distanceMiles?: number;
  // Null when none of its copies has a price.
  lowestShopPrice: string | null;
}

// `card_shop`: one row per matching card and counted shop with at least one copy of
// one of the card's matching printings, with the lowest price among those copies.
export function cardShops(area: Area | undefined): SQL {
  return sql`card_shop AS (
    SELECT matching.card, counted.slug, counted.name, counted.distance_miles,
      min(stock.shop_price) AS lowest_shop_price
    FROM matching
    JOIN ${stockSummary} AS stock ON stock.scryfall_id = matching.scryfall_id
    JOIN ${countedShops(area)} AS counted ON counted.id = stock.shop_id
    GROUP BY matching.card, counted.id, counted.slug, counted.name, counted.distance_miles
  )`;
}

// Whether `card` has a row in card_shop. IN, not EXISTS: Postgres always hashes card_shop
// once for IN, while for EXISTS it picks by its row estimates, and a search such as
// is:default, whose many conditions it guesses match 1 printing, then scanned card_shop
// once per printing (97 s, not 1.6). Neither side is ever null, so it answers as EXISTS.
export function inStock(card: SQL): SQL {
  return sql`${card} IN (SELECT card_shop.card FROM card_shop)`;
}

// The card's shops as JSON text, nearest first when there's an area, else by slug.
export function shopsJson(card: SQL): SQL {
  return sql`(
    SELECT COALESCE(json_agg(json_build_object(
        'slug', slug, 'name', name, 'distanceMiles', distance_miles,
        'lowestShopPrice', lowest_shop_price::text
      ) ORDER BY distance_miles, slug), '[]')::text
    FROM card_shop WHERE card_shop.card = ${card}
  )`;
}

export function readShops(json: string): SearchShop[] {
  return (JSON.parse(json) as (SearchShop & { distanceMiles: number | null })[]).map(
    ({ distanceMiles, ...shop }) => (distanceMiles === null ? shop : { ...shop, distanceMiles }),
  );
}
