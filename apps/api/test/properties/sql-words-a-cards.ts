import { sql } from "drizzle-orm";
import { rows } from "@/db/query";
import { prepareSqlSearch, search } from "@/db/search/engine";
import { cardPrinting } from "@/db/schema";
import { isShown } from "@/db/shown-printings";
import type { TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import { searchLine } from "../search-fixtures";

// Made-up printings for the property tests of the search words, and what a search finds
// among them on each path: the SQL the site falls back to, and the search daemon.

const shock = {
  ...(JSON.parse(searchLine("Shock")) as Record<string, unknown>),
  flavor_text: undefined,
};

// Printing number `n`, each a card of its own: Shock with `changes` on top. A key set to
// undefined is left out.
export function madeUp(n: number, changes: Record<string, unknown>): Record<string, unknown> {
  return {
    ...shock,
    id: syntheticId(n),
    oracle_id: `11111111-1111-4111-8111-${n.toString(16).padStart(12, "0")}`,
    collector_number: `s${n}`,
    ...changes,
  };
}

export const numberOf = (id: string) => Number.parseInt(id.slice(-12), 16);

export interface Found {
  found: number[];
  warnings: string[];
}

// Scryfall's layouts (https://scryfall.com/docs/api/layouts).
export const LAYOUTS = [
  ...["normal", "split", "flip", "transform", "modal_dfc", "meld", "leveler", "class", "case"],
  ...["saga", "adventure", "prepare", "mutate", "prototype", "battle", "planar", "scheme"],
  ...["vanguard", "token", "double_faced_token", "emblem", "augment", "host", "art_series"],
  ...["reversible_card", "front_card"],
];

export type Path = (text: string) => Promise<Found>;

// The printings the search's SQL condition is true of, by number.
export function onPostgres(database: TestDatabase): Path {
  return async (text) => {
    const prepared = await prepareSqlSearch((query) => query(database.db), text, {
      hiddenTags: [],
    });
    if (!prepared.ok) throw new Error(`${text}: refused (${prepared.message})`);
    const found = await rows<{ id: string }>(
      database.db,
      sql`SELECT ${cardPrinting.scryfallId} AS id FROM ${cardPrinting}
        WHERE ${isShown} AND ${prepared.printing}`,
    );
    return {
      found: found.map(({ id }) => numberOf(id)).sort((a, b) => a - b),
      warnings: prepared.warnings.map(({ reason }) => reason),
    };
  };
}

// The printings the search daemon finds, by number. LCB_SEARCH_FALLBACK is off, so no
// answer comes from Postgres.
export function onDaemon(database: TestDatabase): Path {
  return async (text) => {
    const everyPrinting = `${text} unique:prints include:extras include:unstocked`;
    const result = await search(database.db, { text: everyPrinting, pageSize: 1_000 });
    if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
    return {
      found: result.cards
        .map(({ printing }) => numberOf(printing.scryfallId))
        .sort((a, b) => a - b),
      warnings: result.warnings.map(({ reason }) => reason),
    };
  };
}

// A second reading of what a player types, one character at a time from the left, to test
// the site's own (src/db/fold.ts) against.

const PLAIN_MARKS: Record<string, string> = {
  ...{ "\u2011": "-", "–": "—", "‘": "'", "’": "'", "“": '"', "”": '"' },
};

// Two plain hyphens together are an em dash, and a non-breaking hyphen is one hyphen that
// pairs with none.
export function marksRead(typed: string): string {
  let read = "";
  for (let i = 0; i < typed.length; i += 1) {
    const mark = typed.charAt(i);
    const pair = mark === "-" && typed.charAt(i + 1) === "-";
    if (pair) i += 1;
    read += pair ? "—" : (PLAIN_MARKS[mark] ?? mark);
  }
  return read;
}

// Each `\` makes the character after it plain. Undefined when the last one has none.
export function escapesRead(typed: string): string | undefined {
  let read = "";
  let escaped = false;
  for (const character of typed) {
    if (escaped || character !== "\\") read += character;
    escaped = !escaped && character === "\\";
  }
  return escaped ? undefined : read;
}
