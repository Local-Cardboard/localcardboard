import { sql, type SQL } from "drizzle-orm";
import { cardName } from "@/db/card-names";
import {
  foldName,
  marksAsRead,
  nameAsMatched,
  nameAsSpaced,
  nameLettersAsRead,
  nameWordAsMatched,
} from "@/db/fold";
import { rows, type Db } from "@/db/query";
import { readSearch, type Part, type SearchReading, type Term } from "@/lib/search/reader";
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

// The typo matches looked at, nearest first, then most popular, so a tie past the last
// still goes by popularity. A card's faces and whole name each take one.
const TYPO_CANDIDATES = 50;

// Typo matches are listed by how close each is to the text: the mean of its
// word_similarity and of pg_trgm's similarity to the whole face or name. Those this
// close to the closest are as close, and go by popularity (LOC-108). `poner` is 0.67
// from a word of Weed-Pruner Poplar but 0.2 from all of it, 0.43 in all, and 0.47 from
// Ponder; `counterpell` is 0.73 from Spell Counter and 0.67 from Counterspell, the more
// popular. `tarmogyf` is more than this further from Tarmogoyf Nest, the more popular,
// than from Tarmogoyf, so Tarmogoyf comes first.
const TYPO_CLOSE = 0.07;

// A typo match is surely the card meant when it is at least this similar and this far
// ahead of the next name by word_similarity: `lightnig bolt` is 0.71 from Lightning Bolt
// and 0.5 from the next, while `brainstrom` is 0.64 from Brainstorm, Brainstone and
// Brainstealer Dragon.
const TYPO_CONFIDENT = 0.6;
const TYPO_LEAD = 0.1;

// Or when it is this much nearer to its whole name, by pg_trgm's similarity, than any of
// the next nine names by word_similarity is to its own: `thoughtsize` is 0.67 from
// Thoughtseize by word_similarity, and from Wall of Lost Thoughts too, which shares a
// word, but 0.67 from all of Thoughtseize and at most 0.44 from any of the others.
const TYPO_WHOLE_LEAD = 0.2;

// And a typo match, or a name that alone holds the text, is surely meant only when it is
// at least this near to the text as a whole, and no name matched is nearer: `poner` is
// 0.67 from Weed-Pruner Poplar by word_similarity, a word of it, but 0.44 from all of
// Ponder and 0.2 from all of Weed-Pruner Poplar, and `blance` is in Semblance Anvil
// alone, 0.28 from its whole. A typo of a short name finds such a word often.
const WHOLE_FLOOR = 0.4;

const MOST_NAMES = 10;

// No names for a text of fewer letters and digits, and none surely meant for fewer than
// CONFIDENT_LETTERS: `zq` is in Itzquinth, Firstborn of Gishath alone.
const FEWEST_LETTERS = 2;
const CONFIDENT_LETTERS = 3;

// The names for the text, best first, and whether the first is surely the card the
// player means. Search syntax gets no names (howItReads).
export async function suggest(db: Db, text: string): Promise<SuggestResponse> {
  const ranking = await rankNames(db, text, "first");
  if (ranking === null) return { mode: "syntax", query: text };
  return {
    mode: "name",
    query: text,
    names: ranking.names.map(({ name, face, cardKey, tier }) => ({ name, face, cardKey, tier })),
    confident: isConfident(ranking),
  };
}

// The cards suggest's answer for the text depends on: those it lists, and those it reads
// but may not list (Ranking's readKeys). On test cards holding them it gives the same
// answer (npm run eval:suggest -- --write-cards).
export async function cardsAnswerReads(db: Db, text: string): Promise<string[]> {
  const ranking = await rankNames(db, text, "every");
  if (ranking === null) return [];
  return [...ranking.names.map(({ cardKey }) => cardKey), ...ranking.readKeys];
}

// How a text reads, from most to least a name: a name; a name only if a card's name fits
// it by more than a typo, as Fact or Fiction fits `fact or f` (LOC-100); or search syntax.
const READS = ["name", "name if one fits", "syntax"] as const;
type Reads = (typeof READS)[number];

const leastAName = (a: Reads, b: Reads): Reads =>
  READS[Math.max(READS.indexOf(a), READS.indexOf(b))]!;

