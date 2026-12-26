import { sql, type SQL } from "drizzle-orm";
import { holdsControlCharacter } from "@/db/fold";
import { cardPrinting, tag, tagging } from "@/db/schema";
import type { TagKind } from "@/lib/scryfall/shapes";
import type { Term } from "@/lib/search/reader";
import type { SearchContext, ValueCheck, WordGroup } from "./word-group";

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

function functionTagCondition(term: Term, context: SearchContext): SQL {
  const searched = searchedTags("function", term, context);
  if (context.narrowedByName || term.negated || context.underNegation || context.oneCard) {
    return sql`(${cardPrinting.oracleId} IN (SELECT ${tagging.oracleId} FROM ${tagging}
      WHERE ${tagging.oracleId} IS NOT NULL AND ${tagging.tagId} = ANY(ARRAY(${searched})))) IS TRUE`;
  }
  const oracles = sql`SELECT DISTINCT ${tagging.oracleId} FROM ${tagging}
    WHERE ${tagging.oracleId} IS NOT NULL AND ${tagging.tagId} = ANY(ARRAY(${searched}))`;
  return sql`(${cardPrinting.oracleId} IS NOT NULL AND ${cardPrinting.oracleId} = ANY(ARRAY(${oracles})))`;
}

// Positive art: terms probe card_printing_illustration_ids_idx with && against a
// deduplicated array built once via tagging_art_idx. Negated, name-narrowed and one-card
// searches keep the hashed IN check so each printing tests in O(1).
function artTagCondition(term: Term, context: SearchContext): SQL {
  const searched = searchedTags("art", term, context);
  if (context.narrowedByName || term.negated || context.underNegation || context.oneCard) {
    return sql`EXISTS (SELECT FROM unnest(${cardPrinting.illustrationIds}) AS picture (id)
      WHERE (picture.id IN (SELECT ${tagging.illustrationId} FROM ${tagging}
        WHERE ${tagging.tagId} = ANY(ARRAY(${searched})) AND ${tagging.illustrationId} IS NOT NULL)) IS TRUE)`;
  }
  const illustrations = sql`SELECT DISTINCT ${tagging.illustrationId} FROM ${tagging}
    WHERE ${tagging.tagId} = ANY(ARRAY(${searched})) AND ${tagging.illustrationId} IS NOT NULL`;
  return sql`${cardPrinting.illustrationIds} && ARRAY(${illustrations})`;
}

// The IDs of the tags a term searches: those it names and every tag under them, down
// to the deepest level, as Scryfall's search does (#119; research note §4 and §8). A
// tag reached through two parents is listed once, and UNION, which drops a tag already
// listed, ends the walk on a loop, which Scryfall's files don't hold. Child tags are of
// their parent's kind, so this serves function and art tags alike. A hidden tag is
// walked through but not listed (#122): its own taggings drop out, and the tags under
// it still count, so art:animal reaches squirrel through a hidden mammal.
function searchedTags(kind: TagKind, term: Term, { hiddenTags, oneCard }: SearchContext): SQL {
  const named = namedTags(kind, term, hiddenTags);
  if (oneCard) return named; // cardTaggings has walked the tags.
  const shown = notHidden(sql`id`, hiddenTags);
  return sql`WITH RECURSIVE searched_tag (id) AS (
      ${named}
      UNION
      SELECT child.id
      FROM searched_tag
      CROSS JOIN LATERAL (SELECT ${tag.childIds} FROM ${tag} WHERE ${tag.id} = searched_tag.id LIMIT 1) AS t
      CROSS JOIN LATERAL unnest(t.child_ids) AS child (id)
    )
    SELECT id FROM searched_tag WHERE ${shown}`;
}

