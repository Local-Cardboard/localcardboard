import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, tag, tagging } from "@/db/schema";
import type { TagKind } from "@/lib/scryfall/shapes";
import type { Term } from "@/lib/search/reader";
import type { ValueCheck, WordGroup } from "./word-group";

// Function tags (#117) and art tags (#118), from Scryfall's tag files (decisions 57 and
// 63), as Scryfall's search matches them (research note scryfall-tags.md §8).
export const tagWords: WordGroup = {
  conditions: {
    function: functionTagCondition,
    art: artTagCondition,
  },
  checks: {
    function: (term) => tagCheck("function", term),
    art: (term) => tagCheck("art", term),
  },
};

// `otag:burn` (and `function:`, `oracletag:`) finds the cards the tags it searches tag,
// through their oracle IDs, so every printing of such a card.
function functionTagCondition(term: Term): SQL {
  return sql`EXISTS (SELECT FROM ${tagging}
    WHERE ${tagging.oracleId} = ${cardPrinting.oracleId}
      AND ${tagging.tagId} IN (${searchedTags("function", term)}))`;
}

// `art:squirrel` (and `atag:`, `arttag:`) finds the printings whose pictures the tags it
// searches tag, through their illustration IDs, a two-faced printing's on either face
// (research note §6), so only the printings with such a picture. The tagged printings
// are found once for the whole search, not printing by printing: asked for each
// printing, art:squirrel took over 5 seconds on the full card database, and art:animal
// reaches over 13,000 pictures.
function artTagCondition(term: Term): SQL {
  return sql`${cardPrinting.scryfallId} IN (
    SELECT tagged.scryfall_id FROM ${cardPrinting} AS tagged,
      unnest(tagged.illustration_ids) AS picture (id)
    WHERE picture.id IN (SELECT ${tagging.illustrationId} FROM ${tagging}
      WHERE ${tagging.tagId} IN (${searchedTags("art", term)})))`;
}

// The IDs of the tags a term searches: those it names and every tag under them, down
// to the deepest level, as Scryfall's search does (#119; research note §4 and §8). A
// tag reached through two parents is listed once, and UNION, which drops a tag already
// listed, ends the walk on a loop, which Scryfall's files don't hold. Child tags are of
// their parent's kind, so this serves function and art tags alike.
function searchedTags(kind: TagKind, term: Term): SQL {
  return sql`WITH RECURSIVE searched_tag (id) AS (
      ${namedTags(kind, term)}
      UNION
      SELECT unnest(${tag.childIds}) FROM ${tag} JOIN searched_tag ON ${tag.id} = searched_tag.id
    )
    SELECT id FROM searched_tag`;
}

// The IDs of the tags of `kind` the term's value names (#120): those with a slug, label
// or alias the same as the value once both are squashed, as Scryfall matches tag names
// (research note scryfall-tags.md §8).
function namedTags(kind: TagKind, term: Term): SQL {
  return sql`SELECT ${tag.id} FROM ${tag}
    WHERE ${tag.kind} = ${kind}
      AND ${squashed(sql`${term.value}::text`)} IN (
        SELECT ${squashed(sql`name`)} FROM unnest(ARRAY[${tag.slug}, ${tag.label}] || ${tag.aliases}) AS name)`;
}

// A name lower-cased, its accents dropped and everything but letters and digits removed,
// letters in any alphabet: "Doppelgänger" and "doppel-ganger" are both "doppelganger",
// and 絶対領域 stays as it is. pg_c_utf8 gives every database Unicode's letters and case,
// whatever its locale (PGlite's is C), and NFD splits each accent off its letter.
function squashed(name: SQL): SQL {
  return sql`regexp_replace(lower(normalize(${name} COLLATE pg_c_utf8, NFD)), '[^[:alnum:]]', '', 'g')`;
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