// A text is a name when each part of it is a plain word, joined to the next by a space:
// no brackets, minus sign, `!`, quotes or pattern, and no search word, though a word
// before a colon that isn't one is part of a name (circle of protection:red). The reader
// reads an `and` as a space, and here it is part of a name (Show and Tell), at the end
// too, where the reader skips it and searches the rest (show and). An `or` joining such
// words, or skipped at an end, makes it a name only if a card's name fits it: `fact or`
// is on its way to Fact or Fiction, and `bolt or shock` is syntax. An `and` or `or`
// alone, which search refuses, is syntax.
function howItReads(reading: SearchReading): Reads {
  const { root, skipped } = reading;
  const joins = skipped.map(({ text }) => text.toLowerCase());
  if (reading.brackets.length > 0 || reading.unclosed !== "") return "syntax";
  if (!joins.every((join) => join === "and" || join === "or")) return "syntax";
  if (root === null) return joins.length === 0 ? "name" : "syntax";
  return leastAName(partReads(root), joins.includes("or") ? "name if one fits" : "name");
}

// How a part of the text reads: as its least name-like word or join, an `or` join making
// it a name only if one fits.
function partReads(part: Part): Reads {
  if (part.type === "term") return isNameWord(part) ? "name" : "syntax";
  if (part.negated) return "syntax";
  const joined: Reads = part.join === "or" ? "name if one fits" : "name";
  return part.parts.map(partReads).reduce(leastAName, joined);
}

function isNameWord(term: Term): boolean {
  if (term.form !== "plain" || term.exact || term.negated) return false;
  // The reader keeps /bolt/ as a plain word. No name holds a slash but a split card's //.
  if (/^\/.*[^/]/.test(term.value)) return false;
  // A search word with its colon and no value yet, which the reader keeps as a word
  // (sol ring t:). No card's name has a search word before a colon.
  const beforeColon = /^([^:]+):/.exec(term.value)?.[1];
  if (term.typed === "") return beforeColon === undefined || !resolveSearchWord(beforeColon);
  // Not ++ or @@ either, which the reader reads as unique:prints and unique:art.
  const unknown = !resolveSearchWord(term.typed) && !resolveSearchWord(term.word);
  return term.comparison === ":" && unknown;
}

interface Candidate extends Suggestion {
  // For a typo match, word_similarity of the typed words to the face or name; else null.
  score: number | null;
  // similarity of the typed words to the whole face or name.
  whole: number;
  // The face's or name's words, as nameAsSpaced writes them.
  words: string[];
  // card_name's prior: the card's EDHREC rank, null when it has none.
  prior: number | null;
  // Whether other cards matched by the same face, which lists them once, and not exactly
  // one of them has it as its whole name: Omit Variables is the back face of three cards,
  // and six of Unstable's cards are named Very Cryptic Command.
  shared: boolean;
}

interface Ranking {
  names: Candidate[];
  // How many names match by more than a typo, of all of them, not only those listed.
  fits: number;
  // The best whole similarity of any name matched, listed or not.
  bestWhole: number;
  // Of the typo matches by word_similarity, then popularity: the first's card's key, the
  // second's word_similarity, and the best whole similarity of the second to the tenth, 0
  // for none. isConfident reads these, so how close a typo match is (TYPO_CLOSE) never
  // makes it surely meant.
  similarFirstKey: string | null;
  similarNextScore: number;
  similarNextWhole: number;
  // The cards of names read but maybe not listed: the first 10 by word_similarity, the
  // one nearest the text as a whole, and the closest typo match.
  readKeys: string[];
  // The text's letters and digits, as foldName keeps them, and its words, as nameAsSpaced
  // writes them.
  letters: number;
  words: string[];
}

const NO_NAMES: Ranking = {
  names: [],
  fits: 0,
  bestWhole: 0,
  similarFirstKey: null,
  similarNextScore: 0,
  similarNextWhole: 0,
  readKeys: [],
  letters: 0,
  words: [],
};

