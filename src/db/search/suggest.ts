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
import { throughDaemon } from "./daemon-client";

type Tier = Suggestion["tier"];

const TIERS: readonly Tier[] = ["exact", "prefix", "word", "infix", "fuzzy"];

const tierNumber = (tier: Tier) => sql.raw(String(TIERS.indexOf(tier) + 1));

const TYPO_FLOOR = 0.5;

const TYPO_CANDIDATES = 50;

const TYPO_POPULARITY = 0.02;

const UNRANKED = 40000;

const TYPO_CONFIDENT = 0.6;
const TYPO_LEAD = 0.1;

const TYPO_WHOLE_LEAD = 0.2;

const WHOLE_FLOOR = 0.4;

const MOST_NAMES = 10;

const FEWEST_LETTERS = 2;
const CONFIDENT_LETTERS = 3;

// How long the search daemon (decision 159) may take over a suggestion outside
// /api/suggest, which gives it 200 ms: as long as a search.
const DAEMON_TIME_LIMIT_MS = 5_000;

// The card_name rows a typed name ranks, in order: rankingQueries' statement on Postgres,
// or the daemon's twin of it.
export type NameRows = (
  text: string,
  joinedByOr: boolean,
  statement: "first" | "every",
) => Promise<NameRow[]>;

export async function suggest(db: Db, text: string): Promise<SuggestResponse> {
  const deadline = performance.now() + DAEMON_TIME_LIMIT_MS;
  return (await suggestFromDaemon(db, text, deadline)) ?? suggestFrom(postgresRows(db), text);
}

// The daemon's suggestions, or undefined when Postgres answers (daemon-client.ts).
export function suggestFromDaemon(
  db: Db,
  text: string,
  deadline: number,
): Promise<SuggestResponse | undefined> {
  return throughDaemon(db, (daemon) => suggestFrom(daemon.nameRows(deadline), text));
}

async function suggestFrom(nameRows: NameRows, text: string): Promise<SuggestResponse> {
  const ranking = await rankNames(nameRows, text, "first");
  if (ranking === null) return { mode: "syntax", query: text };
  return {
    mode: "name",
    query: text,
    names: ranking.names.map(({ name, face, cardKey, tier }) => ({ name, face, cardKey, tier })),
    confident: isConfident(ranking),
  };
}

export async function cardsAnswerReads(db: Db, text: string): Promise<string[]> {
  const deadline = performance.now() + DAEMON_TIME_LIMIT_MS;
  const fromDaemon = await throughDaemon(db, (daemon) =>
    answerReadsFrom(daemon.nameRows(deadline), text),
  );
  return fromDaemon ?? answerReadsFrom(postgresRows(db), text);
}

async function answerReadsFrom(nameRows: NameRows, text: string): Promise<string[]> {
  const ranking = await rankNames(nameRows, text, "every");
  if (ranking === null) return [];
  return [...ranking.names.map(({ cardKey }) => cardKey), ...ranking.readKeys];
}

function postgresRows(db: Db): NameRows {
  return (text, joinedByOr, statement) =>
    rows<NameRow>(db, rankingQueries(text, joinedByOr)[statement]);
}

const READS = ["name", "name if one fits", "syntax"] as const;
type Reads = (typeof READS)[number];

const leastAName = (a: Reads, b: Reads): Reads =>
  READS[Math.max(READS.indexOf(a), READS.indexOf(b))]!;

function howItReads(reading: SearchReading): Reads {
  const { root, skipped, text } = reading;
  const joins = skipped.map(({ text }) => text.toLowerCase());
  if (reading.brackets.length > 0 || reading.unclosed !== "") return "syntax";
  if (text.includes("/") && text.split(SPACE).some((word) => /^\/+[^/]/.test(word))) {
    return "syntax";
  }
  if (!joins.every((join) => join === "and" || join === "or")) return "syntax";
  if (root === null) return joins.length === 0 ? "name" : "syntax";
  const reads = leastAName(partReads(root), joins.includes("or") ? "name if one fits" : "name");
  const worded = reading.terms.some(({ value }) => /[\p{L}\p{N}]/u.test(value));
  return reads === "name if one fits" && !worded ? "syntax" : reads;
}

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
  const beforeColon = /^([^:]+):/.exec(term.value)?.[1];
  if (term.typed === "") return beforeColon === undefined || !resolveSearchWord(beforeColon);
  const unknown = !resolveSearchWord(term.typed) && !resolveSearchWord(term.word);
  return term.comparison === ":" && unknown;
}

