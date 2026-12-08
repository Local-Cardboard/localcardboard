import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import type { ShopEntry } from "@/lib/shop-file";

const shopItem = (s: ShopEntry) => ({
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
  const found = await findSets(
    sql`(name ILIKE ${`%${q}%`} OR code ILIKE ${q})`,
    sql`(code ILIKE ${q}) DESC, (name ILIKE ${`${q}%`}) DESC, released_at DESC NULLS LAST`,
    10,
  );
  return Response.json(found, { headers });
}

async function readShops(): Promise<ShopEntry[]> {
  return JSON.parse(await readFile(join(process.cwd(), "data/shops.json"), "utf8")) as ShopEntry[];
}

async function findSets(filter: SQL, order: SQL, limit: number) {
  const rows = (await getDb().execute(sql`
    SELECT code, name, released_at::text AS released, (data->>'card_count')::int AS cards, icon_svg_uri AS symbol
    FROM card_set
    WHERE missing_since IS NULL AND ${filter}
    ORDER BY ${order}
    LIMIT ${limit}`)) as unknown as {
    code: string;
    name: string;
    released: string | null;
    cards: number | null;
    symbol: string;
  }[];
  return rows.map((r) => ({ key: r.code, ...r }));
}

async function recommended(scope: string | null) {
  if (scope === "shops") {
    return (await readShops())
      .filter((s) => s.listed !== false)
      .map((s) => ({ ...shopItem(s), hours: s.hours, timeZone: s.timeZone }));
  }
  return findSets(
    sql`released_at <= current_date
      AND set_type IN ('expansion', 'core', 'masters', 'draft_innovation')
      AND NOT COALESCE((data->>'digital')::boolean, false)`,
    sql`released_at DESC`,
    5,
  );
}