// Surely meant when the first name is the text and no other, or more popular one, goes on
// from it; when it is the only name matching by more than a typo; or when it is a typo
// match well ahead of the next name by word_similarity, each typed word a slip of one of
// its words. Never when it stands for several cards. `lightn` and `bolt` start or hold
// many names, `thrax` is as near three and `goblin` starts more popular names than _____
// Goblin, so none is. Nor when popularity, or the whole name's similarity, put a typo
// match first that word_similarity alone doesn't (TYPO_CLOSE): `poner` lists Ponder
// first, by popularity, and `sheoldredd` the face Sheoldred, nearest as a whole, where
// word_similarity puts Sheoldred, the Apocalypse first.
function isConfident(ranking: Ranking): boolean {
  const { names, fits, letters } = ranking;
  const [first, next] = names;
  if (first === undefined || first.shared || letters < CONFIDENT_LETTERS) return false;
  if (first.tier === "exact") return next === undefined || !goesOnMorePopular(first, next);
  if (fits === 1) return first.tier !== "infix" || nearestWhole(first, ranking);
  if (first.tier !== "fuzzy" || first.score === null || first.score < TYPO_CONFIDENT) return false;
  if (first.cardKey !== ranking.similarFirstKey) return false;
  if (!nearestWhole(first, ranking) || !slipsOf(ranking.words, first.words)) return false;
  if (first.score - ranking.similarNextScore >= TYPO_LEAD) return true;
  return first.whole - ranking.similarNextWhole >= TYPO_WHOLE_LEAD;
}

// Whether the name is near enough the text as a whole, and no name matched is nearer:
// `geness` is 1.0 from Formless Genesis by word_similarity, across its two words, but
// 0.41 from its whole, and Genesis, though not listed, 0.5.
function nearestWhole(first: Candidate, { bestWhole }: Ranking): boolean {
  return first.whole >= WHOLE_FLOOR && first.whole >= bestWhole;
}

// Whether each typed word is a slip of a word of the name, or of its start: one letter
// left out, added, changed or swapped with the next, or two in a word of six letters or
// more. `ajani steadfast emblem` is near Ajani Steadfast, but emblem is no slip of its
// words.
function slipsOf(typedWords: string[], nameWords: string[]): boolean {
  return typedWords.every((word) => {
    const most = word.length >= 6 ? 2 : 1;
    return nameWords.some(
      (nameWord) =>
        editDistance(word, nameWord) <= most ||
        editDistance(word, nameWord.slice(0, word.length)) <= most,
    );
  });
}

// The fewest letters left out, added, changed or swapped with the next turning a into b.
function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const changed = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        rows[i - 1]![j]! + 1,
        rows[i]![j - 1]! + 1,
        rows[i - 1]![j - 1]! + changed,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      }
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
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
  spaced: string;
  prior: number | null;
  shared: boolean;
  fits: number;
  best_whole: number;
  similar_first_key: string | null;
  similar_next_score: number;
  similar_next_whole: number;
  best_whole_key: string;
  typo_keys: string[] | null;
  letters: number;
  typed_spaced: string;
}

// The first names for the text, in order, and what isConfident reads about the rest, by
// rankingQueries' first or every statement; null when the text reads as search syntax.
async function rankNames(
  db: Db,
  text: string,
  statement: "first" | "every",
): Promise<Ranking | null> {
  const reading = readSearch(text);
  if (!reading.ok) return NO_NAMES;
  const reads = howItReads(reading);
  if (reads === "syntax") return null;
  const ranking = rankingOf(await rows<NameRow>(db, rankingQueries(text)[statement]));
  return reads === "name if one fits" && ranking.fits === 0 ? null : ranking;
}