// The taggings of the card whose printings are in scope, to read in place of the tagging
// table (SearchContext's oneCard). Each is listed under every tag the search names that
// reaches it, by the walk searchedTags describes. Card pages share one connection, so
// this walks the tags and reads their taggings once, however many tag terms a search
// repeats and however each spells its tag. It starts from the tags namedTags gives for
// the terms that are searched, so an ignored term costs nothing. ARRAY, IS NOT NULL and
// IS TRUE are as in artTagCondition. Without DISTINCT, a database with no statistics
// expected too many taggings to hash, and each printing read them all again for each term.
export function cardTaggings(
  terms: readonly Term[],
  { hiddenTags, oneCard }: SearchContext,
): SQL | undefined {
  if (!oneCard) return undefined;
  const named: SQL[] = [];
  let hasFunction = false;
  let hasArt = false;
  for (const kind of ["function", "art"] as const) {
    const asked = terms.filter((term) => term.word === kind && term.treatment.kind === "searched");
    if (asked.length === 0) continue;
    if (kind === "function") hasFunction = true;
    else hasArt = true;
    const typed = sql.join(
      [...new Set(asked.map(({ value }) => value))].map((value) => sql`${value}::text`),
      sql`, `,
    );
    const names = sql`ARRAY(SELECT ${squashed(sql`name`)} FROM unnest(ARRAY[${typed}]) AS name)`;
    named.push(sql`(${tag.kind} = ${kind} AND ${tag.squashedNames} && ${names})`);
  }
  if (named.length === 0) return undefined;
  const reached = sql`SELECT id FROM searched_tag WHERE ${notHidden(sql`id`, hiddenTags)}`;
  const branches: SQL[] = [];
  if (hasFunction) {
    branches.push(sql`
      SELECT ${tagging.tagId}, ${tagging.oracleId}, NULL::uuid AS illustration_id FROM ${tagging}
      WHERE ${tagging.tagId} = ANY(ARRAY(${reached})) AND ${tagging.oracleId} IS NOT NULL
        AND (${tagging.oracleId} IN (SELECT ${cardPrinting.oracleId} FROM ${cardPrinting})) IS TRUE`);
  }
  if (hasArt) {
    branches.push(sql`
      SELECT ${tagging.tagId}, NULL::uuid AS oracle_id, ${tagging.illustrationId} FROM ${tagging}
      WHERE ${tagging.tagId} = ANY(ARRAY(${reached})) AND ${tagging.illustrationId} IS NOT NULL
        AND (${tagging.illustrationId} IN (
          SELECT unnest(${cardPrinting.illustrationIds}) FROM ${cardPrinting})) IS TRUE`);
  }
  return sql`WITH RECURSIVE searched_tag (named_id, id) AS (
      SELECT ${tag.id}, ${tag.id} FROM ${tag}
      WHERE (${sql.join(named, sql` OR `)}) AND ${notHidden(tag.id, hiddenTags)}
      UNION
      SELECT searched_tag.named_id, child.id
      FROM searched_tag
      CROSS JOIN LATERAL (SELECT ${tag.childIds} FROM ${tag} WHERE ${tag.id} = searched_tag.id LIMIT 1) AS t
      CROSS JOIN LATERAL unnest(t.child_ids) AS child (id)
    )
    SELECT DISTINCT searched_tag.named_id AS tag_id, of_card.oracle_id, of_card.illustration_id
    FROM (${sql.join(branches, sql` UNION ALL `)}) AS of_card
    JOIN searched_tag ON searched_tag.id = of_card.tag_id`;
}

// The IDs of the tags of `kind` the term's value names (#120): those with a slug, label
// or alias the same as the value once both are squashed, as Scryfall matches tag names.
// Hidden tags are left out (#122), so of tags that
// share a name only the others are searched.
function namedTags(kind: TagKind, term: Term, hiddenTags: readonly string[]): SQL {
  const value = squashed(sql`${term.value}::text`);
  const shown = notHidden(tag.id, hiddenTags);
  const nameable = holdsControlCharacter(term.value) ? sql`FALSE` : sql`TRUE`;
  return sql`SELECT ${tag.id} FROM ${tag}
    WHERE ${tag.kind} = ${kind}
      AND ${nameable}
      AND ${shown}
      AND ${tag.squashedNames} @> ARRAY[${value}]`;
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
// and 絶対領域 stays as it is. Stored tag names (tag.squashed_names) and typed values
// both go through squashed_tag_name, which uses pg_c_utf8 so every database shares
// Unicode's letters and case, whatever its locale (PGlite's is C). A change to that
// rule needs a migration that replaces the function and writes every tag's stored names
// again: Postgres does not recompute a stored column when its function changes.
function squashed(name: SQL): SQL {
  return sql`squashed_tag_name(${name})`;
}

function tagCheck(kind: TagKind, term: Term, hiddenTags: readonly string[]): ValueCheck[] {
  const missing: ValueCheck = {
    known: sql`EXISTS (${namedTags(kind, term, [])})`,
    reason: `no ${kind} tag is named "${term.value}"`,
  };
  if (hiddenTags.length === 0) return [missing];
  return [
    missing,
    {
      known: sql`EXISTS (${namedTags(kind, term, hiddenTags)})`,
      reason: `the ${kind} tag "${term.value}" is hidden`,
    },
  ];
}
