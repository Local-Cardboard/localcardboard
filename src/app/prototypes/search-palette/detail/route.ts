// Throwaway (prototype only): what the palette's pane shows for one set or one shop.
// A set: its set symbol, card count and its most played card first printed in it (by
// EDHREC rank). A shop: its whole entry in data/shops.json, schedule included.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { cardPrinting, cardSet } from "@/db/schema";
import { heldAlone, isCurrent } from "@/db/search/set-lookup";
import { cardKey, isShown } from "@/db/shown-printings";
import type { ShopEntry } from "@/lib/shop-file";

const headers = { "Cache-Control": "no-store" };

const belongsToSet = sql`(${cardPrinting.setId} = ${cardSet.scryfallId}
  OR (${cardPrinting.setId} IS NULL AND ${cardPrinting.setCode} = ${cardSet.code} AND ${heldAlone(cardSet)}))`;

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const shop = url.searchParams.get("shop");
  if (shop) {
    const shops = JSON.parse(
      await readFile(join(process.cwd(), "data/shops.json"), "utf8"),
    ) as ShopEntry[];
    return Response.json(shops.find((s) => s.listed && s.slug === shop) ?? null, { headers });
  }
  const code = (url.searchParams.get("set") ?? "").toLowerCase();
  if (!code) return Response.json(null, { headers });
  const rows = await getDb().execute(sql`
    SELECT ${cardSet.code} AS code, ${cardSet.name} AS name,
      ${cardSet.releasedAt}::text AS released, ${cardSet.iconSvgUri} AS symbol,
      (SELECT count(DISTINCT ${cardKey})::int FROM ${cardPrinting}
        WHERE ${isShown} AND ${belongsToSet}) AS cards,
      top.name AS top_name, top.image AS top_image
    FROM ${cardSet}
    LEFT JOIN LATERAL (
      SELECT ${cardPrinting.data}->>'name' AS name,
        COALESCE(${cardPrinting.data}->'image_uris'->>'grid', ${cardPrinting.data}->'card_faces'->0->'image_uris'->>'grid') AS image
      FROM ${cardPrinting}
      WHERE ${isShown} AND ${belongsToSet} AND ${cardPrinting.lang} = 'en'
        AND ${cardPrinting.data} ? 'edhrec_rank'
        AND NOT COALESCE((${cardPrinting.data}->>'reprint')::boolean, false)
        AND ${cardPrinting.data}->>'type_line' NOT LIKE 'Basic%'
      ORDER BY (${cardPrinting.data}->>'edhrec_rank')::int,
        COALESCE((${cardPrinting.data}->>'promo')::boolean, false),
        COALESCE((${cardPrinting.data}->>'full_art')::boolean, false),
        (${cardPrinting.data} ? 'frame_effects')
      LIMIT 1) top ON true
    WHERE ${cardSet.code} = ${code} AND ${isCurrent(cardSet)}
    LIMIT 1`);
  const row = rows[0] as
    | {
        code: string;
        name: string;
        released: string | null;
        symbol: string;
        cards: number;
        top_name: string | null;
        top_image: string | null;
      }
    | undefined;
  if (!row) return Response.json(null, { headers });
  return Response.json(
    {
      code: row.code,
      name: row.name,
      released: row.released,
      symbol: row.symbol,
      cards: row.cards,
      top: row.top_name && row.top_image ? { name: row.top_name, image: row.top_image } : null,
    },
    { headers },
  );
}
