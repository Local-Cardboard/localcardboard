import { sql, type SQL } from "drizzle-orm";

// What stock adds to a search (decisions 60 and 74): which counted shops have a fitting
// copy of each matching card. Pieces of the engine's one statement, after the fitting
// copy rule's `matching` and `fitting` (copies.ts).

// A shop with a fitting copy of the card.
export interface SearchShop {
  slug: string;
  name: string;
  // Only when the search has an area.
  distanceMiles?: number;
  // The lowest price among its fitting copies; null when none has one.
  lowestShopPrice: string | null;
}

// `card_shop`: one row per matching card and counted shop with a fitting copy (a pair
// that passes the search), with the lowest shop price among those copies.
export function cardShops(): SQL {
  return sql`card_shop AS (
    SELECT card, slug, name, distance_miles, min(shop_price) AS lowest_shop_price
    FROM fitting
    GROUP BY card, shop_id, slug, name, distance_miles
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
