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
  copyConditions?: Record<string, (term: Term) => CopyCondition>;
  copyIsWords?: Record<string, (term: Term) => CopyCondition>;
}

export const KEPT_TERM_WARNINGS = ["no-such-shop", "outside-area"] as const;
export type KeptTermWarning = (typeof KEPT_TERM_WARNINGS)[number];

export interface KeptWarning {
  kind: KeptTermWarning;
  reason: string;
}

// What a copy word tests (decisions 65 and 68). Neither SQL may ever be null: a
// negated term is NOT of it, and NOT null leaves the row out.
export interface CopyCondition {
  pair: SQL;
  printing: SQL | typeof NEEDS_A_COPY;
}

export const NEEDS_A_COPY = "needs a copy";

export interface SearchContext {
  hiddenTags: readonly string[];
  area?: Area | undefined;
}

export interface ValueCheck {
  known: SQL;
  reason: string;
}