interface Candidate extends Suggestion {
  score: number | null;
  whole: number;
  words: string[];
  prior: number | null;
  // Whether other cards matched by the same face, which lists them once, and not exactly
  // one of them has it as its whole name: Omit Variables is the back face of three cards,
  // and six of Unstable's cards are named Very Cryptic Command.
  shared: boolean;
}

interface Ranking {
  names: Candidate[];
  fits: number;
  bestWhole: number;
  similarFirstKey: string | null;
  similarNextScore: number;
  similarNextWhole: number;
  readKeys: string[];
  joinedByOr: boolean;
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

function isConfident(ranking: Ranking): boolean {
  const { names, fits, letters } = ranking;
  const [first, next] = names;
  if (first === undefined || first.shared || letters < CONFIDENT_LETTERS) return false;
  if (ranking.joinedByOr && first.tier !== "exact" && first.tier !== "prefix") return false;
  if (first.tier === "exact") return next === undefined || !goesOnMorePopular(first, next);
  if (fits === 1) return first.tier !== "infix" || nearestWhole(first, ranking);
  return first.tier === "fuzzy" && first === clearTypoWinner(ranking);
}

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

function nearestWhole(first: Candidate, { bestWhole }: Ranking): boolean {
  return first.whole >= WHOLE_FLOOR && first.whole >= bestWhole;
}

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

async function rankNames(
  nameRows: NameRows,
  text: string,
  statement: "first" | "every",
): Promise<Ranking | null> {
  const reading = readSearch(text);
  if (!reading.ok) return NO_NAMES;
  const reads = howItReads(reading);
  if (reads === "syntax") return null;
  const joinedByOr = reads === "name if one fits";
  const found = await nameRows(nameText(text, reading.terms), joinedByOr, statement);
  const ranking = listed(rankingOf(found));
  if (!joinedByOr) return ranking;
  return ranking.fits === 0 ? null : { ...ranking, joinedByOr };
}

function nameText(text: string, terms: Term[]): string {
  return terms.reduceRight((read, term) => {
    if (!asNameWord(term)) return read;
    const { start, end } = term.span;
    return `${read.slice(0, start)}${term.typed}${term.value}${read.slice(end)}`;
  }, text);
}

function listed(ranking: Ranking): Ranking {
  const winner = clearTypoWinner(ranking);
  const names = winner
    ? [winner, ...ranking.names.filter((name) => name !== winner)]
    : ranking.names;
  return { ...ranking, names: names.slice(0, MOST_NAMES) };
}

function rankingQueries(text: string, joinedByOr: boolean): { first: SQL; every: SQL } {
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
  const facePlace = sql`array_position(string_to_array(${name}, ' // '), ${face})`;
  const columns = sql`${cardKey}, ${name}, ${face}, ${prior}, ${cardName.spaced},
    ${facePlace} AS face_place`;
  const fitTier = sql`CASE WHEN ${cardName.folded} = ${typedFolded} THEN ${tierNumber("exact")}
    WHEN ${cardName.folded} LIKE ${typedFolded} || '%' THEN ${tierNumber("prefix")}
    WHEN ${cardName.spaced} ~ ${typedWords} THEN ${tierNumber("word")}
    ELSE ${tierNumber("infix")} END`;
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
  const wordRun = sql`(' ' || ${cardName.spaced}) LIKE ('% ' || ${typedSpaced} || '%')`;
  const orBelongs = joinedByOr ? sql` AND ${wordRun}` : sql``;
  const typosRead = joinedByOr ? sql` AND FALSE` : sql``;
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
