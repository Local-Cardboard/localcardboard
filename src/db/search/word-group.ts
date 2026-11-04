import type { SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import type { Db } from "@/db/query";
import type { Term } from "@/lib/search/reader";

// A group of search words built together, in a file of its own in src/db/search/
// (docs/agents/search-words.md). engine.ts lists every group in WORD_GROUPS and routes
// each word, and each is: word, to its group's condition. The words module has already
// turned away any value or comparison a group's words can't take.
export interface WordGroup {
  // Each word's condition: the SQL true of the printings the term matches.
  conditions?: Record<string, (term: Term, context: SearchContext) => SQL>;
  // Each is: word's condition, by its value as the words module lists it (`spotlight`,
  // not its alias `story`). has:x is is:x, and not:x is a negated is:x, so one
  // condition answers all three.
  isWords?: Record<string, (term: Term, context: SearchContext) => SQL>;
  // Checks only the database can make of a word's value, before it is searched. A list
  // is made in order, and the first that fails gives the reason.
  checks?: Record<
    string,
    (term: Term, context: SearchContext) => ValueCheck | ValueCheck[] | undefined
  >;
  // Why a word's term matches nothing, found as it is searched. Unlike a check's, the
  // term stays in the search, so `shop:nowhere or t:goblin` still finds the goblins
  // (decision 74). Undefined when the term may match something.
  keptWarnings?: Record<
    string,
    (db: Db, term: Term, context: SearchContext) => Promise<KeptWarning | undefined>
  >;
  // A copy word's two conditions (the fitting copy rule, copies.ts), and a copy is:
  // word's, by its value as for isWords. They make it a copy word.
  copyConditions?: Record<string, (term: Term) => CopyCondition>;
  copyIsWords?: Record<string, (term: Term) => CopyCondition>;
}

// Why a term search kept matches nothing: a shop: naming no listed shop, or only shops
// outside the search area (decision 74). A new kept warning adds its kind here.
export const KEPT_TERM_WARNINGS = ["no-such-shop", "outside-area"] as const;
export type KeptTermWarning = (typeof KEPT_TERM_WARNINGS)[number];

export interface KeptWarning {
  kind: KeptTermWarning;
  reason: string;
}

// What a copy word tests (decisions 65 and 68). Neither SQL may ever be null: a
// negated term is NOT of it, and NOT null leaves the row out.
export interface CopyCondition {
  // True of the pairs of a printing and one of its copies at a counted shop that the
  // term matches: it reads the copy through `copy` (copies.ts), and the printing, as
  // any word does, through cardPrinting.
  pair: SQL;
  // True of the printings the term matches, for a card with no fitting copy; or
  // NEEDS_A_COPY when the word can't be met without a copy.
  printing: SQL | typeof NEEDS_A_COPY;
}

// The printing side of a word that can't be met without a copy (shop:, shopprice): a
// card with no fitting copy never matches the term, with a minus sign or without
// (Ronny, Nov 1, 2026), though another part of an `or` can still find it. The engine
// searches it as null, the one null part allowed: NOT null is null, null OR x is x,
// and WHERE treats null as not met.
export const NEEDS_A_COPY = "needs a copy";

// What a search is given beside its text that a word's condition or check needs.
export interface SearchContext {
  // The IDs of the tags switched off (decision 63; tags.ts): data/hidden-tags.json's,
  // unless the search request gives others.
  hiddenTags: readonly string[];
  // The search area, when the search gives one (decision 74).
  area?: Area | undefined;
}

// The SQL that is true when the term's value is known, and the reason to give when it
// isn't.
export interface ValueCheck {
  known: SQL;
  reason: string;
}
