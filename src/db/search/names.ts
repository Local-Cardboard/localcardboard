import { sql, type SQL } from "drizzle-orm";
import { foldName, unaccentedLower } from "@/db/fold";
import { rows, withTimeLimit, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import { postgresPattern } from "@/lib/search/patterns";
import type { Part, Term } from "@/lib/search/reader";
import { searchable } from "./card-printings";

// Name words, as Scryfall matches them (research note §2). A plain word or a quoted
// phrase matches inside names, ignoring accents, capitals, spaces and punctuation, so
// `limdul` finds Lim-Dûl the Necromancer and `bolt` finds Boltwing Marauder. An exact
// name (`!`) is a whole name or one face's name, ignoring only accents and capitals,
// so `!wasteland` doesn't find Waste Land. A pattern runs over the whole name as
// written, faces joined by " // " and accents kept: on Scryfall
// name:/^lightning bolt$/ finds only Lightning Bolt, and name:/lim-dul/ nothing.
export function nameCondition(term: Term): SQL {
  if (term.form === "regex") {
    const pattern = postgresPattern(term.value);
    return sql`${cardPrinting.name} ~ ${pattern}`;
  }
  const value = sql`${term.value}::text`;
  if (term.exact) return sql`${cardPrinting.exactNames} @> ARRAY[${unaccentedLower(value)}]`;
  // A word with no letters or digits left would match every name; it matches none.
  const folded = foldName(value);
  return sql`(${folded} <> '' AND ${cardPrinting.foldedName} LIKE '%' || ${folded} || '%')`;
}

// "Did you mean" (decision 61, spec #35 user story 4). The search's typed name words:
// plain words and quoted phrases, not `name:`, `!` or a pattern, as Scryfall offers one
// only for these (`lightening -t:instant` gets "lightning", `name:lightening` and
// `!"lightening bolt"` nothing; Nov 2, 2026). Only those the whole search needs, in the
// "and" at its top or brackets in it: not negated, not in an "or".
function typedNameWords(part: Part): Term[] {
  if (part.type === "group") {
    return part.join === "and" && !part.negated ? part.parts.flatMap(typedNameWords) : [];
  }
  // Typed with no word before it, as `name:` is.
  const bare = part.word === "name" && part.typed === "";
  return bare && !part.exact && part.form !== "regex" && !part.negated ? [part] : [];
}

// A suggestion is at least this similar to the name words, by pg_trgm's similarity of
// their trigrams: `lightening bolt` is 0.72 from Lightning Bolt, `bonecrusher gaint`
// 0.64 from Bonecrusher Giant, while below it are mostly wrong guesses (`brainstrom`
// is 0.47 from Brainstone, `thrax` 0.44 from Thrash; Nov 2, 2026).
const SUGGESTION_SIMILARITY = 0.5;

// The lookup finds names through the folded name index, whose trigrams ignore word
// order and spaces less kindly: `boltlightening` is 0.37 inside `lightningbolt`, so
// the bar for being looked at is lower than for being suggested.
const LOOKUP_WORD_SIMILARITY = 0.3;

// The lookup takes about 0.15 s on the full card database (Nov 2, 2026), after a search
// that has taken up to its own 5 seconds, so it gets one second of its own.
const SUGGESTION_TIME_LIMIT_MS = 1_000;

// The name or face name most like the search's typed name words, among the printings
// `shown` allows, for a search that found no card at all; undefined without name words,
// when no name comes close enough, or when the words alone match a printing `shown`
// allows, as then the rest of the search found nothing, which no spelling fixes. A
// card's faces are each a name, so `emeritus of conflct` gets Emeritus of Conflict.
// Stopped past SUGGESTION_TIME_LIMIT_MS.
export async function suggestedName(db: Db, search: Part, shown: SQL): Promise<string | undefined> {
  const words = typedNameWords(search);
  if (words.length === 0) return undefined;
  const typedWords = words.map((word) => word.value).join(" ");
  const typed = sql`${typedWords}::text`;
  const spaced = unaccentedLower(typed);
  const folded = foldName(typed);
  const face = sql`face`;
  const spacedFace = unaccentedLower(face);
  const foldedFace = foldName(face);
  const score = sql`similarity(${spaced}, ${spacedFace})`;
  const faces = sql`unnest(string_to_array(${cardPrinting.name}, ' // ') || ${cardPrinting.name})`;
  const wordsMatch = sql.join(words.map(nameCondition), sql` AND `);
  const lookupSimilarity = String(LOOKUP_WORD_SIMILARITY);
  return withTimeLimit(db, SUGGESTION_TIME_LIMIT_MS, async (tx) => {
    await tx.execute(
      sql`SELECT set_config('pg_trgm.word_similarity_threshold', ${lookupSimilarity}, true)`,
    );
    const [best] = await rows<{ name: string }>(
      tx,
      sql`
        SELECT face AS name FROM (
          SELECT face, ${score} AS score
          FROM ${cardPrinting}, ${faces} AS face
          WHERE ${folded} <> '' AND ${folded} <% ${cardPrinting.foldedName}
            AND ${searchable} AND ${shown}
        ) AS candidates
        WHERE score >= ${SUGGESTION_SIMILARITY}
          AND NOT EXISTS (
            SELECT FROM ${cardPrinting} WHERE ${searchable} AND ${shown} AND ${wordsMatch})
        ORDER BY score DESC, ${foldedFace}, face
        LIMIT 1`,
    );
    return best?.name;
  });
}
