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
import { readSearch, SPACE, type Part, type SearchReading, type Term } from "@/lib/search/reader";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import { asNameWord, resolveSearchWord } from "@/lib/search/words";

// Card-name autocomplete (decision 154): the names a typed text could be, best first, and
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

// The typo matches looked at: this many nearest by word_similarity, then most popular, so
// a tie past the last still goes by popularity, and this many first in the order they are
// listed in (TYPO_POPULARITY). A card's faces and whole name each take one.
const TYPO_CANDIDATES = 50;

// Typo matches are listed by how near each is to the text, popularity counting a little
// (LOC-108): the mean of the text's word_similarity to the face or name and of pg_trgm's
// similarity to its whole and to its start, as long as the text, less this for each
// factor of e in the card's EDHREC rank. The whole counts a name typed in full, the start
// one typed in part. `poner` is near a word of Weed-Pruner Poplar but nearer all of Ponder;
// `counterpell` is a little nearer Spell Counter, unranked, than Counterspell, EDHREC's
// 16th, and `scaldng` Scald than Scalding Tarn, 500 times as popular; `tarmogyf` is
// nearer Tarmogoyf than Tarmogoyf Nest, about as popular.
const TYPO_POPULARITY = 0.02;

// A card EDHREC leaves unranked counts as this rank, past its last (32,710 on Nov 27, 2026).
const UNRANKED = 40000;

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

// How a text reads, from most to least a name: a name; a name only if a card's name the or
// belongs to fits it by more than a typo, as Fact or Fiction fits `fact or f` (LOC-100); or
// search syntax.
const READS = ["name", "name if one fits", "syntax"] as const;
type Reads = (typeof READS)[number];

const leastAName = (a: Reads, b: Reads): Reads =>
  READS[Math.max(READS.indexOf(a), READS.indexOf(b))]!;

// A text is a name when each part of it is a plain word, joined to the next by a space:
// no brackets, minus sign, `!`, quotes or pattern, and no search word, though a word
// before a colon that isn't one is part of a name (circle of protection:red). The reader
// reads an `and` as a space, and here it is part of a name (Show and Tell), at the end
// too, where the reader skips it and searches the rest (show and). An `or` joining such
// words, or skipped at an end, makes it a name only if a card's name fits it (orBelongs):
// `fact or` is on its way to Fact or Fiction, and `bolt or shock` is syntax. An `and` or
// `or` alone, which search refuses, is syntax, and so is an `or` with no word but marks
// (`, or`).
function howItReads(reading: SearchReading): Reads {
  const { root, skipped, text } = reading;
  const joins = skipped.map(({ text }) => text.toLowerCase());
  if (reading.brackets.length > 0 || reading.unclosed !== "") return "syntax";
  // The reader drops bare slash separators. Check the typed words so /bolt/ is
  // syntax and the split-card spellings fire/ice and fire // ice still read as names.
  if (text.includes("/") && text.split(SPACE).some((word) => /^\/+[^/]/.test(word))) {
    return "syntax";
  }
  if (!joins.every((join) => join === "and" || join === "or")) return "syntax";
  if (root === null) return joins.length === 0 ? "name" : "syntax";
  const reads = leastAName(partReads(root), joins.includes("or") ? "name if one fits" : "name");
  const worded = reading.terms.some(({ value }) => /[\p{L}\p{N}]/u.test(value));
  return reads === "name if one fits" && !worded ? "syntax" : reads;
}

// How a part of the text reads: as its least name-like word or join, an `or` join making
// it a name only if one fits.
function partReads(part: Part): Reads {
  if (part.type === "term") return isNameWord(part) ? "name" : "syntax";
  if (part.negated) return "syntax";
  const joined: Reads = part.join === "or" ? "name if one fits" : "name";
  return part.parts.map(partReads).reduce(leastAName, joined);
}

