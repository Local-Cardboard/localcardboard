import { sql, type SQL } from "drizzle-orm";
import { rows, type Db } from "./query";
import { cardSet, setSymbol } from "./schema";
import type { StagingTable } from "./staging";

export const SET_SYMBOL_ROUTE = "/api/set-symbols/";

export const SET_SYMBOL_STAGING = {
  symbols: {
    name: "set_symbol_staging",
    columns: { name: "text", svg: "text" },
    primaryKey: "name",
  },
} as const satisfies Record<string, StagingTable>;

// The file's name in the address Scryfall gives a set's symbol, which ends in a date.
const symbolName = (uri: SQL) =>
  sql`substring(${uri} from '^https://svgs[.]scryfall[.]io/sets/([a-z0-9_]+)[.]svg(?:[?]|$)')`;

/** The path of our copy of a set's symbol, or null when we have none. */
export function setSymbolPath(setId: SQL): SQL {
  return sql`(
    SELECT ${sql.raw(`'${SET_SYMBOL_ROUTE}'`)} || ${setSymbol.name} || '.svg?v=' || ${setSymbol.version}
    FROM ${cardSet} JOIN ${setSymbol} ON ${setSymbol.name} = ${symbolName(sql`${cardSet.iconSvgUri}`)}
    WHERE ${cardSet.scryfallId} = ${setId}
  )`;
}

export interface WantedSymbol {
  // Null when the address isn't in the form we know.
  name: string | null;
  uri: string;
}

// Scryfall gives sets without a symbol of their own a stand-in named default.
export function readWantedSymbols(db: Db, { force }: { force: boolean }): Promise<WantedSymbol[]> {
  const lacking = force
    ? sql``
    : sql`AND NOT EXISTS (SELECT FROM ${setSymbol} WHERE ${setSymbol.name} = listed.name)`;
  return rows<WantedSymbol>(
    db,
    sql`SELECT name, min(uri) AS uri
        FROM (SELECT ${symbolName(sql`${cardSet.iconSvgUri}`)} AS name,
                ${cardSet.iconSvgUri} AS uri
              FROM ${cardSet} WHERE ${cardSet.missingSince} IS NULL) listed
        WHERE name IS DISTINCT FROM 'default' ${lacking}
        GROUP BY name, CASE WHEN name IS NULL THEN uri END
        ORDER BY name, uri`,
  );
}

// Bumped whenever an in-process import updates existing symbols so any cached versioned SVG
// in this process re-reads Postgres and returns no-cache for superseded ?v= addresses.
let symbolCacheGeneration = 0;

export function setSymbolCacheGeneration(): number {
  return symbolCacheGeneration;
}

export async function saveSetSymbols(tx: Db): Promise<{ added: number; changed: number }> {
  const staging = sql.identifier(SET_SYMBOL_STAGING.symbols.name);
  const saved = await rows<{ added: boolean }>(
    tx,
    sql`INSERT INTO ${setSymbol} AS stored (name, svg) SELECT name, svg FROM ${staging}
        ON CONFLICT (name) DO UPDATE SET svg = excluded.svg, updated_at = now()
          WHERE stored.svg <> excluded.svg
        RETURNING xmax = 0 AS added`,
  );
  const added = saved.filter((row) => row.added).length;
  const changed = saved.length - added;
  if (changed > 0) symbolCacheGeneration++;
  return { added, changed };
}

export async function readSetSymbol(
  db: Db,
  name: string,
): Promise<{ svg: string; version: string } | undefined> {
  const [found] = await db
    .select({ svg: setSymbol.svg, version: setSymbol.version })
    .from(setSymbol)
    .where(sql`${setSymbol.name} = ${name}`);
  return found;
}
