import type { SQL } from "drizzle-orm";
import type { Term } from "@/lib/search/reader";

// A group of search words built together, in a file of its own in src/db/search/
// (docs/agents/search-words.md). engine.ts lists every group in WORD_GROUPS and routes
// each word, and each is: word, to its group's condition. The words module has already
// turned away any value or comparison a group's words can't take.
export interface WordGroup {
  // Each word's condition: the SQL true of the printings the term matches.
  conditions?: Record<string, (term: Term) => SQL>;
  // Each is: word's condition, by its value as the words module lists it (`spotlight`,
  // not its alias `story`). has:x is is:x, and not:x is a negated is:x, so one
  // condition answers all three.
  isWords?: Record<string, (term: Term) => SQL>;
  // Checks only the database can make of a word's value, before it is searched.
  checks?: Record<string, (term: Term) => ValueCheck | undefined>;
}

// The SQL that is true when the term's value is known, and the reason to give when it
// isn't.
export interface ValueCheck {
  known: SQL;
  reason: string;
}
