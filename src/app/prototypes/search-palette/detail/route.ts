// Throwaway (prototype only): what the palette's pane shows for one set or one shop.
// A set: its set symbol, card count and its most played card first printed in it (by
// EDHREC rank). A shop: its whole entry in data/shops.json, schedule included.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const shop = url.searchParams.get("shop");
  if (shop) {
    const shops = JSON.parse(await readFile(join(process.cwd(), "data/shops.json"), "utf8")) as {
      slug: string;
    }[];
    return Response.json(shops.find((s) => s.slug === shop) ?? null, { headers });
  }
  const code = url.searchParams.get("set") ?? "";
  const rows = await getDb().execute(sql`
    SELECT s.code, s.name, s.released_at::text AS released, s.icon_svg_uri AS symbol,
      (SELECT count(DISTINCT COALESCE(p.oracle_id, p.scryfall_id))::int FROM card_printing p
        WHERE p.set_code = s.code) AS cards,
      top.name AS top_name, top.image AS top_image
    FROM card_set s
    LEFT JOIN LATERAL (
      SELECT p.data->>'name' AS name,
        COALESCE(p.data->'image_uris'->>'grid', p.data->'card_faces'->0->'image_uris'->>'grid') AS image
      FROM card_printing p
      WHERE p.set_code = s.code AND p.lang = 'en' AND p.data ? 'edhrec_rank'
        AND NOT COALESCE((p.data->>'reprint')::boolean, false)
        AND p.data->>'type_line' NOT LIKE 'Basic%'
      ORDER BY (p.data->>'edhrec_rank')::int,
        COALESCE((p.data->>'promo')::boolean, false),
        COALESCE((p.data->>'full_art')::boolean, false),
        (p.data ? 'frame_effects')
      LIMIT 1) top ON true
    WHERE s.code = ${code}`);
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
