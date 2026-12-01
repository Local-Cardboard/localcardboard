// Throwaway (prototype only): one printing's picture and set for a card key, so the
// palette can show the card. A simplified pick, not decision 69's representative printing.
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const key = url.searchParams.get("key") ?? "";
  const face = url.searchParams.get("face") ?? "";
  const rows = await getDb().execute(sql`
    WITH pick AS (
      SELECT data, set_code FROM card_printing
      WHERE COALESCE(oracle_id, scryfall_id) = ${key}::uuid
      ORDER BY (lang = 'en') DESC,
        COALESCE((data->>'digital')::boolean, false),
        (released_at <= current_date) DESC,
        (data->>'set_type' IN ('core', 'expansion', 'draft_innovation', 'masters', 'commander')) DESC,
        COALESCE((data->>'promo')::boolean, false),
        COALESCE((data->>'full_art')::boolean, false),
        (data ? 'frame_effects'),
        (data->>'border_color' = 'black') DESC,
        highres_image DESC,
        released_at DESC
      LIMIT 1)
    SELECT set_code, data->>'set_name' AS set_name,
      COALESCE(
        (SELECT f->'image_uris'->>'grid' FROM jsonb_array_elements(data->'card_faces') f
          WHERE f->>'name' = ${face} AND f ? 'image_uris' LIMIT 1),
        data->'image_uris'->>'grid',
        data->'card_faces'->0->'image_uris'->>'grid') AS image
    FROM pick`);
  const row = rows[0] as { set_code: string; set_name: string; image: string | null } | undefined;
  return Response.json(
    row ? { setCode: row.set_code, setName: row.set_name, image: row.image } : null,
    { headers: { "Cache-Control": "no-store" } },
  );
}
