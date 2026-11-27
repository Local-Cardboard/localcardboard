import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseOrThrow } from "@/lib/parse";
import { z } from "zod";
import { createScryfallClient } from "./client";

// Asks Scryfall's search what it answers for a query, to check our search against it.
// Search is never called from the site (decision 58); this is for people and agents.

// Scryfall limits searches to 2 a second.
const SEARCH_GAP_MS = 500;

// Leave room for a second search process that claims the same timestamp.
export const GAP_BETWEEN_RUNS_MS = 1000;
export const SEARCH_STAMP = join(homedir(), ".cache", "localcardboard", "scryfall-last-search");

export type Unique = "cards" | "art" | "prints";

export interface SearchOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  unique?: Unique;
  includeExtras?: boolean;
  // From 1; Scryfall's first page when left out.
  page?: number;
}

export function readUnique(value: string | undefined): Unique {
  if (value === "cards" || value === "art" || value === "prints") return value;
  throw new Error(`--unique takes cards, art or prints, not ${value ?? "nothing"}`);
}

// Our database holds only paper printings (decision 31), so a query searches paper
// cards only unless it names game: itself. game:paper is added with the query in
// brackets, where Scryfall refuses a display option (prefer:, order:, unique: and so
// on), so a query with one names game:paper itself.
export function inPaper(query: string): string {
  return /(^|[\s(-])game[:=]/i.test(query) ? query : `(${query}) game:paper`;
}

// A card as Scryfall's search shows it, with the printing that stands for it, to check
// prefer: against.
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
  // The page's cards, in Scryfall's order.
  cards: FoundCard[];
  // Another page follows this one.
  hasMore?: true;
  // Why nothing matched, or why Scryfall refused the search.
  details?: string;
  // Scryfall refused the search (every term ignored), rather than finding nothing.
  refused?: true;
}

// A card as --ids prints it, on npm run scryfall:search and npm run search alike, so the
// two outputs compare line for line: the Scryfall ID, set and number of the printing
// that stands for it, then its name.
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

export async function searchScryfall(
  query: string,
  options: SearchOptions = {},
): Promise<SearchAnswer> {
  // Scryfall answers a search that finds nothing with 404, and one it refuses (every
  // term ignored) with 400, each with an error object carrying its details and
  // warnings. Those are what a check is after, so both are read as answers.
  const client = createScryfallClient({
    fetch: options.fetch,
    sleep: options.sleep,
    minApiIntervalMs: SEARCH_GAP_MS,
    answerStatuses: [400, 404],
  });
  const url = new URL("https://api.scryfall.com/cards/search");
  url.searchParams.set("q", query);
  if (options.unique) url.searchParams.set("unique", options.unique);
  if (options.includeExtras) url.searchParams.set("include_extras", "true");
  if (options.page !== undefined) url.searchParams.set("page", String(options.page));

  const response = await client.getResponse(String(url), "application/json");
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

export interface TurnOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

// Reserve a request time before sleeping so later runs can see the reservation.
// Simultaneous processes can read the same timestamp before either writes it.
export async function waitForTurn(
  stampPath: string,
  gapMs: number,
  options: TurnOptions = {},
): Promise<void> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const last = Number(await readFile(stampPath, "utf8").catch(() => "0")) || 0;
  const start = now();
  const slot = Math.max(start, last + gapMs);
  await mkdir(dirname(stampPath), { recursive: true });
  await writeFile(stampPath, String(slot));
  if (slot > start) await sleep(slot - start);
}