// The statements ranking names for the text, in order: by tier, a typo match by how
// close it is, those as close as the closest together (TYPO_CLOSE), then by popularity
// (card_name's prior), how close, shorter name and A to Z (decision 135). Each card is
// listed once, by its best matching face or name, and each face once, by the card whose
// whole name or front face it is, else the most popular: Lightning Bolt, not Emeritus of
// Conflict // Lightning Bolt (LOC-82).
//
// `every` ranks every name matched. `first` ranks first only those the text is or starts,
// and when 10 come back they are every's 10 too, so every isn't run (decision 138): no
// other tier comes before them, and a face matches by the same tier for every card that
// has it, so each face's cards are all there and the same one is picked. Their fits and
// bestWhole cover those names alone, which isConfident never reads for 10 fits. A text
// holding a mark goes straight to every: whether a face matches then turns on its card's
// whole name (holdsMarks). Each is one statement, so the endpoint's time limit holds.
function rankingQueries(text: string): { first: SQL; every: SQL } {
  // Read as name search reads it: bølt is bolt.
  const typed = sql`${nameLettersAsRead(text)}::text`;
  const folded = foldName(typed);
  const spaced = nameAsSpaced(typed);
  const typedFolded = sql`(SELECT folded FROM typed)`;
  const typedSpaced = sql`(SELECT spaced FROM typed)`;
  // Each typed word starts a word of the name, in order: (^| )jace.* mind, and
  // jin-gitaxias tyrant's (^| )jin.* gitaxias.* tyrant. And each word the reader reads,
  // between spaces, is in the name, as name search has it: fire/ice is the one word
  // fireice, so Sword of Fire and Ice doesn't match it.
  const typedWords = sql`(SELECT words FROM typed)`;
  const wordPattern = sql`('(^| )' || replace(${spaced}, ' ', '.* '))`;
  const foldedWord = foldName(sql`word`);
  const readWords = sql`ARRAY(SELECT folded_word
    FROM (SELECT ${foldedWord} AS folded_word FROM regexp_split_to_table(${typed}, '\\s+') AS word)
      AS typed_words WHERE folded_word <> '')`;
  const wordsInName = sql`NOT EXISTS (SELECT FROM unnest((SELECT read_words FROM typed)) AS piece
    WHERE strpos(${cardName.folded}, piece) = 0)`;
  // The bar pg_trgm's <% holds a typo match to, for this statement's transaction. The
  // typo scan can't start before typed's row is made, so it reads TYPO_FLOOR.
  const typoBar = sql`set_config('pg_trgm.word_similarity_threshold', ${String(TYPO_FLOOR)}, true)`;
  const { cardKey, name, face, prior } = cardName;
  // Where a face comes in its card's name: the front face 1, the next 2, and none for a
  // two-faced card's whole name, which comes after its faces. Of a card's faces matching
  // as well, the front one stands for it, and rows tied at the typo scan's cut and in the
  // order go by card key, then face_place (decision 135, LOC-140).
  const facePlace = sql`array_position(string_to_array(${name}, ' // '), ${face})`;
  const columns = sql`${cardKey}, ${name}, ${face}, ${prior}, ${cardName.spaced},
    ${facePlace} AS face_place`;
  const fitTier = sql`CASE WHEN ${cardName.folded} = ${typedFolded} THEN ${tierNumber("exact")}
    WHEN ${cardName.folded} LIKE ${typedFolded} || '%' THEN ${tierNumber("prefix")}
    WHEN ${cardName.spaced} ~ ${typedWords} THEN ${tierNumber("word")}
    ELSE ${tierNumber("infix")} END`;
  // A typed word holding a mark name search keeps, such as +, matches a name holding it:
  // aether+vial is no name to search, so only a typo of Aether Vial.
  const markedWords = text
    .split(/\s+/)
    .map((word) => nameWordAsMatched(marksAsRead(word)))
    .filter((word) => /[^a-z0-9]/.test(word));
  const nameAsSearched = nameAsMatched(sql`${cardName.name}`);
  const holdsMarks = sql.join(
    [sql`TRUE`, ...markedWords.map((word) => sql`strpos(${nameAsSearched}, ${word}) > 0`)],
    sql` AND `,
  );
  const similarity = sql`word_similarity(${typedSpaced}, ${cardName.spaced})`;
  const typedStep = sql`typed AS MATERIALIZED (
      SELECT ${folded} AS folded, ${spaced} AS spaced, ${wordPattern} AS words,
        ${readWords} AS read_words, ${typoBar} AS typo_bar
      WHERE length(${folded}) >= ${FEWEST_LETTERS}
    )`;
  // How close a typo match is (TYPO_CLOSE), and where it falls: with the closest when it
  // is as close, so popularity orders them.
  const near = sql`(score + whole) / 2`;
  const band = sql`CASE WHEN ${near} >= closest - ${TYPO_CLOSE}::real THEN closest ELSE ${near} END`;
  // The first names of the matches, each with its place among them.
  const ranked = (matched: SQL) => sql`(
    WITH ${matched}, by_card AS (
      SELECT DISTINCT ON (card_key) * FROM matched
      ORDER BY card_key, tier, score DESC NULLS LAST, length(face), face_place
    ), by_face AS (
      SELECT DISTINCT ON (face) *, similarity(${typedSpaced}, spaced) AS whole,
        count(*) OVER (PARTITION BY face) <> 1
          AND count(*) FILTER (WHERE face = name) OVER (PARTITION BY face) <> 1 AS shared
      FROM by_card
      ORDER BY face, face = name DESC, name LIKE face || ' // %' DESC, prior NULLS LAST, name,
        card_key
    ), typo_order AS (
      SELECT card_key, score, whole, ${near} AS near,
        row_number() OVER (ORDER BY score DESC, prior NULLS LAST, length(name), name, card_key,
          face_place) AS place
      FROM by_face WHERE tier = ${tierNumber("fuzzy")}
    ), typo_lead AS (
      SELECT max(near) AS closest,
        (array_agg(card_key::text ORDER BY place))[1] AS similar_first_key,
        coalesce(max(score) FILTER (WHERE place = 2), 0) AS similar_next_score,
        coalesce(max(whole) FILTER (WHERE place BETWEEN 2 AND ${MOST_NAMES}), 0)
          AS similar_next_whole,
        array_agg(card_key::text ORDER BY place) FILTER (WHERE place <= ${MOST_NAMES})
          || (array_agg(card_key::text ORDER BY near DESC, card_key))[1] AS typo_keys
      FROM typo_order
    )
    SELECT card_key::text, name, face, tier, score, prior, shared, whole, spaced,
      (count(*) FILTER (WHERE tier < ${tierNumber("fuzzy")}) OVER ())::int AS fits,
      max(whole) OVER () AS best_whole,
      first_value(card_key::text) OVER (ORDER BY whole DESC, card_key) AS best_whole_key,
      similar_first_key, similar_next_score, similar_next_whole, typo_keys,
      length(${typedFolded}) AS letters, ${typedSpaced} AS typed_spaced,
      row_number() OVER (ORDER BY tier, ${band} DESC NULLS LAST, prior NULLS LAST,
        ${near} DESC NULLS LAST, length(name), name, card_key, face_place) AS place
    FROM by_face CROSS JOIN typo_lead
    ORDER BY place
    LIMIT ${MOST_NAMES})`;
  const starts = sql`matched AS (
      SELECT ${columns}, ${fitTier} AS tier, NULL::real AS score FROM ${cardName}
      WHERE ${cardName.folded} LIKE ${typedFolded} || '%'
    )`;
  // The typo matches are the names at least TYPO_FLOOR near, which <% finds through
  // card_name's trigram index, and of those the TYPO_CANDIDATES nearest.
  const everyMatch = sql`fits AS (
      SELECT ${columns}, ${fitTier} AS tier, NULL::real AS score FROM ${cardName}
      WHERE ${cardName.folded} LIKE '%' || ${typedFolded} || '%' AND ${holdsMarks}
      UNION
      SELECT ${columns}, ${tierNumber("word")}, NULL FROM ${cardName}
      WHERE ${cardName.spaced} ~ ${typedWords} AND ${wordsInName} AND ${holdsMarks}
    ), typos AS (
      SELECT ${columns}, ${tierNumber("fuzzy")} AS tier, ${similarity} AS score FROM ${cardName}
      WHERE ${typedSpaced} <% ${cardName.spaced}
      ORDER BY ${typedSpaced} <<-> ${cardName.spaced}, ${prior} NULLS LAST, ${cardKey}, ${facePlace}
      LIMIT ${TYPO_CANDIDATES}
    ), matched AS (
      SELECT * FROM fits UNION ALL SELECT * FROM typos
    )`;
  const startsRanked = ranked(starts);
  const everyRanked = sql`SELECT * FROM ${ranked(everyMatch)} AS every_ranked`;
  const started = sql`(SELECT count(*) FROM started)`;
  const first = sql`WITH ${typedStep}, started AS MATERIALIZED ${startsRanked}
    SELECT * FROM started WHERE ${started} = ${MOST_NAMES}
    UNION ALL
    ${everyRanked} WHERE ${started} < ${MOST_NAMES}
    ORDER BY place`;
  const every = sql`WITH ${typedStep} ${everyRanked} ORDER BY place`;
  return { first: markedWords.length === 0 ? first : every, every };
}

function rankingOf(found: NameRow[]): Ranking {
  return {
    names: found.map((row) => ({
      name: row.name,
      face: row.face,
      cardKey: row.card_key,
      tier: TIERS[row.tier - 1]!,
      score: row.score,
      whole: row.whole,
      words: row.spaced.split(" "),
      prior: row.prior,
      shared: row.shared,
    })),
    fits: found[0]?.fits ?? 0,
    bestWhole: found[0]?.best_whole ?? 0,
    similarFirstKey: found[0]?.similar_first_key ?? null,
    similarNextScore: found[0]?.similar_next_score ?? 0,
    similarNextWhole: found[0]?.similar_next_whole ?? 0,
    readKeys: found[0] ? [...(found[0].typo_keys ?? []), found[0].best_whole_key] : [],
    letters: found[0]?.letters ?? 0,
    words: found[0]?.typed_spaced.split(" ") ?? [],
  };
}
