import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { holdsControlCharacter } from "@/db/fold";
import { cardPrinting, tag, tagging } from "@/db/schema";
import type { TagKind } from "@/lib/scryfall/shapes";
import type { Term } from "@/lib/search/reader";
import type { SearchContext, ValueCheck, WordGroup } from "./word-group";

// Function tags (#117) and art tags (#118), from Scryfall's tag files (decisions 57 and
// 63), as Scryfall's search matches them (research note scryfall-tags.md §8). The tags
// data/hidden-tags.json lists are switched off (#122; decision 63): the search's
// hidden tags, in its context.
export const tagWords: WordGroup = {
  conditions: {
    function: functionTagCondition,
    art: artTagCondition,
  },
  checks: {
    function: (term, { hiddenTags }) => tagCheck("function", term, hiddenTags),
    art: (term, { hiddenTags }) => tagCheck("art", term, hiddenTags),
  },
};

// `otag:burn` (and `function:`, `oracletag:`) finds the cards the tags it searches tag,
// through their oracle IDs, so every printing of such a card.
function functionTagCondition(term: Term, { hiddenTags }: SearchContext): SQL {
  const searched = searchedTags("function", term, hiddenTags);
  return sql`EXISTS (SELECT FROM ${tagging}
    WHERE ${tagging.oracleId} = ${cardPrinting.oracleId}
      AND ${tagging.tagId} IN (${searched}))`;
}

// A printing whose picture a tag searched tags, in artTagCondition.
const tagged = alias(cardPrinting, "tagged");

// `art:squirrel` (and `atag:`, `arttag:`) finds the printings whose pictures the tags it
// searches tag, through their illustration IDs, a two-faced printing's on either face
// (research note §6), so only the printings with such a picture. The tagged printings
// are found once for the whole search, not printing by printing: asked for each
// printing, art:squirrel took over 5 seconds on the full card database, and art:animal
// reaches over 13,000 pictures.
function artTagCondition(term: Term, { hiddenTags }: SearchContext): SQL {
  const searched = searchedTags("art", term, hiddenTags);
  return sql`${cardPrinting.scryfallId} IN (
    SELECT ${tagged.scryfallId} FROM ${cardPrinting} AS tagged,
      unnest(${tagged.illustrationIds}) AS picture (id)
    WHERE picture.id IN (SELECT ${tagging.illustrationId} FROM ${tagging}
      WHERE ${tagging.tagId} IN (${searched})))`;
}

// The IDs of the tags a term searches: those it names and every tag under them, down
// to the deepest level, as Scryfall's search does (#119; research note §4 and §8). A
// tag reached through two parents is listed once, and UNION, which drops a tag already
// listed, ends the walk on a loop, which Scryfall's files don't hold. Child tags are of
// their parent's kind, so this serves function and art tags alike. A hidden tag is
// walked through but not listed (#122): its own taggings drop out, and the tags under
// it still count, so art:animal reaches squirrel through a hidden mammal.
function searchedTags(kind: TagKind, term: Term, hiddenTags: readonly string[]): SQL {
  const named = namedTags(kind, term, hiddenTags);
  const shown = notHidden(sql`id`, hiddenTags);
  return sql`WITH RECURSIVE searched_tag (id) AS (
      ${named}
      UNION
      SELECT unnest(${tag.childIds}) FROM ${tag} JOIN searched_tag ON ${tag.id} = searched_tag.id
    )
    SELECT id FROM searched_tag WHERE ${shown}`;
}

// The IDs of the tags of `kind` the term's value names (#120): those with a slug, label
// or alias the same as the value once both are squashed, as Scryfall matches tag names
// (research note scryfall-tags.md §8). Hidden tags are left out (#122), so of tags that
// share a name only the others are searched.
function namedTags(kind: TagKind, term: Term, hiddenTags: readonly string[]): SQL {
  const value = squashed(sql`${term.value}::text`);
  const name = squashed(sql`name`);
  const shown = notHidden(tag.id, hiddenTags);
  const nameable = holdsControlCharacter(term.value) ? sql`FALSE` : sql`TRUE`;
  return sql`SELECT ${tag.id} FROM ${tag}
    WHERE ${tag.kind} = ${kind}
      AND ${nameable}
      AND ${shown}
      AND ${value} IN (
        SELECT ${name} FROM unnest(ARRAY[${tag.slug}, ${tag.label}] || ${tag.aliases}) AS name)`;
}

function notHidden(id: SQL | typeof tag.id, hiddenTags: readonly string[]): SQL {
  if (hiddenTags.length === 0) return sql`true`;
  const hidden = sql.join(
    hiddenTags.map((hiddenId) => sql`${hiddenId}::uuid`),
    sql`, `,
  );
  return sql`${id} NOT IN (${hidden})`;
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
// finds nothing, with no warning. A name whose every tag is hidden is ignored with a
// warning too, saying so (#122; decision 63); one that also names a tag not hidden
// searches that one, with no warning. The checks are made in order: any tag of that
// name, then one not hidden.
function tagCheck(kind: TagKind, term: Term, hiddenTags: readonly string[]): ValueCheck[] {
  return [
    {
      known: sql`EXISTS (${namedTags(kind, term, [])})`,
      reason: `no ${kind} tag is named "${term.value}"`,
    },
    {
      known: sql`EXISTS (${namedTags(kind, term, hiddenTags)})`,
      reason: `the ${kind} tag "${term.value}" is hidden`,
    },
  ];
}
