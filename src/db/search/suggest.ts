import { sql } from "drizzle-orm";
import { cardName } from "@/db/card-names";
import { foldName, nameAsSpaced, nameLettersAsRead } from "@/db/fold";
import { rows, type Db } from "@/db/query";
import { readSearch, type SearchReading, type Term } from "@/lib/search/reader";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import { resolveSearchWord } from "@/lib/search/words";

// Card-name autocomplete (decision 135): the names a typed text could be, best first, and
// whether the first is surely the card the player means.

type Tier = Suggestion["tier"];

// Best first. A name's tier is the best way it matches the text: its whole name or a
// face's is the text; it starts with the text; each typed word starts one of its words,
// in order; it holds the text; or it is near the text, a typo.
const TIERS: readonly Tier[] = ["exact", "prefix", "word", "infix", "fuzzy"];

const tierNumber = (tier: Tier) => sql.raw(String(TIERS.indexOf(tier) + 1));

// A name is a typo match when pg_trgm's word_similarity of the typed words to it is at
// least this: `ragavn` is 0.71 from Ragavan, Nimble Pilferer.
const TYPO_FLOOR = 0.5;

// The typo matches looked at, nearest first. A card's faces and whole name each take one.
const TYPO_CANDIDATES = 50;

// A typo match is surely the card meant when it is at least this similar and this far
// ahead of the next name: `lightnig bolt` is 0.71 from Lightning Bolt and 0.5 from the
// next, while `brainstrom` is 0.64 from Brainstorm, Brainstone and Brainstealer Dragon.
const TYPO_CONFIDENT = 0.6;
const TYPO_LEAD = 0.1;

// Or when it is this much nearer to its whole name, by pg_trgm's similarity, than any
// other name listed is to its own: `thoughtsize` is 0.67 from Thoughtseize by
// word_similarity, and from Wall of Lost Thoughts too, which shares a word, but 0.67
// from all of Thoughtseize and at most 0.44 from any other listed name.
const TYPO_WHOLE_LEAD = 0.2;

const MOST_NAMES = 10;

// No names for a text of fewer letters and digits, and none surely meant for fewer than
// CONFIDENT_LETTERS: `zq` is in Itzquinth, Firstborn of Gishath alone.
const FEWEST_LETTERS = 2;
const CONFIDENT_LETTERS = 3;

// The names for the text, best first, and whether the first is surely the card the
// player means. Search syntax gets no names (readsAsName).
export async function suggest(db: Db, text: string): Promise<SuggestResponse> {
  const reading = readSearch(text);
  if (reading.ok && !readsAsName(reading)) return { mode: "syntax" };
  const ranking = reading.ok ? await rankNames(db, text) : NO_NAMES;
  return {
    mode: "name",
    query: text,
    names: ranking.names.map(({ name, face, cardKey, tier }) => ({ name, face, cardKey, tier })),
    confident: isConfident(ranking),
  };
}

// A text is a name when each part of it is a plain word, joined to the next by a space:
// no `or`, brackets, minus sign, `!`, quotes or pattern, and no search word, though a word
// before a colon that isn't one is part of a name (circle of protection:red). The reader
// reads an `and` as a space, and here it is part of a name (Show and Tell).
function readsAsName(reading: SearchReading): boolean {
  const { root } = reading;
  if (reading.skipped.length > 0 || reading.brackets.length > 0 || reading.unclosed !== "") {
    return false;
  }
  if (root === null) return true;
  const parts = root.type === "term" ? [root] : root.join === "and" && !root.negated && root.parts;
  return parts !== false && parts.every((part) => part.type === "term" && isNameWord(part));
}

function isNameWord(term: Term): boolean {
  if (term.form !== "plain" || term.exact || term.negated) return false;
  // The reader keeps /bolt/ as a plain word. No name holds a slash but a split card's //.
  if (/^\/.*[^/]/.test(term.value)) return false;
  return term.typed === "" || (term.comparison === ":" && !resolveSearchWord(term.typed));
}

interface Candidate extends Suggestion {
  // For a typo match, word_similarity of the typed words to the face or name; else null.
  score: number | null;
  // similarity of the typed words to the whole face or name.
  whole: number;
  // Whether each typed word shares a trigram with the face or name.
  everyWord: boolean;
  // card_name's prior: the card's EDHREC rank, null when it has none.
  prior: number | null;
}

interface Ranking {
  names: Candidate[];
  // How many names match by more than a typo, of all of them, not only those listed.
  fits: number;
  // The text's letters and digits, as foldName keeps them.
  letters: number;
}

const NO_NAMES: Ranking = { names: [], fits: 0, letters: 0 };

// Surely meant when the first name is the text and no other, or more popular one, goes on
// from it; when it is the only name matching by more than a typo; or when it is a typo
// match well ahead of the next name, with something of each typed word. `lightn` and
// `bolt` start or hold many names, `thrax` is as near three and `goblin` starts more
// popular names than _____ Goblin, so none is.
function isConfident({ names: [first, ...others], fits, letters }: Ranking): boolean {
  if (first === undefined || letters < CONFIDENT_LETTERS) return false;
  const [next] = others;
  if (first.tier === "exact") return next === undefined || !goesOnMorePopular(first, next);
  if (fits === 1) return true;
  if (first.tier !== "fuzzy" || first.score === null) return false;
  if (first.score < TYPO_CONFIDENT || !first.everyWord) return false;
  if (first.score - (next?.score ?? 0) >= TYPO_LEAD) return true;
  return others.every((other) => first.whole - other.whole >= TYPO_WHOLE_LEAD);
}