function isNameWord(typedTerm: Term): boolean {
  if (typedTerm.form !== "plain" || typedTerm.exact || typedTerm.negated) return false;
  // A term search reads as the name word of its whole text (asNameWord) is one: on
  // Scryfall's autocomplete cn>ish gives Arctic Nishoba (Nov 27, 2026; LOC-169).
  const term = asNameWord(typedTerm) ?? typedTerm;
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
  // for none. isConfident reads these, so how close a typo match is (TYPO_POPULARITY) never
  // makes it surely meant.
  similarFirstKey: string | null;
  similarNextScore: number;
  similarNextWhole: number;
  // The cards of names read but maybe not listed: the first 10 by word_similarity and the
  // one nearest the text as a whole.
  readKeys: string[];
  // Whether the text reads as a name only as a card's name fits it, its or a join to
  // search (LOC-100).
  joinedByOr: boolean;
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
  joinedByOr: false,
  letters: 0,
  words: [],
};

// Surely meant when the first name is the text and no other, or more popular one, goes on
// from it; when it is the only name matching by more than a typo; or when it is a typo
// match well ahead of the next name by word_similarity, each typed word a slip of one of
// its words. Never when it stands for several cards. `lightn` and `bolt` start or hold
// many names, `thrax` is as near three and `goblin` starts more popular names than _____
// Goblin, so none is. A typo match is surely meant only as the clear typo winner, never
// when popularity or the whole name's similarity put it first (TYPO_POPULARITY): `poner`
// lists Ponder first, nearer as a whole, and `counterpell` Counterspell, by popularity.
// And a text read through an or only when it is the name or starts it: `or fiction` may be
// a search.
function isConfident(ranking: Ranking): boolean {
  const { names, fits, letters } = ranking;
  const [first, next] = names;
  if (first === undefined || first.shared || letters < CONFIDENT_LETTERS) return false;
  if (ranking.joinedByOr && first.tier !== "exact" && first.tier !== "prefix") return false;
  if (first.tier === "exact") return next === undefined || !goesOnMorePopular(first, next);
  if (fits === 1) return first.tier !== "infix" || nearestWhole(first, ranking);
  return first.tier === "fuzzy" && first === clearTypoWinner(ranking);
}

// The typo match word_similarity puts first, then popularity, when it is clearly the one
// meant: at least TYPO_CONFIDENT similar, nearest the text as a whole, each typed word a
// slip of one of its words, and TYPO_LEAD ahead of the next by word_similarity or
// TYPO_WHOLE_LEAD nearer its whole than the next nine. It comes first and is surely meant
// (Ronny, Nov 27, 2026: "a clear typo winner like "lightnig bolt" stays confident"), however
// popular the others: `sacred gound` gives Sacred Ground before Sacred Foundry.
function clearTypoWinner(ranking: Ranking): Candidate | undefined {
  if (ranking.fits > 0) return undefined;
  const winner = ranking.names.find(({ cardKey }) => cardKey === ranking.similarFirstKey);
  if (winner === undefined || winner.score === null || winner.score < TYPO_CONFIDENT) {
    return undefined;
  }
  if (!nearestWhole(winner, ranking) || !slipsOf(ranking.words, winner.words)) return undefined;
  if (winner.score - ranking.similarNextScore >= TYPO_LEAD) return winner;
  return winner.whole - ranking.similarNextWhole >= TYPO_WHOLE_LEAD ? winner : undefined;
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
  const joinedByOr = reads === "name if one fits";
  const queries = rankingQueries(nameText(text, reading.terms), joinedByOr);
  const ranking = listed(rankingOf(await rows<NameRow>(db, queries[statement])));
  if (!joinedByOr) return ranking;
  return ranking.fits === 0 ? null : { ...ranking, joinedByOr };
}

// The text as name search reads it: a term read as the name word of its whole text
// (asNameWord) without its comparison, which no name holds, so o>rnithopterr ranks as
// ornithopterr does.
function nameText(text: string, terms: Term[]): string {
  return terms.reduceRight((read, term) => {
    if (!asNameWord(term)) return read;
    const { start, end } = term.span;
    return `${read.slice(0, start)}${term.typed}${term.value}${read.slice(end)}`;
  }, text);
}

