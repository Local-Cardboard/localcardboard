// Throwaway (prototype only): one printing's picture and set for a card key, so the
// palette can show the card. A simplified pick, not decision 69's representative printing.
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { cardPrinting } from "@/db/schema";
import { isOfCard, isShown } from "@/db/shown-printings";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const key = url.searchParams.get("key") ?? "";
  const face = url.searchParams.get("face") ?? "";
  if (!UUID.test(key)) return Response.json(null, { headers });
  const rows = await getDb().execute(sql`
    WITH pick AS (
      SELECT ${cardPrinting.data} AS data, ${cardPrinting.setCode} AS set_code
      FROM ${cardPrinting}
      WHERE ${isShown} AND ${isOfCard(key)}
      ORDER BY (${cardPrinting.lang} = 'en') DESC,
        COALESCE((${cardPrinting.data}->>'digital')::boolean, false),
        (${cardPrinting.releasedAt} <= current_date) DESC,
        (${cardPrinting.data}->>'set_type' IN ('core', 'expansion', 'draft_innovation', 'masters', 'commander')) DESC,
        COALESCE((${cardPrinting.data}->>'promo')::boolean, false),
        COALESCE((${cardPrinting.data}->>'full_art')::boolean, false),
        (${cardPrinting.data} ? 'frame_effects'),
        (${cardPrinting.data}->>'border_color' = 'black') DESC,
        ${cardPrinting.highresImage} DESC,
        ${cardPrinting.releasedAt} DESC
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
    { headers },
  );
}
