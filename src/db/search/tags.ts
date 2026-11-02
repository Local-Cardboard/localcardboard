import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, tag, tagging } from "@/db/schema";
import type { TagKind } from "@/lib/scryfall/shapes";
import type { Term } from "@/lib/search/reader";
import type { ValueCheck, WordGroup } from "./word-group";

// Function tags (#117), from Scryfall's tag files (decisions 57 and 63), as Scryfall's
// search matches them (research note scryfall-tags.md §8).
export const tagWords: WordGroup = {
  conditions: {
    function: functionTagCondition,
  },
  checks: {
    function: (term) => tagCheck("function", term),
  },
};

// `otag:burn` (and `function:`, `oracletag:`) finds the cards the tags it searches tag,
// through their oracle IDs, so every printing of such a card.
function functionTagCondition(term: Term): SQL {
  return sql`EXISTS (SELECT FROM ${tagging}
    WHERE ${tagging.oracleId} = ${cardPrinting.oracleId}
      AND ${tagging.tagId} IN (${searchedTags("function", term)}))`;
}

// The IDs of the tags a term searches: those it names.
function searchedTags(kind: TagKind, term: Term): SQL {
  return namedTags(kind, term);
}

// The IDs of the tags of `kind` the term's value names: the one with that slug.
function namedTags(kind: TagKind, term: Term): SQL {
  return sql`SELECT ${tag.id} FROM ${tag} WHERE ${tag.kind} = ${kind} AND ${tag.slug} = ${term.value}`;
}

// A tag name we don't have is ignored with a warning, where Scryfall finds nothing and
// gives none (docs/agents/search-words.md step 2). A tag we have with no taggings
// finds nothing, with no warning.
function tagCheck(kind: TagKind, term: Term): ValueCheck {
  return {
    known: sql`EXISTS (${namedTags(kind, term)})`,
    reason: `no ${kind} tag is named "${term.value}"`,
  };
}
