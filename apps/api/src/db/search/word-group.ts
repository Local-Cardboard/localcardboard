import type { SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import type { TimedRead } from "@/db/query";
import type { Term } from "@/lib/search/reader";

export interface WordGroup {
  conditions?: Record<string, (term: Term, context: SearchContext) => SQL>;
  isWords?: Record<string, (term: Term, context: SearchContext) => SQL>;
  checks?: Record<
    string,
    (term: Term, context: SearchContext) => ValueCheck | ValueCheck[] | undefined
  >;
  keptWarnings?: Record<
    string,
    (read: TimedRead, term: Term, context: SearchContext) => Promise<KeptWarning | undefined>
  >;
  copyConditions?: Record<string, (term: Term, context: SearchContext) => CopyCondition>;
  copyIsWords?: Record<string, (term: Term, context: SearchContext) => CopyCondition>;
}

export const KEPT_TERM_WARNINGS = ["no-such-shop", "outside-area"] as const;
export type KeptTermWarning = (typeof KEPT_TERM_WARNINGS)[number];

export interface KeptWarning {
  kind: KeptTermWarning;
  reason: string;
}

// The warning for a shop: term no listed shop in the area matches, naming the shops it
// matches outside the area, nearest first.
export function missingShopWarning(
  value: string,
  area: Area | undefined,
  outside: { name: string; distanceMiles?: number }[],
): KeptWarning {
  if (!area || outside.length === 0) {
    return { kind: "no-such-shop", reason: `no shop matches "${value}"` };
  }
  const away = outside.map(
    ({ name, distanceMiles = 0 }) => `${name} is ${distanceMiles.toFixed(1)} miles away`,
  );
  const reason = `${away.join(", ")}, outside the ${Number(area.miles.toFixed(1))}-mile search area`;
  return { kind: "outside-area", reason };
}

// What a copy word tests. Neither SQL may ever be null: a
// negated term is NOT of it, and NOT null leaves the row out.
export interface CopyCondition {
  pair: SQL;
  printing: SQL | typeof NEEDS_A_COPY;
}

export const NEEDS_A_COPY = "needs a copy";

export interface FreshSearchFacts {
  cards: boolean;
  prices: boolean;
}

export interface SearchContext {
  narrowedByName?: boolean;
  underNegation?: boolean;
  // Positive art: / function: term values whose tag tree is small enough to beat a table
  // scan via card_printing_illustration_ids_idx (art) or card_printing_oracle_id_idx (function).
  narrowArtTags?: ReadonlySet<string>;
  narrowFunctionTags?: ReadonlySet<string>;
  hiddenTags: readonly string[];
  area?: Area | undefined;
  // For a statement about one card that reads cardTaggings (tags.ts) in place of the
  // tagging table: each tag word looks its tags up there instead of walking the tags.
  oneCard?: boolean;
  // Freshness of precomputed search fact side tables in the current read snapshot.
  // Undefined for callers that didn't check freshness (live SQL only).
  freshFacts?: FreshSearchFacts;
  // Known card types resolved once from card_type for collapsible OR groups of t: terms.
  knownTypes?: ReadonlySet<string>;
}

export interface ValueCheck {
  known: SQL;
  reason: string;
  // Optional boolean expression evaluated in the same check query when `known` is true
  // (e.g. whether a tag is narrow enough for an indexed plan), avoiding a second round trip.
  extra?: SQL;
}
