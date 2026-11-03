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

// Between the commands' searches, kept across runs through this file, a wider gap than
// the 2 a second Scryfall allows, so two sessions probing at once stay inside it.
export const GAP_BETWEEN_RUNS_MS = 1000;
export const SEARCH_STAMP = join(homedir(), ".cache", "localcardboard", "scryfall-last-search");

export type Unique = "cards" | "art" | "prints";

export interface SearchOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  unique?: Unique;
  includeExtras?: boolean;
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

export interface SearchAnswer {
  total: number;
  warnings: string[];
  // The first page's card names, in Scryfall's order.
  names: string[];
  // The printing that stands for each of them, "lea 161 (1993-08-05, en)", to check
  // prefer: against.
  printings: string[];
  // Why nothing matched, or why Scryfall refused the search.
  details?: string;
  // Scryfall refused the search (every term ignored), rather than finding nothing.
  refused?: true;
}

const answerShape = z.union([
  z.object({
    object: z.literal("list"),
    total_cards: z.number().int().nonnegative(),
    warnings: z.array(z.string()).nullish(),
    data: z.array(
      z.object({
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
  const fetchImpl = options.fetch ?? fetch;
  const client = createScryfallClient({
    fetch: refusalAsAnswer(fetchImpl),
    sleep: options.sleep,
    minApiIntervalMs: SEARCH_GAP_MS,
  });
  const url = new URL("https://api.scryfall.com/cards/search");
  url.searchParams.set("q", query);
  if (options.unique) url.searchParams.set("unique", options.unique);
  if (options.includeExtras) url.searchParams.set("include_extras", "true");

  const answer = parseOrThrow(answerShape, await client.getJson(String(url)), "Scryfall search");
  if (answer.object === "error") {
    return {
      total: 0,
      warnings: answer.warnings ?? [],
      names: [],
      printings: [],
      details: answer.details,
      ...(answer.status === 400 && { refused: true }),
    };
  }
  return {
    total: answer.total_cards,
    warnings: answer.warnings ?? [],
    names: answer.data.map((card) => card.name),
    printings: answer.data.map(
      (card) => `${card.set} ${card.collector_number} (${card.released_at}, ${card.lang})`,
    ),
  };
}

// Scryfall answers a search that finds nothing with 404, and one it refuses (every
// term ignored) with 400, each with an error object carrying its details and
// warnings. Those are what a check is after, so both are read as answers.
function refusalAsAnswer(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init);
    if (response.status !== 400 && response.status !== 404) return response;
    return new Response(await response.text(), { status: 200, headers: response.headers });
  };
}

export interface TurnOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

// Each run of the search command is its own process, so the gap between runs is
// kept through a file holding the time of the last claimed request. A run claims
// the next free slot before waiting, so a run starting meanwhile queues behind it.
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
