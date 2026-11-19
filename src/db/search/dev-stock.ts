// Fills the development database with made-up stock, so the search command has
// something in stock to show. Made-up stock never reaches the live database
// (decision 66): this refuses any database not labelled as a development one, and
// any not reached through this machine's local socket. Label a development database
// once, when you create it; never label the live one:
//
//   psql -d localcardboard -c "COMMENT ON DATABASE localcardboard IS 'development'"
//   PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run dev-stock
//
// Run it after import:shops, import:scryfall and import:prices. Each run replaces the
// last run's made-up stock: each listed shop gets about one printing in 20, in the
// printing's first finish and language, Near Mint, 1 to 4 copies, at the market price
// plus a tenth when there is one. It writes each shop's made-up stock through the stock
// module, from the source "made-up", so the stock table's rules hold as for real stock.
// It is a development seeder, not an import, so it logs no run and doesn't use the
// shared import code.
import { sql } from "drizzle-orm";
import { connectForImport } from "@/db/client";
import { type Db, rows } from "@/db/query";
import { marketPrice } from "@/db/prices";
import { cardPrinting, type Finish, finishes, shop } from "@/db/schema";
import { type ShopStockLine, writeShopStock } from "@/db/stock";
import { getDatabaseUrl } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";

const SOURCE = "made-up";

// Why the database isn't this machine's local socket, or null when it is. postgres.js
// uses the URL's host when it has one, else PGHOST, else localhost over TCP.
export function developmentDatabaseProblem(
  url: string,
  env: Record<string, string | undefined>,
): string | null {
  const refusal = "made-up stock goes only into a database on this machine's local socket";
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return `${refusal}, and DATABASE_URL isn't a URL`;
  }
  if (host !== "") return `${refusal}, not ${host}`;
  if (!env.PGHOST?.startsWith("/")) return `${refusal}: set PGHOST to the socket's folder`;
  return null;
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

// Why the connected database mustn't take made-up stock, or null when it may.
export function databaseFactsProblem(facts: { localSocket: boolean; label: string | null }) {
  if (facts.label !== "development") {
    return "the database isn't labelled as a development one (its comment must be 'development')";
  }
  if (!facts.localSocket) return "connected over TCP, not the local socket";
  return null;
}

// The made-up stock described above, by shop slug: listed shops only, and printings
// that aren't missing.
async function pickMadeUpStock(db: Db): Promise<Map<string, ShopStockLine[]>> {
  const finish = sql`(${cardPrinting.data}->'finishes'->>0)`;
  const pick = sql`hashtext(${shop.slug} || ${cardPrinting.scryfallId}::text)`;
  const price = marketPrice(cardPrinting.scryfallId, finish);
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
        round(${price} * 1.1, 2)::text AS shop_price
      FROM ${shop}
      CROSS JOIN ${cardPrinting}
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

async function main() {
  const url = getDatabaseUrl();
  const problem = developmentDatabaseProblem(url, process.env);
  if (problem) throw new Error(problem);

  const connection = connectForImport();
  try {
    const db = connection.getSession();
    const connected = databaseFactsProblem(await readDatabaseFacts(db));
    if (connected) throw new Error(connected);

    const written = await db.transaction(async (tx) => {
      const picks = await pickMadeUpStock(tx);
      const shops = await rows<{ slug: string }>(tx, sql`SELECT ${shop.slug} AS slug FROM ${shop}`);
      const arrivedAt = new Date();
      let total = 0;
      // Every shop, so one no longer listed loses its earlier made-up stock.
      for (const { slug } of shops) {
        const lines = picks.get(slug) ?? [];
        total += await writeShopStock(tx, { shop: slug, source: SOURCE, arrivedAt, lines });
      }
      return total;
    });
    console.log(`dev-stock: ${written} made-up stock lines written`);
  } finally {
    await connection.close();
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
