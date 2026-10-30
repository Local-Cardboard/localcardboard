import { sql, type SQL } from "drizzle-orm";
import { rows, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import { readSearch, type Part, type SearchReading, type Term } from "@/lib/search/reader";
import type { Treatment } from "@/lib/search/words";
import { nameCondition } from "./names";

// The search engine's one entry point: search text in, one page of cards out (spec
// #35). It reads only our own database, never Scryfall (decision 58). Still to come:
// hiding extras (decision 59, #43), stock and the search area (decisions 60 and 74,
// #37), and decision 69's representative printing (#48).

export interface SearchRequest {
  text: string;
  // From 1.
  page?: number;
  pageSize?: number;
}

export interface SearchCard {
  // Null only for a reversible card whose sides are different cards (decision 47).
  oracleId: string | null;
  name: string;
  // The representative printing: the newest released one, until #48 brings decision 69's.
  printing: { scryfallId: string; setCode: string; collectorNumber: string; releasedAt: string };
}

// A stretch of the search text that search left out, and why.
export interface SearchWarning {
  text: string;
  kind: Exclude<Treatment["kind"], "searched"> | "skipped";
  reason: string;
}

export type Refusal = "too-long" | "empty" | "all-ignored" | "timed-out";

export type SearchResult =
  | {
      ok: true;
      cards: SearchCard[];
      // Every matching card, on every page.
      total: number;
      page: number;
      pageSize: number;
      warnings: SearchWarning[];
    }
  | { ok: false; refusal: Refusal; message: string; warnings: SearchWarning[] };

// Scryfall's page size, until M5 picks its own.
export const DEFAULT_PAGE_SIZE = 175;

// A search still running after this is stopped, so one search can't slow the shared
// server (decision 71).
const TIME_LIMIT_MS = 5_000;

export async function search(db: Db, request: SearchRequest): Promise<SearchResult> {
  const { text, page = 1, pageSize = DEFAULT_PAGE_SIZE } = request;
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError(`page ${page} of ${pageSize} cards isn't a page`);
  }

  const reading = readSearch(text);
  if (!reading.ok) {
    return { ok: false, refusal: "too-long", message: reading.message, warnings: [] };
  }
  const warnings = warningsFor(reading);
  const refuse = (refusal: Refusal, message: string): SearchResult => ({
    ok: false,
    refusal,
    message,
    warnings,
  });

  if (!reading.root && warnings.length === 0) {
    return refuse("empty", "Type something to search for.");
  }
  const filter = withoutIgnored(reading.root);
  if (!filter) {
    return refuse(
      "all-ignored",
      "Every search word was ignored, so there's nothing to search for.",
    );
  }

  try {
    const { cards, total } = await findCards(db, condition(filter), page, pageSize);
    return { ok: true, cards, total, page, pageSize, warnings };
  } catch (error) {
    if (!isStatementTimeout(error)) throw error;
    return refuse("timed-out", "This search took too long. Narrow your search and try again.");
  }
}

// Every ignored term and skipped stretch, in the order of the text.
function warningsFor(reading: SearchReading): SearchWarning[] {
  const found: { start: number; warning: SearchWarning }[] = [];
  for (const { span, treatment } of reading.terms) {
    if (treatment.kind === "searched") continue;
    const text = reading.text.slice(span.start, span.end);
    found.push({ start: span.start, warning: { text, ...treatment } });
  }
  for (const { span, text, reason } of reading.skipped) {
    found.push({ start: span.start, warning: { text, kind: "skipped", reason } });
  }
  return found.sort((a, b) => a.start - b.start).map(({ warning }) => warning);
}

// The part without its ignored terms; null when nothing is left. An ignored term
// drops out of an "or" as well as an "and", as on Scryfall.
function withoutIgnored(part: Part | null): Part | null {
  if (!part) return null;
  if (part.type === "term") return part.treatment.kind === "searched" ? part : null;
  const parts = part.parts.map(withoutIgnored).filter((kept) => kept !== null);
  return parts.length > 0 ? { ...part, parts } : null;
}

// Whether a printing matches the part.
function condition(part: Part): SQL {
  const test =
    part.type === "term"
      ? termCondition(part)
      : sql`(${sql.join(part.parts.map(condition), part.join === "or" ? sql` OR ` : sql` AND `)})`;
  return part.negated ? sql`NOT (${test})` : test;
}

function termCondition(term: Term): SQL {
  if (term.word === "name") return nameCondition(term);
  // Search leaves out every printing with a content warning, so nothing is left for
  // is:contentwarning to match (decision 49).
  if (term.word === "is" && term.value.toLowerCase() === "contentwarning") return sql`false`;
  throw new Error(`search has no condition for ${term.typed}:${term.value}`);
}

interface PageRow {
  total: number | string;
  // Null on the one row a page past the last returns, which carries only the total;
  // the other columns are null with it.
  scryfall_id: string | null;
  oracle_id: string | null;
  name: string;
  set_code: string;
  collector_number: string;
  released_at: string;
}

async function findCards(db: Db, where: SQL, page: number, pageSize: number) {
  return db.transaction(async (tx) => {
    // For this transaction only, so imports keep their own limits. One statement finds
    // the page and the total, so the limit covers the whole search.
    await tx.execute(sql`SELECT set_config('statement_timeout', ${String(TIME_LIMIT_MS)}, true)`);
    const found = await rows<PageRow>(
      tx,
      sql`
        WITH matching AS (
          SELECT scryfall_id, oracle_id, name, folded_name, set_code, collector_number,
            released_at, COALESCE(oracle_id, scryfall_id) AS card
          FROM ${cardPrinting}
          WHERE NOT ${cardPrinting.contentWarning} AND (${where})
        ),
        -- One printing per card: the newest released, else the newest preview.
        cards AS (
          SELECT DISTINCT ON (card) *
          FROM matching
          ORDER BY card, released_at > current_date, released_at DESC, set_code, collector_number
        ),
        -- Scryfall's name order (decision 70); the rest only settles ties.
        shown AS (
          SELECT * FROM cards
          ORDER BY folded_name COLLATE "C", name COLLATE "C", card
          LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
        )
        -- The total joined to the page, so a page past the last still has a row.
        SELECT counted.total, shown.scryfall_id, shown.oracle_id, shown.name, shown.set_code,
          shown.collector_number, shown.released_at::text AS released_at
        FROM (SELECT count(*) AS total FROM cards) AS counted
        LEFT JOIN shown ON true
        ORDER BY shown.folded_name COLLATE "C", shown.name COLLATE "C", shown.card`,
    );
    const cards = found.flatMap((row): SearchCard[] =>
      row.scryfall_id === null
        ? []
        : [
            {
              oracleId: row.oracle_id,
              name: row.name,
              printing: {
                scryfallId: row.scryfall_id,
                setCode: row.set_code,
                collectorNumber: row.collector_number,
                releasedAt: row.released_at,
              },
            },
          ],
    );
    return { cards, total: Number(found[0]?.total ?? 0) };
  });
}

// Postgres stops a statement past its timeout with "query_canceled" (57014). Drizzle
// wraps the driver's error in its own, so look through the causes.
function isStatementTimeout(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ((cause as { code?: unknown }).code === "57014") return true;
  }
  return false;
}
