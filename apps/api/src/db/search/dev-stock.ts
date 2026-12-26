import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { recordSearchChange } from "@/db/import-run";
import { joinableFinishMarketPrice } from "@/db/prices";
import { type Db, rows } from "@/db/query";
import { cardPrinting, type Finish, finishes, shop } from "@/db/schema";
import { MADE_UP_SOURCE, type ShopStockLine, writeShopStock } from "@/db/stock";
import { errorMessage } from "@/lib/error-message";

// postgres.js resolves the socket path before opening its first connection.
export function developmentDatabaseProblem(socketPath: string | false): string | null {
  if (socketPath && socketPath.startsWith("/")) return null;
  return "made-up stock goes only into a database on this machine's local socket";
}

// What the database says about itself: whether we reached it without a server address
// (a local socket), and its label (its comment), null when it has none. The label is a
// comment because its owner can always set one; a custom setting needs a superuser.
export async function readDatabaseFacts(
  db: Db,
): Promise<{ localSocket: boolean; label: string | null }> {
  const [facts] = await rows<{ local_socket: boolean; label: string | null }>(
    db,
    sql`SELECT inet_server_addr() IS NULL AS local_socket,
      shobj_description(oid, 'pg_database') AS label
      FROM pg_database WHERE datname = current_database()`,
  );
  return { localSocket: facts?.local_socket ?? false, label: facts?.label ?? null };
}

export function databaseFactsProblem(facts: { localSocket: boolean; label: string | null }) {
  if (facts.label !== "development") {
    return "the database isn't labelled as a development one (its comment must be 'development')";
  }
  if (!facts.localSocket) return "connected over TCP, not the local socket";
  return null;
}

async function pickMadeUpStock(db: Db): Promise<Map<string, ShopStockLine[]>> {
  const finish = sql`(${cardPrinting.finishes}->>0)`;
  const pick = sql`hashtext(${shop.slug} || ${cardPrinting.scryfallId}::text)`;
  const market = joinableFinishMarketPrice(cardPrinting, finish);
  const finishList = sql.join(
    finishes.map((name) => sql`${name}`),
    sql`, `,
  );
  const picked = await rows<{
    slug: string;
    scryfall_id: string;
    finish: Finish;
    lang: string;
    quantity: number;
    shop_price: string | null;
  }>(
    db,
    sql`SELECT ${shop.slug} AS slug, ${cardPrinting.scryfallId} AS scryfall_id,
        ${finish} AS finish, ${cardPrinting.lang} AS lang,
        1 + abs(${pick} / 20) % 4 AS quantity,
        round(${market.price} * 1.1, 2)::text AS shop_price
      FROM ${shop}
      CROSS JOIN ${cardPrinting}
      LEFT JOIN ${market.prices}
      -- A stock choice, not shown-printings.ts's rule: stock may sit on content-warning printings.
      WHERE ${shop.listed} AND ${cardPrinting.missingSince} IS NULL
        AND ${finish} IN (${finishList})
        AND ${pick} % 20 = 0`,
  );
  const byShop = new Map<string, ShopStockLine[]>();
  for (const line of picked) {
    const lines = byShop.get(line.slug) ?? [];
    lines.push({
      scryfallId: line.scryfall_id,
      finish: line.finish,
      condition: "near_mint",
      lang: line.lang,
      quantity: Number(line.quantity),
      shopPrice: line.shop_price,
    });
    byShop.set(line.slug, lines);
  }
  return byShop;
}

// Records the change as an import does, so searches leave a daemon that hasn't read it.
export async function writeMadeUpStock(tx: Db): Promise<number> {
  const picks = await pickMadeUpStock(tx);
  const shops = await rows<{ slug: string }>(tx, sql`SELECT ${shop.slug} AS slug FROM ${shop}`);
  const arrivedAt = new Date();
  let total = 0;
  for (const { slug } of shops) {
    const lines = picks.get(slug) ?? [];
    const written = await writeShopStock(tx, {
      shop: slug,
      source: MADE_UP_SOURCE,
      arrivedAt,
      lines,
    });
    if (written.kind !== "written") {
      throw new Error(`${slug}'s made-up stock wasn't written: it is ${written.kind}`);
    }
    total += written.lines;
  }
  await recordSearchChange(tx, "stock");
  return total;
}

async function main() {
  parseArgs({ options: {} });
  const db = getDb();
  try {
    const problem = developmentDatabaseProblem(db.$client.options.path);
    if (problem) throw new Error(problem);
    const written = await db.transaction(async (tx) => {
      const connected = databaseFactsProblem(await readDatabaseFacts(tx));
      if (connected) throw new Error(connected);
      return writeMadeUpStock(tx);
    });
    console.log(`dev-stock: ${written} made-up stock lines written`);
  } finally {
    await db.$client.end();
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(`dev-stock: ${errorMessage(error)}`);
    process.exit(1);
  }
}
