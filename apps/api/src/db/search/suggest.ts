import { nameLettersAsRead } from "@/db/fold";
import type { Db } from "@/db/query";
import { readSearch, SPACE, type Part, type SearchReading, type Term } from "@/lib/search/reader";
import { planOf, type SuggestQuery } from "@/lib/search/suggest-plan";
import { rank, type Ranked } from "@/lib/search/suggest-rank";
import type { SuggestResponse } from "@/lib/search/suggest-types";
import { asNameWord, resolveSearchWord } from "@/lib/search/words";
import { throughDaemon } from "./daemon-client";
import { foldName, markedWords, nameAsSpaced } from "./daemon-ops";
import { suggestCandidates } from "./suggest-candidates";

const FEWEST_LETTERS = 2;

const DAEMON_TIME_LIMIT_MS = 5_000;

/** Ranks the names a typed text may mean, every one it read when `every` is set. */
export type Ranker = (query: SuggestQuery, every: boolean) => Promise<Ranked>;

const NOTHING: Ranked = { syntax: false, names: [], confident: false, readKeys: [] };

/**
 * Answer for a typed text that needs neither the database nor the search daemon:
 * search syntax, unreadable text, or fewer than two searchable letters.
 */
export function immediateSuggest(text: string): SuggestResponse | undefined {
  const query = queryOf(text);
  if (query === "syntax") return { mode: "syntax", query: text };
  if (query === null || query.typedFolded.length < FEWEST_LETTERS) {
    return { mode: "name", query: text, names: [], confident: false };
  }
  return undefined;
}

export async function suggest(db: Db, text: string): Promise<SuggestResponse> {
  const immediate = immediateSuggest(text);
  if (immediate) return immediate;
  const deadline = performance.now() + DAEMON_TIME_LIMIT_MS;
  return (await suggestFromDaemon(db, text, deadline)) ?? suggestFrom(postgresRanker(db), text);
}

export async function suggestFromDaemon(
  db: Db,
  text: string,
  deadline: number,
  pairedBudgetMs?: number,
  signal?: AbortSignal,
): Promise<SuggestResponse | undefined> {
  const immediate = immediateSuggest(text);
  if (immediate) return immediate;
  return throughDaemon(
    db,
    deadline,
    (daemon, reserveFallback, generation, until) =>
      suggestFrom(daemon.ranker(until, reserveFallback, generation), text),
    pairedBudgetMs,
    signal,
  );
}

async function suggestFrom(ranker: Ranker, text: string): Promise<SuggestResponse> {
  const query = queryOf(text);
  if (query === "syntax") return { mode: "syntax", query: text };
  const { syntax, names, confident } =
    query === null || query.typedFolded.length < FEWEST_LETTERS
      ? NOTHING
      : await ranker(query, false);
  if (syntax) return { mode: "syntax", query: text };
  return { mode: "name", query: text, names, confident };
}

/** The cards whose names the answer to a typed text read, listed or not. */
export async function cardsAnswerReads(db: Db, text: string): Promise<string[]> {
  if (immediateSuggest(text)) return [];
  const deadline = performance.now() + DAEMON_TIME_LIMIT_MS;
  const fromDaemon = await throughDaemon(db, deadline, (daemon, reserveFallback, generation) =>
    answerReadsFrom(daemon.ranker(deadline, reserveFallback, generation), text),
  );
  return fromDaemon ?? answerReadsFrom(postgresRanker(db), text);
}

async function answerReadsFrom(ranker: Ranker, text: string): Promise<string[]> {
  const query = queryOf(text);
  if (query === "syntax" || query === null || query.typedFolded.length < FEWEST_LETTERS) return [];
  const ranked = await ranker(query, true);
  return ranked.syntax ? [] : ranked.readKeys;
}

export function suggestWhileTyping(db: Db, text: string): Promise<SuggestResponse> {
  return suggestFrom(postgresRanker(db, "typing"), text);
}

function postgresRanker(db: Db, use: "once" | "typing" = "once"): Ranker {
  return async (query, every) => {
    if (query.typedFolded.length < FEWEST_LETTERS) return NOTHING;
    const plan = planOf(query);
    return rank(plan, await suggestCandidates(db, plan, every ? "all" : use, !every), every);
  };
}

// What the suggester reads of a typed text, null when the reader can't read it.
function queryOf(text: string): SuggestQuery | "syntax" | null {
  const reading = readSearch(text);
  if (!reading.ok) return null;
  const reads = howItReads(reading);
  if (reads === "syntax") return "syntax";
  const named = nameText(text, reading.terms);
  const typed = nameLettersAsRead(named);
  return {
    typedFolded: foldName(typed),
    typedSpaced: nameAsSpaced(typed),
    readWords: typed
      .split(SPACE)
      .map((word) => foldName(word))
      .filter((word) => word !== ""),
    markedWords: markedWords(named),
    joinedByOr: reads === "name if one fits",
  };
}

const READS = ["name", "name if one fits", "syntax"] as const;
type Reads = (typeof READS)[number];

const leastAName = (a: Reads, b: Reads): Reads =>
  READS[Math.max(READS.indexOf(a), READS.indexOf(b))]!;

function howItReads(reading: SearchReading): Reads {
  const { root, skipped, text } = reading;
  const joins = skipped.map(({ text }) => text.toLowerCase());
  if (reading.brackets.length > 0 || reading.unclosed !== "") return "syntax";
  if (text.includes("/") && text.split(SPACE).some((word) => /^\/+[^/]/.test(word))) {
    return "syntax";
  }
  if (!joins.every((join) => join === "and" || join === "or")) return "syntax";
  if (root === null) return joins.length === 0 ? "name" : "syntax";
  const reads = leastAName(partReads(root), joins.includes("or") ? "name if one fits" : "name");
  const worded = reading.terms.some(({ value }) => /[\p{L}\p{N}]/u.test(value));
  return reads === "name if one fits" && !worded ? "syntax" : reads;
}

function partReads(part: Part): Reads {
  if (part.type === "term") return isNameWord(part) ? "name" : "syntax";
  if (part.negated) return "syntax";
  const joined: Reads = part.join === "or" ? "name if one fits" : "name";
  return part.parts.map(partReads).reduce(leastAName, joined);
}

function isNameWord(typedTerm: Term): boolean {
  if (typedTerm.form !== "plain" || typedTerm.exact || typedTerm.negated) return false;
  // A term search reads as the name word of its whole text (asNameWord) is one, as on
  // Scryfall's autocomplete (LOC-169).
  const term = asNameWord(typedTerm) ?? typedTerm;
  const beforeColon = /^([^:]+):/.exec(term.value)?.[1];
  if (term.typed === "") return beforeColon === undefined || !resolveSearchWord(beforeColon);
  const unknown = !resolveSearchWord(term.typed) && !resolveSearchWord(term.word);
  return term.comparison === ":" && unknown;
}

function nameText(text: string, terms: Term[]): string {
  return terms.reduceRight((read, term) => {
    if (!asNameWord(term)) return read;
    const { start, end } = term.span;
    return `${read.slice(0, start)}${term.typed}${term.value}${read.slice(end)}`;
  }, text);
}