// The names as listed: the clear typo winner first, and 10 at most.
function listed(ranking: Ranking): Ranking {
  const winner = clearTypoWinner(ranking);
  const names = winner
    ? [winner, ...ranking.names.filter((name) => name !== winner)]
    : ranking.names;
  return { ...ranking, names: names.slice(0, MOST_NAMES) };
}

// The statements ranking names for the text, in order: by tier, a typo match by how near
// it is, popularity counting a little (TYPO_POPULARITY), then by popularity (card_name's
// prior), shorter name and A to Z (decision 154). For a text read through an or, only
// names the or belongs to (orBelongs), and no typo matches. Each card is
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
function rankingQueries(text: string, joinedByOr: boolean): { first: SQL; every: SQL } {
  // Read as name search reads it: bølt is bolt.
  const typed = sql`${nameLettersAsRead(text)}::text`;
  const folded = foldName(typed);
  const spaced = nameAsSpaced(typed);
  const typedFolded = sql`(SELECT folded FROM typed)`;
  const typedSpaced = sql`(SELECT spaced FROM typed)`;
  // The typed words, each once, for pg_trgm's similarity and word_similarity: they read a
  // text's set of trigrams, so a word typed again changes no score, only how long each
  // takes. `of` 50 times read every name holding `of` in 170 ms, `of` once in 34 ms, with
  // the same scores (LOC-181).
  const trigramWords = sql`(SELECT trigram_words FROM typed)`;
  const eachWordOnce = sql`(SELECT string_agg(DISTINCT word, ' ')
    FROM regexp_split_to_table(${spaced}, ' ') AS word)`;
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
  // order go by card key, then face_place (decision 154, LOC-140).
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
  const similarity = sql`word_similarity(${trigramWords}, ${cardName.spaced})`;
  const typedStep = sql`typed AS MATERIALIZED (
      SELECT ${folded} AS folded, ${spaced} AS spaced, ${eachWordOnce} AS trigram_words,
        ${wordPattern} AS words, ${readWords} AS read_words, ${typoBar} AS typo_bar
      WHERE length(${folded}) >= ${FEWEST_LETTERS}
    )`;
  // How near a typo match is, popularity counting a little (TYPO_POPULARITY), from its
  // word_similarity, and its similarity to the whole and the start of the face or name.
  const typoKey = (score: SQL, whole: SQL, start: SQL, rank: SQL) =>
    sql`(2 * ${score} + ${whole} + ${start}) / 4
      - ${TYPO_POPULARITY}::real * ln(coalesce(${rank}, ${UNRANKED}) + 1)`;
  const startOf = (spacedName: SQL) => sql`similarity(${trigramWords},
    left(${spacedName}, length(${typedSpaced})))`;
  const listedStart = sql`CASE WHEN tier = ${tierNumber("fuzzy")} THEN ${startOf(sql`spaced`)} END`;
  const listedKey = typoKey(sql`score`, sql`whole`, sql`start_whole`, sql`prior`);
  const matchedWhole = sql`similarity(${trigramWords}, ${cardName.spaced})`;
  const matchedStart = startOf(sql`${cardName.spaced}`);
  const matchedKey = typoKey(similarity, matchedWhole, matchedStart, sql`${prior}`);
  // Read through an or (LOC-100), a text fits only names whose words hold its words in a
  // run, the last maybe a word's start, so each or it has is one of the name's: `fact or f`
  // fits Fact or Fiction and `exotic or` Exotic Orchard, while `m or e` (More or Less) and
  // `teysa or scion` (Teysa, Orzhov Scion) fit none, and may be searches.
  const wordRun = sql`(' ' || ${cardName.spaced}) LIKE ('% ' || ${typedSpaced} || '%')`;
  const orBelongs = joinedByOr ? sql` AND ${wordRun}` : sql``;
  const typosRead = joinedByOr ? sql` AND FALSE` : sql``;
  // The first names of the matches, each with its place among them.
  const ranked = (matched: SQL) => sql`(
    WITH ${matched}, by_card AS (
      SELECT DISTINCT ON (card_key) * FROM matched
      ORDER BY card_key, tier, score DESC NULLS LAST, length(face), face_place
    ), by_face AS (
      SELECT DISTINCT ON (face) *, similarity(${trigramWords}, spaced) AS whole,
        ${listedStart} AS start_whole,
        count(*) OVER (PARTITION BY face) <> 1
          AND count(*) FILTER (WHERE face = name) OVER (PARTITION BY face) <> 1 AS shared
      FROM by_card
      ORDER BY face, face = name DESC, name LIKE face || ' // %' DESC, prior NULLS LAST, name,
        card_key
    ), typo_order AS (
      SELECT card_key, score, whole,
        row_number() OVER (ORDER BY score DESC, prior NULLS LAST, length(name), name, card_key,
          face_place) AS place
      FROM by_face WHERE tier = ${tierNumber("fuzzy")}
    ), typo_lead AS (
      SELECT (array_agg(card_key::text ORDER BY place))[1] AS similar_first_key,
        coalesce(max(score) FILTER (WHERE place = 2), 0) AS similar_next_score,
        coalesce(max(whole) FILTER (WHERE place BETWEEN 2 AND ${MOST_NAMES}), 0)
          AS similar_next_whole,
        array_agg(card_key::text ORDER BY place) FILTER (WHERE place <= ${MOST_NAMES})
          AS typo_keys
      FROM typo_order
    )
    SELECT * FROM (SELECT card_key::text, name, face, tier, score, prior, shared, whole, spaced,
      (count(*) FILTER (WHERE tier < ${tierNumber("fuzzy")}) OVER ())::int AS fits,
      max(whole) OVER () AS best_whole,
      first_value(card_key::text) OVER (ORDER BY whole DESC, card_key) AS best_whole_key,
      similar_first_key, similar_next_score, similar_next_whole, typo_keys,
      length(${typedFolded}) AS letters, ${typedSpaced} AS typed_spaced,
      row_number() OVER (ORDER BY tier, ${listedKey} DESC NULLS LAST, prior NULLS LAST,
        length(name), name, card_key, face_place) AS place
    FROM by_face CROSS JOIN typo_lead) AS placed
    WHERE place <= ${MOST_NAMES} OR card_key = similar_first_key
    ORDER BY place)`;
  const starts = sql`matched AS (
      SELECT ${columns}, ${fitTier} AS tier, NULL::real AS score FROM ${cardName}
      WHERE ${cardName.folded} LIKE ${typedFolded} || '%'${orBelongs}
    )`;
  // The typo matches are the names at least TYPO_FLOOR near, which <% finds through
  // card_name's trigram index, and of those the TYPO_CANDIDATES nearest and first listed.
  const everyMatch = sql`fits AS (
      SELECT ${columns}, ${fitTier} AS tier, NULL::real AS score FROM ${cardName}
      WHERE ${cardName.folded} LIKE '%' || ${typedFolded} || '%' AND ${holdsMarks}${orBelongs}
      UNION
      SELECT ${columns}, ${tierNumber("word")}, NULL FROM ${cardName}
      WHERE ${cardName.spaced} ~ ${typedWords} AND ${wordsInName} AND ${holdsMarks}${orBelongs}
    ), typo_matches AS (
      SELECT ${columns}, ${tierNumber("fuzzy")} AS tier, ${similarity} AS score,
        ${matchedKey} AS listed_key
      FROM ${cardName}
      WHERE ${trigramWords} <% ${cardName.spaced}${typosRead}
    ), typos AS (
      SELECT card_key, name, face, prior, spaced, face_place, tier, score FROM (
        (SELECT * FROM typo_matches
          ORDER BY score DESC, prior NULLS LAST, card_key, face_place LIMIT ${TYPO_CANDIDATES})
        UNION
        (SELECT * FROM typo_matches
          ORDER BY listed_key DESC, prior NULLS LAST, card_key, face_place LIMIT ${TYPO_CANDIDATES})
      ) AS looked_at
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
    joinedByOr: false,
    letters: found[0]?.letters ?? 0,
    words: found[0]?.typed_spaced.split(" ") ?? [],
  };
}