// Whether the name after an exact match is one too, or starts with the text and is more
// popular: elesh norn may be on its way to Elesh Norn, Grand Cenobite.
function goesOnMorePopular(exact: Candidate, next: Candidate): boolean {
  if (next.tier === "exact") return true;
  return next.tier === "prefix" && (next.prior ?? Infinity) < (exact.prior ?? Infinity);
}

interface NameRow {
  card_key: string;
  name: string;
  face: string;
  tier: number;
  score: number | null;
  whole: number;
  every_word: boolean;
  prior: number | null;
  fits: number;
  letters: number;
}

// The first names for the text, in order: by tier, a typo match by its word_similarity,
// then by popularity (card_name's prior), shorter name and A to Z (decision 135). Each
// card is listed once, by its best matching face or name, and each face once, by the
// card whose whole name or front face it is, else the most popular: Lightning Bolt, not
// Emeritus of Conflict // Lightning Bolt (LOC-82).
async function rankNames(db: Db, text: string): Promise<Ranking> {
  // Read as name search reads it: bølt is bolt.
  const typed = sql`${nameLettersAsRead(text)}::text`;
  const folded = foldName(typed);
  const spaced = nameAsSpaced(typed);
  const typedFolded = sql`(SELECT folded FROM typed)`;
  const typedSpaced = sql`(SELECT spaced FROM typed)`;
  // Each typed word starts a word of the name, in order: (^| )jace.* mind. A word is what
  // the reader reads as one, between spaces, folded, so fire/ice is one word, as search
  // reads it, and not the start of Sword of Fire and Ice's words.
  const typedWords = sql`(SELECT words FROM typed)`;
  const foldedWord = foldName(sql`word`);
  const wordPattern = sql`(SELECT '(^| )' || string_agg(folded_word, '.* ' ORDER BY place)
    FROM (SELECT ${foldedWord} AS folded_word, place
      FROM regexp_split_to_table(${typed}, '\\s+') WITH ORDINALITY AS typed_word(word, place)
    ) AS typed_words WHERE folded_word <> '')`;
  const { cardKey, name, face, prior } = cardName;
  const columns = sql`${cardKey}, ${name}, ${face}, ${prior}, ${cardName.spaced}`;
  const fitTier = sql`CASE WHEN ${cardName.folded} = ${typedFolded} THEN ${tierNumber("exact")}
    WHEN ${cardName.folded} LIKE ${typedFolded} || '%' THEN ${tierNumber("prefix")}
    WHEN ${cardName.spaced} ~ ${typedWords} THEN ${tierNumber("word")}
    ELSE ${tierNumber("infix")} END`;
  const similarity = sql`word_similarity(${typedSpaced}, ${cardName.spaced})`;
  const typedWordList = sql`unnest(string_to_array(${typedSpaced}, ' '))`;
  const query = sql`
    WITH typed AS MATERIALIZED (
      SELECT ${folded} AS folded, ${spaced} AS spaced, ${wordPattern} AS words
      WHERE length(${folded}) >= ${FEWEST_LETTERS}
    ), fits AS (
      SELECT ${columns}, ${fitTier} AS tier, NULL::real AS score FROM ${cardName}
      WHERE ${cardName.folded} LIKE '%' || ${typedFolded} || '%'
      UNION
      SELECT ${columns}, ${tierNumber("word")}, NULL FROM ${cardName}
      WHERE ${cardName.spaced} ~ ${typedWords}
    ), typos AS (
      SELECT ${columns}, ${tierNumber("fuzzy")} AS tier, ${similarity} AS score FROM ${cardName}
      WHERE ${typedSpaced} IS NOT NULL
      ORDER BY ${typedSpaced} <<-> ${cardName.spaced} LIMIT ${TYPO_CANDIDATES}
    ), matched AS (
      SELECT * FROM fits UNION ALL SELECT * FROM typos WHERE score >= ${TYPO_FLOOR}
    ), by_card AS (
      SELECT DISTINCT ON (card_key) * FROM matched
      ORDER BY card_key, tier, score DESC NULLS LAST, length(face)
    ), by_face AS (
      SELECT DISTINCT ON (face) * FROM by_card
      ORDER BY face, face = name DESC, name LIKE face || ' // %' DESC, prior NULLS LAST, name
    )
    SELECT card_key::text, name, face, tier, score, prior,
      similarity(${typedSpaced}, spaced) AS whole,
      NOT EXISTS (SELECT FROM ${typedWordList} AS typed_word(word)
        WHERE word_similarity(word, spaced) = 0) AS every_word,
      (count(*) FILTER (WHERE tier < ${tierNumber("fuzzy")}) OVER ())::int AS fits,
      length(${typedFolded}) AS letters
    FROM by_face
    ORDER BY tier, score DESC NULLS LAST, prior NULLS LAST, length(name), name
    LIMIT ${MOST_NAMES}`;
  const found = await rows<NameRow>(db, query);
  return {
    names: found.map((row) => ({
      name: row.name,
      face: row.face,
      cardKey: row.card_key,
      tier: TIERS[row.tier - 1]!,
      score: row.score,
      whole: row.whole,
      everyWord: row.every_word,
      prior: row.prior,
    })),
    fits: found[0]?.fits ?? 0,
    letters: found[0]?.letters ?? 0,
  };
}
