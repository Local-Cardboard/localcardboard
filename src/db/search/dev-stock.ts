// Fills the development database with made-up stock, so the search command has
// something in stock to show. Made-up stock never reaches the live database
// (decision 66): this refuses any database but this machine's own, reached through
// its local socket, as the live server's jobs never are (they connect over TCP).
//
//   PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run dev-stock
//
// Run it after import:shops, import:scryfall and import:prices. Each run replaces the
// last run's made-up stock: each listed shop gets about one printing in 20, in the
// printing's first finish and language, Near Mint, 1 to 4 copies, at the market price
// plus a tenth when there is one. It is a development seeder, not an import, so it
// logs no run and doesn't use the shared import code.
import { sql } from "drizzle-orm";
import { connectForImport } from "@/db/client";
import { rows } from "@/db/query";
import { cardPrice, cardPrinting, finishes, shop, stockLine } from "@/db/schema";
import { getDatabaseUrl } from "@/lib/env";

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

async function main() {
  const url = getDatabaseUrl();
  const problem = developmentDatabaseProblem(url, process.env);
  if (problem) throw new Error(problem);

  const db = connectForImport();
  try {
    // The server's own word for it: no server address means a local socket.
    const [connection] = await rows<{ local_socket: boolean }>(
      db,
      sql`SELECT inet_server_addr() IS NULL AS local_socket`,
    );
    if (!connection?.local_socket) throw new Error("connected over TCP, not the local socket");

    const written = await db.transaction(async (tx) => {
      await tx.execute(sql`DELETE FROM ${stockLine} WHERE ${stockLine.source} = ${SOURCE}`);
      const finish = sql`(${cardPrinting.data}->'finishes'->>0)`;
      const pick = sql`hashtext(${shop.slug} || ${cardPrinting.scryfallId}::text)`;
      const finishList = sql.join(
        finishes.map((name) => sql`${name}`),
        sql`, `,
      );
      return rows<{ count: number | string }>(
        tx,
        sql`
          WITH inserted AS (
            INSERT INTO ${stockLine} (shop_id, scryfall_id, finish, condition, lang, quantity,
              in_stock, shop_price, source)
            SELECT ${shop.id}, ${cardPrinting.scryfallId}, ${finish}, 'near_mint',
              ${cardPrinting.lang}, 1 + abs(${pick} / 20) % 4, true,
              round(${cardPrice.price} * 1.1, 2), ${SOURCE}
            FROM ${shop}
            CROSS JOIN ${cardPrinting}
            LEFT JOIN ${cardPrice} ON ${cardPrice.scryfallId} = ${cardPrinting.scryfallId}
              AND ${cardPrice.provider} = 'tcgplayer' AND ${cardPrice.finish} = ${finish}
            WHERE ${shop.listed} AND ${cardPrinting.missingSince} IS NULL
              AND ${finish} IN (${finishList})
              AND ${pick} % 20 = 0
            RETURNING 1
          )
          SELECT count(*) AS count FROM inserted`,
      );
    });
    console.log(`dev-stock: ${Number(written[0]?.count ?? 0)} made-up stock lines written`);
  } finally {
    await db.$client.end();
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(`dev-stock: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
