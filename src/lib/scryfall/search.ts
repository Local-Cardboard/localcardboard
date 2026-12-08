import type { HttpClient } from "@/lib/http-client";
import { parseOrThrow } from "@/lib/parse";
import { readSyntax, unpairedBracket } from "@/lib/search/reader";
import { z } from "zod";

export type Unique = "cards" | "art" | "prints";

export interface SearchOptions {
  unique?: Unique;
  includeExtras?: boolean;
  page?: number;
}

export function readUnique(value: string | undefined): Unique {
  if (value === "cards" || value === "art" || value === "prints") return value;
  throw new Error(`--unique takes cards, art or prints, not ${value ?? "nothing"}`);
}

// Our database holds only paper printings (decision 31), so a query searches paper
// cards only unless it names game: itself. game:paper is added with the query in
// brackets, where Scryfall refuses a display option (prefer:, order:, unique: and so
// on), so a query with one names game:paper itself. A query whose brackets don't pair,
// which Scryfall refuses as typed, takes game:paper before it with no
// brackets added: in them, a `)` that closes nothing would close the added `(`, and the
// added `)` a `(` left open, so `)t:legendary(` would pair (LOC-183).
export function inPaper(query: string): string {
  if (/(^|[\s(-])game[:=]/i.test(query)) return query;
  return unpairedBracket(readSyntax(query)) ? `game:paper ${query}` : `(${query}) game:paper`;
}

export interface FoundCard {
  name: string;
  printing: {
    scryfallId: string;
    setCode: string;
    collectorNumber: string;
    releasedAt: string;
    lang: string;
  };
}

export interface SearchAnswer {
  total: number;
  warnings: string[];
  cards: FoundCard[];
  hasMore?: true;
  details?: string;
  refused?: true;
}

export function idLine({
  name,
  printing,
}: {
  name: string;
  printing: { scryfallId: string; setCode: string; collectorNumber: string };
}): string {
  return `  ${printing.scryfallId}  ${printing.setCode} ${printing.collectorNumber}  ${name}`;
}

const answerShape = z.union([
  z.object({
    object: z.literal("list"),
    total_cards: z.number().int().nonnegative(),
    has_more: z.boolean().optional(),
    warnings: z.array(z.string()).nullish(),
    data: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        set: z.string(),
        collector_number: z.string(),
        released_at: z.string(),
        lang: z.string(),
      }),
    ),
  }),
  z.object({
    object: z.literal("error"),
    status: z.union([z.literal(400), z.literal(404)]),
    details: z.string(),
    warnings: z.array(z.string()).nullish(),
  }),
]);

// Scryfall answers a search that finds nothing with 404, and one it refuses (every
// term ignored) with 400, each with an error object carrying its details and warnings.
// Those are what a check is after, so both are read as answers.
const ANSWERS = [400, 404];

export async function searchScryfall(
  client: HttpClient,
  query: string,
  options: SearchOptions = {},
): Promise<SearchAnswer> {
  const url = new URL("https://api.scryfall.com/cards/search");
  url.searchParams.set("q", query);
  if (options.unique) url.searchParams.set("unique", options.unique);
  if (options.includeExtras) url.searchParams.set("include_extras", "true");
  if (options.page !== undefined) url.searchParams.set("page", String(options.page));

  const response = await client.getResponse(String(url), "application/json", ANSWERS);
  const answer = parseOrThrow(answerShape, await readAnswer(response), "Scryfall search");
  if (answer.object === "error") {
    return {
      total: 0,
      warnings: answer.warnings ?? [],
      cards: [],
      details: answer.details,
      ...(answer.status === 400 && { refused: true }),
    };
  }
  return {
    total: answer.total_cards,
    warnings: answer.warnings ?? [],
    cards: answer.data.map((card) => ({
      name: card.name,
      printing: {
        scryfallId: card.id,
        setCode: card.set,
        collectorNumber: card.collector_number,
        releasedAt: card.released_at,
        lang: card.lang,
      },
    })),
    ...(answer.has_more && { hasMore: true }),
  };
}

// Scryfall answers a query it can't read, such as one holding a NUL character, with
// HTTP 400 and an HTML page titled "Bad Request" instead of an error object (Nov 23 and
// 24, 2026). That is a refusal too, so a side-by-side run goes on past it. The page
// comes as text/html, and Scryfall's answers, its 400 error objects too, as
// application/json; charset=utf-8 (Nov 24, 2026).
async function readAnswer(response: Response): Promise<unknown> {
  const isJson = response.headers.get("content-type")?.startsWith("application/json");
  if (response.status === 400 && !isJson) {
    await response.body?.cancel();
    return { object: "error", status: 400, details: "Bad Request" };
  }
  return response.json();
}
