// Throwaway (prototype only): sets and shops for the palette's Sets and Shops pills.
// Sets from card_set, shops from data/shops.json; a plain name match, no ranking work.
// ?recommended=1 gives what the pill recommends before anything is typed: the five newest
// main sets, or every listed shop with its hours (the palette orders them by open now).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";

type Shop = {
  slug: string;
  name: string;
  street: string;
  city: string;
  state: string;
  phone: string;
  listed: boolean;
  hours: Record<string, [string, string][]>;
  timeZone: string;
};

const shopItem = (s: Shop) => ({
  key: s.slug,
  name: s.name,
  street: s.street,
  place: `${s.city}, ${s.state}`,
  phone: s.phone,
});

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope");
  const q = (url.searchParams.get("q") ?? "").trim();
  const headers = { "Cache-Control": "no-store" };
  if (url.searchParams.get("recommended"))
    return Response.json(await recommended(scope), { headers });
  if (!q) return Response.json([], { headers });
  if (scope === "shops") {
    const shops = await readShops();
    const found = shops
      .filter((s) => s.listed !== false && s.name.toLowerCase().includes(q.toLowerCase()))
      .slice(0, 10)
      .map(shopItem);
    return Response.json(found, { headers });
  }
  const like = `%${q}%`;
  const rows = await getDb().execute(sql`
    SELECT code, name, released_at::text AS released, (data->>'card_count')::int AS cards, icon_svg_uri AS symbol
    FROM card_set
    WHERE missing_since IS NULL AND (name ILIKE ${like} OR code ILIKE ${q})
    ORDER BY (code ILIKE ${q}) DESC, (name ILIKE ${`${q}%`}) DESC, released_at DESC NULLS LAST
    LIMIT 10`);
  const found = (
    rows as unknown as {
      code: string;
      name: string;
      released: string | null;
      cards: number | null;
      symbol: string;
    }[]
  ).map((r) => ({
    key: r.code,
    name: r.name,
    code: r.code,
    released: r.released,
    cards: r.cards,
    symbol: r.symbol,
  }));
  return Response.json(found, { headers });
}

async function readShops(): Promise<Shop[]> {
  return JSON.parse(await readFile(join(process.cwd(), "data/shops.json"), "utf8")) as Shop[];
}

async function recommended(scope: string | null) {
  if (scope === "shops") {
    return (await readShops())
      .filter((s) => s.listed !== false)
      .map((s) => ({ ...shopItem(s), hours: s.hours, timeZone: s.timeZone }));
  }
  const rows = await getDb().execute(sql`
    SELECT code, name, released_at::text AS released, (data->>'card_count')::int AS cards, icon_svg_uri AS symbol
    FROM card_set
    WHERE missing_since IS NULL AND released_at <= current_date
      AND set_type IN ('expansion', 'core', 'masters', 'draft_innovation')
      AND NOT COALESCE((data->>'digital')::boolean, false)
    ORDER BY released_at DESC
    LIMIT 5`);
  return (
    rows as unknown as {
      code: string;
      name: string;
      released: string | null;
      cards: number | null;
      symbol: string;
    }[]
  ).map((r) => ({
    key: r.code,
    name: r.name,
    code: r.code,
    released: r.released,
    cards: r.cards,
    symbol: r.symbol,
  }));
}
