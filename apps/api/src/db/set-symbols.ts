import { is, sql, type SQL } from "drizzle-orm";
import { PgAsyncTransaction } from "drizzle-orm/pg-core";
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

const SYMBOL_URI_PREFIX = "https://svgs.scryfall.io/sets/";
const SYMBOL_URI_PREFIX_AFTER = sql.raw(String(SYMBOL_URI_PREFIX.length + 1));
const SYMBOL_URI_PREFIX_LITERAL = sql.raw(`'${SYMBOL_URI_PREFIX}'`);
const SYMBOL_NAME_CHARS = sql.raw("'abcdefghijklmnopqrstuvwxyz0123456789_'");

// The file's name in the address Scryfall gives a set's symbol, which ends in a date.
// Equivalent to substring(uri from '^https://svgs[.]scryfall[.]io/sets/([a-z0-9_]+)[.]svg(?:[?]|$)')
// without per-row POSIX regex execution.
function setSymbolName(uri: SQL): SQL {
  const file = sql`split_part(substr(${uri}, ${SYMBOL_URI_PREFIX_AFTER}), '?', 1)`;
  return sql`CASE
    WHEN starts_with(${uri}, ${SYMBOL_URI_PREFIX_LITERAL})
      AND right(${file}, 4) = '.svg'
      AND length(${file}) > 4
      AND translate(left(${file}, -4), ${SYMBOL_NAME_CHARS}, '') = ''
    THEN left(${file}, -4)
  END`;
}

function setSymbolUrl(name: SQL, version: SQL): SQL {
  return sql`${sql.raw(`'${SET_SYMBOL_ROUTE}'`)} || ${name} || '.svg?v=' || ${version}`;
}

/** The path of our copy of a set's symbol from an already-fetched card_set.icon_svg_uri. */
export function setSymbolPathForUri(iconSvgUri: SQL): SQL {
  return sql`(
    SELECT ${setSymbolUrl(sql`${setSymbol.name}`, sql`${setSymbol.version}`)}
    FROM ${setSymbol}
    WHERE ${setSymbol.name} = ${setSymbolName(iconSvgUri)}
  )`;
}

/** @internal Exported for tests; card-page.ts resolves distinct sets via setSymbolPathForUri. */
export function setSymbolPath(setId: SQL): SQL {
  return sql`(
    SELECT ${setSymbolUrl(sql`${setSymbol.name}`, sql`${setSymbol.version}`)}
    FROM ${cardSet}
    CROSS JOIN LATERAL (
      SELECT split_part(substr(${cardSet.iconSvgUri}, ${SYMBOL_URI_PREFIX_AFTER}), '?', 1) AS file
      WHERE starts_with(${cardSet.iconSvgUri}, ${SYMBOL_URI_PREFIX_LITERAL})
    ) parsed
    JOIN ${setSymbol} ON ${setSymbol.name} = left(parsed.file, -4)
    WHERE ${cardSet.scryfallId} = ${setId}
      AND right(parsed.file, 4) = '.svg'
      AND length(parsed.file) > 4
      AND translate(left(parsed.file, -4), ${SYMBOL_NAME_CHARS}, '') = ''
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
        FROM (SELECT ${setSymbolName(sql`${cardSet.iconSvgUri}`)} AS name,
                ${cardSet.iconSvgUri} AS uri
              FROM ${cardSet} WHERE ${cardSet.missingSince} IS NULL) listed
        WHERE name IS DISTINCT FROM 'default' ${lacking}
        GROUP BY name, CASE WHEN name IS NULL THEN uri END
        ORDER BY name, uri`,
  );
}

// Bumped after an in-process import commits symbol changes so cached versioned SVGs
// re-read Postgres without a concurrent reader repopulating pre-commit data.
let symbolCacheGeneration = 0;

export function setSymbolCacheGeneration(): number {
  return symbolCacheGeneration;
}

export function invalidateSetSymbolCache(): void {
  symbolCacheGeneration++;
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
  // Inside a transaction, callers invalidate after commit (see importSetSymbols) so concurrent
  // readers seeing pre-commit rows cannot populate the new generation with stale SVGs.
  if (!is(tx, PgAsyncTransaction) && (added > 0 || changed > 0)) invalidateSetSymbolCache();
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

export async function readAllSetSymbols(
  db: Db,
  limit: number,
): Promise<{ name: string; svg: string; version: string }[]> {
  return db
    .select({ name: setSymbol.name, svg: setSymbol.svg, version: setSymbol.version })
    .from(setSymbol)
    .orderBy(setSymbol.name)
    .limit(limit);
}
