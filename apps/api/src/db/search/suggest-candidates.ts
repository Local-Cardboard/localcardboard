// The lists a suggest plan names (src/lib/search/suggest-plan.ts), read from the card name
// index in one statement. The search daemon reads the same lists from its snapshot, so each
// is "the first N names in popularity order that pass a test", whatever path finds them.

import { sql, type SQL } from "drizzle-orm";
import { rows, type Db } from "@/db/query";
import { cardNameIndex, cardNameMwkey, cardNameVkey, cardNameVocab } from "@/db/schema";
import { KEY_KIND, keyRange, ROW_KIND, type RowKind } from "@/lib/search/suggest-keys";
import {
  COVERED_WORD_BONUS,
  LAST_WORD_BONUS,
  LIST_SIZE,
  NAME_PROBE,
  PROBE,
  WHOLE_KEY_BITS,
  WHOLE_WORD_STRENGTH,
  type FuzzyPlan,
  type NameProbeHow,
  type SuggestPlan,
} from "@/lib/search/suggest-plan";
import {
  MOST_NAMES,
  TIER,
  WORD_LIST,
  type Candidates,
  type FirstWord,
  type NameRow,
  type WordList,
} from "@/lib/search/suggest-rank";

// Past this many names holding a word starting with the typed word, walking names in
// popularity order finds a list sooner than reading each of them.
const WALK_FROM = 1500;

// Walking this many of the most popular names finds a list of a common two-letter run.
const POPULAR_NAMES = 2000;

const LETTERS_AND_DIGITS = "abcdefghijklmnopqrstuvwxyz0123456789";

const LIST = {
  exact: 0,
  prefix: 1,
  sharedFaces: 2,
  theStripped: 3,
  spacedPrefix: 4,
  acronym: 5,
  word: 6,
  infix: 7,
  pool: 8,
} as const;

const index = sql`${cardNameIndex} AS i`;

// The first text after every text starting with this one, in byte order.
const after = (start: string) =>
  start.slice(0, -1) + String.fromCharCode(start.charCodeAt(start.length - 1) + 1);

// Numbers this file writes, not typed ones, go in the statement as they are.
const lit = (value: number) => sql.raw(String(value));
const text = (value: string) => sql`${value}::text`;
// As text first: postgres.js would send a string for a jsonb parameter as a JSON string.
// Postgres guesses a JSON recordset holds 100 rows, so each read of one here ends in a
// LIMIT of its true count.
const json = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;

function startsWith(column: SQL, start: string): SQL {
  const end = after(start);
  return sql`${column} ~>=~ ${text(start)} AND ${column} ~<~ ${text(end)}`;
}

const holdsWordStarting = (word: string) => sql`(' ' || i.spaced) LIKE ${text(`% ${word}%`)}`;
const holdsWord = (word: string) => sql`(' ' || i.spaced || ' ') LIKE ${text(`% ${word} %`)}`;

// One index row, or vocabulary word, looked up by its key. Joined instead, Postgres may
// read and hash the whole table when it guesses many rows.
const rowById = (rowId: SQL) =>
  sql`CROSS JOIN LATERAL (SELECT * FROM ${cardNameIndex} AS i WHERE i.row_id = ${rowId} LIMIT 1) AS i`;
const wordWhere = (test: SQL) =>
  sql`CROSS JOIN LATERAL (SELECT * FROM ${cardNameVocab} AS v WHERE ${test} LIMIT 1) AS v`;
// Postgres can't tell how many keys a probe's hashed range holds, and guesses 0.5% of the
// table. Summed over the probes, that guess passed jit_above_cost, and each statement then
// spent a second compiling. No range holds more than 2 keys in the full catalog, so reading
// at most 8 never drops one.
const KEYS_IN_RANGE = 8;
const keysIn = (table: typeof cardNameMwkey | typeof cardNameVkey, probe: SQL) =>
  sql`(SELECT * FROM ${table} AS k WHERE k.k BETWEEN ${probe}.low AND ${probe}.high
    LIMIT ${lit(KEYS_IN_RANGE)}) AS k`;
// Keys go as one text, as a JavaScript number can't hold one.
const keyList = (keys: string[]) => sql`${`{${keys.join(",")}}`}::text::bigint[]`;

const both = (parts: SQL[]) => (parts.length === 0 ? sql`TRUE` : sql.join(parts, sql` AND `));

// Marked words, an OR between typed words, and, for word lists, the typed words as read.
function passes(plan: SuggestPlan, read: boolean): SQL {
  const parts = plan.markedWords.map((word) => sql`strpos(i.name_matched, ${text(word)}) > 0`);
  if (plan.joinedByOr) parts.push(holdsWordStarting(plan.typedSpaced));
  if (read) parts.push(...plan.readWords.map((word) => sql`strpos(i.folded, ${text(word)}) > 0`));
  return both(parts);
}

export async function suggestCandidates(
  db: Db,
  plan: SuggestPlan,
  use: "once" | "typing" | "all",
  earlyStop = false,
): Promise<Candidates> {
  const query = candidateQuery(plan, use === "all", earlyStop && use !== "all");
  if (use !== "typing" || !commonNameQuery(plan)) {
    return candidatesOf(await rows<FoundRow>(db, query));
  }
  const found = await db
    .select({ row: sql<FoundRow>`row_to_json(candidate)` })
    .from(sql`(${query}) AS candidate`)
    .prepare()
    .execute();
  return candidatesOf(found.map(({ row }) => row));
}

// Prepare only common shapes and bind probe counts as parameters. Each extra
// variation in the SQL text costs memory on every connection that prepares it.
function commonNameQuery(plan: SuggestPlan) {
  return plan.markedWords.length === 0 && !plan.joinedByOr && plan.readWords.length === 0;
}

function candidateQuery(plan: SuggestPlan, every: boolean, earlyStop: boolean): SQL {
  const tf = plan.typedFolded;
  const pass = passes(plan, false);
  const prefixed = startsWith(sql`i.folded`, tf);
  const noPass = plan.markedWords.length === 0 && !plan.joinedByOr;
  const canEarlyStop = earlyStop && !every && noPass;
  const keepGoing = canEarlyStop ? sql`NOT (SELECT done FROM early)` : sql`TRUE`;
  const prefixCtes: SQL[] = noPass
    ? [
        sql`p_rank AS (SELECT i.named_rank FROM ${index}
          WHERE ${prefixed} AND i.folded <> ${text(tf)}
          ORDER BY i.named_rank + 0 LIMIT ${lit(LIST_SIZE.prefix)})`,
        sql`p AS (SELECT i.row_id, i.named_rank, i.card_key, i.face, i.folded, i.row_kind,
            i.face_length, i.face_place FROM p_rank
          CROSS JOIN LATERAL (SELECT * FROM ${cardNameIndex} AS i
            WHERE i.named_rank = p_rank.named_rank LIMIT 1) AS i)`,
      ]
    : [
        sql`p AS (SELECT i.row_id, i.named_rank, i.card_key, i.face, i.folded, i.row_kind,
            i.face_length, i.face_place FROM ${index}
          WHERE ${prefixed} AND i.folded <> ${text(tf)} AND ${pass}
          ORDER BY i.named_rank + 0 LIMIT ${lit(LIST_SIZE.prefix)})`,
      ];
  const lists: SQL[] = [
    sql`e AS (SELECT i.row_id, i.named_rank, i.card_key, i.face, i.folded, i.row_kind,
      i.face_length, i.face_place FROM ${index}
      WHERE i.folded = ${text(tf)} AND ${pass})`,
    ...prefixCtes,
    sql`t AS (SELECT i.row_id, i.named_rank, i.card_key, i.face, i.row_kind,
      i.face_length, i.face_place FROM ${index}
      WHERE i.the_stripped = ${text(tf)} AND ${pass})`,
  ];
  const found: SQL[] = [
    sql`SELECT ${lit(LIST.exact)} AS list, named_rank AS ord, row_id, false AS flag,
      0 AS word_list, 0::float8 AS score FROM e`,
    sql`SELECT ${lit(LIST.prefix)}, named_rank, row_id, false, 0, 0 FROM p`,
    sql`SELECT ${lit(LIST.theStripped)}, named_rank, row_id, false, 0, 0 FROM t`,
  ];
  if (noPass) {
    lists.push(sharedFaces);
    found.push(sql`SELECT ${lit(LIST.sharedFaces)}, named_rank, row_id, false, 0, 0 FROM s`);
  }
  if (canEarlyStop) {
    lists.push(...earlyDoneCtes(plan));
  }
  lists.push(sql`spx AS (SELECT EXISTS (SELECT FROM ${index}
    WHERE ${keepGoing} AND ${prefixed} AND starts_with(i.spaced, ${text(plan.typedSpaced)})) AS found)`);
  found.push(
    sql`SELECT ${lit(LIST.spacedPrefix)}, 0, NULL, true, 0, 0 WHERE (SELECT found FROM spx)`,
  );
  if (plan.acronymKey !== null) {
    lists.push(sql`a AS (SELECT i.row_id, i.named_rank, i.acronyms[1] <> ${text(tf)} AS spoken
      FROM ${cardNameMwkey} AS k CROSS JOIN unnest(k.row_ids) AS r (row_id) ${rowById(sql`r.row_id`)}
      WHERE ${keepGoing} AND k.k = ${plan.acronymKey}::bigint AND ${text(tf)} = ANY (i.acronyms))`);
    found.push(sql`SELECT ${lit(LIST.acronym)}, named_rank, row_id, spoken, 0, 0 FROM a`);
  }
  if (plan.words.length > 0) {
    lists.push(...wordLists(plan, keepGoing));
    found.push(sql`SELECT ${lit(LIST.word)}, named_rank, row_id, whole, list, 0 FROM w`);
  }
  lists.push(...infix(plan, pass, keepGoing));
  found.push(sql`SELECT ${lit(LIST.infix)}, named_rank, row_id, false, 0, 0 FROM x`);
  if (plan.fuzzy !== null) {
    lists.push(...fuzzyPool(plan, plan.fuzzy, every, keepGoing));
    found.push(sql`SELECT ${lit(LIST.pool)}, row_number() OVER (ORDER BY score DESC, named_rank),
      row_id, false, 0, score FROM pool`);
  }
  const listed = sql.join(lists, sql`, `);
  const all = sql.join(found, sql` UNION ALL `);
  return sql`WITH ${listed}, found AS (${all})
    SELECT f.list, f.flag, f.word_list, f.score, i.row_id, i.card_key::text, i.name, i.face,
      i.folded, i.spaced, i.prior, i.named_rank, i.row_kind, i.face_place, i.face_length,
      i.is_front, i.sets, i.game_changer, i.word_count, v.first_count, v.first_min_prior
    FROM found AS f
    LEFT JOIN LATERAL (SELECT * FROM ${cardNameIndex} AS i WHERE i.row_id = f.row_id LIMIT 1) AS i
      ON TRUE
    LEFT JOIN LATERAL (SELECT v.first_count, v.first_min_prior FROM ${cardNameVocab} AS v
      WHERE f.list = ${lit(LIST.pool)} AND v.word = split_part(i.spaced, ' ', 1) LIMIT 1) AS v
      ON TRUE
    ORDER BY f.list, f.ord`;
}

// The names sharing a face with a name the typed text starts, read only when too many
// names start it to list each.
const sharedFaces = sql`s AS (SELECT i.row_id, i.named_rank, i.card_key, i.face, i.folded,
    i.row_kind, i.face_length, i.face_place
  FROM (SELECT DISTINCT face, folded, row_kind >= 2 AS alias
    FROM (SELECT face, folded, row_kind FROM e UNION ALL SELECT face, folded, row_kind FROM p)
      AS listed) AS f
  CROSS JOIN LATERAL (SELECT i.row_id, i.named_rank, i.card_key, i.face, i.folded, i.row_kind,
    i.face_length, i.face_place FROM ${index}
    WHERE i.folded = f.folded AND i.face = f.face AND (i.row_kind >= 2) = f.alias OFFSET 0) AS i
  WHERE (SELECT count(*) FROM p) > ${lit(LIST_SIZE.prefix / 2)})`;

// Mirrors suggest-rank.ts's early return inside the single SQL statement so prefix hits
// skip acronyms, word lists, infix and fuzzy pool without a second round trip.
function earlyDoneCtes(plan: SuggestPlan): SQL[] {
  const tf = plan.typedFolded;
  const mayPromoteAcronym = plan.words.length === 1 && tf.length === 3;
  const alias = lit(ROW_KIND.flavorName);
  return [
    sql`e_p AS (
      SELECT ${lit(TIER.exact)} AS tier, card_key, face, row_kind, face_length, face_place,
        named_rank FROM e
      UNION ALL
      SELECT ${lit(TIER.prefix)}, p.card_key, p.face, p.row_kind, p.face_length, p.face_place,
        p.named_rank FROM p
      WHERE (SELECT count(*) FROM p) <= ${lit(32)}
        OR p.card_key IN (SELECT card_key FROM (
          SELECT card_key, min(named_rank) AS first_rank FROM p GROUP BY card_key
          ORDER BY first_rank LIMIT ${lit(16)}) AS top_p)
    )`,
    sql`e_rows AS (
      SELECT * FROM e_p
      UNION ALL
      SELECT CASE WHEN length(s.folded) = length(${text(tf)}) THEN ${lit(TIER.exact)}
          ELSE ${lit(TIER.prefix)} END,
        s.card_key, s.face, s.row_kind, s.face_length, s.face_place, s.named_rank
      FROM s
      WHERE EXISTS (SELECT FROM e_p WHERE e_p.face = s.face
        AND (e_p.row_kind >= ${alias}) = (s.row_kind >= ${alias}))
      UNION ALL
      SELECT CASE WHEN t.row_kind >= ${alias} THEN ${lit(TIER.aliasTheExact)}
          ELSE ${lit(TIER.theExact)} END,
        t.card_key, t.face, t.row_kind, t.face_length, t.face_place, t.named_rank
      FROM t
    )`,
    sql`e_cards AS (
      SELECT DISTINCT ON (card_key) tier, face, row_kind
      FROM e_rows
      ORDER BY card_key, tier, row_kind >= ${alias}, face_length, row_kind,
        face_place NULLS LAST, named_rank
    )`,
    sql`e_faces AS (
      SELECT DISTINCT ON (row_kind >= ${alias}, face) tier, row_kind
      FROM e_cards
      ORDER BY row_kind >= ${alias}, face, row_kind, tier
    )`,
    sql`early AS (
      SELECT (EXISTS (SELECT FROM e) OR EXISTS (SELECT FROM p))
        AND (SELECT count(*) FROM e_faces) >= ${lit(MOST_NAMES)}
        AND NOT (${mayPromoteAcronym}::boolean
          AND NOT EXISTS (SELECT FROM e_faces WHERE tier IN (${lit(TIER.exact)}, ${lit(TIER.theExact)}))
          AND (SELECT count(*) FROM e_faces
            WHERE tier = ${lit(TIER.prefix)} AND row_kind < ${alias}) < ${lit(MOST_NAMES)})
        AS done
    )`,
  ];
}

// Names holding a word starting with each typed word. One typed word lists them all; more
// list those holding them in order and one whole, in order and none whole, and all whole
// but out of order.
function wordLists(plan: SuggestPlan, keepGoing: SQL): SQL[] {
  const pass = passes(plan, true);
  const [first] = plan.words;
  if (plan.words.length === 1) {
    const columns = sql`i.row_id, i.named_rank, ${lit(WORD_LIST.one)} AS list,
      ${holdsWord(first!)} AS whole`;
    const starting = startsWith(sql`v.word`, first!);
    const most = lit(LIST_SIZE.words);
    return [
      sql`w_size AS (SELECT coalesce(sum(v.doc_freq), 0) AS n FROM ${cardNameVocab} AS v
        WHERE ${keepGoing} AND ${starting})`,
      sql`w AS ((SELECT ${columns}
          FROM (SELECT DISTINCT unnest(v.row_ids) AS row_id FROM ${cardNameVocab} AS v
            WHERE ${keepGoing} AND ${starting}) AS f ${rowById(sql`f.row_id`)}
          WHERE ${keepGoing} AND (SELECT n FROM w_size) <= ${lit(WALK_FROM)} AND ${pass}
          ORDER BY i.named_rank LIMIT ${most})
        UNION ALL (SELECT ${columns} FROM ${index}
          WHERE ${keepGoing} AND (SELECT n FROM w_size) > ${lit(WALK_FROM)}
            AND ${holdsWordStarting(first!)} AND ${pass}
          ORDER BY i.named_rank LIMIT ${most}))`,
    ];
  }
  const typed = plan.words.map((word, ord) => ({ ord, word, after: after(word) }));
  const inOrderPattern = `% ${plan.words.join("% ")}%`;
  const inOrder = sql`(' ' || i.spaced) LIKE ${text(inOrderPattern)}`;
  const wholeCount = sql`(SELECT count(*) FROM w_size AS t
    WHERE (' ' || i.spaced || ' ') LIKE '% ' || t.word || ' %')`;
  const lists = [
    sql`(SELECT row_id, named_rank, ${lit(WORD_LIST.word)} AS list,
      whole_count = ${plan.words.length} AS whole FROM w_row
      WHERE in_order AND whole_count > 0 ORDER BY named_rank LIMIT ${lit(LIST_SIZE.words)})`,
    sql`(SELECT row_id, named_rank, ${lit(WORD_LIST.part)}, false FROM w_row
      WHERE in_order AND whole_count = 0 ORDER BY named_rank LIMIT ${lit(LIST_SIZE.words)})`,
  ];
  if (!plan.joinedByOr) {
    lists.push(sql`(SELECT row_id, named_rank, ${lit(WORD_LIST.outOfOrder)}, false FROM w_row
      WHERE NOT in_order AND whole_count = ${plan.words.length}
      ORDER BY named_rank LIMIT ${lit(LIST_SIZE.outOfOrder)})`);
  }
  // Read from w_size, as whole_count is, so every count of typed words shares one statement.
  const allStarting = sql`NOT EXISTS (SELECT FROM w_size AS t
    WHERE (' ' || i.spaced) NOT LIKE '% ' || t.word || '%')`;
  const wordLists = sql.join(lists, sql` UNION ALL `);
  return [
    sql`w_size AS (SELECT t.ord, t.word, t.after,
        (SELECT coalesce(sum(v.doc_freq), 0) FROM ${cardNameVocab} AS v
          WHERE v.word ~>=~ t.word AND v.word ~<~ t.after) AS n
      FROM jsonb_to_recordset(${json(typed)}) AS t (ord int, word text, after text)
      WHERE ${keepGoing} LIMIT ${plan.words.length})`,
    sql`w_rarest AS (SELECT * FROM w_size ORDER BY n, ord LIMIT 1)`,
    sql`w_found AS (SELECT unnest(v.row_ids) AS row_id
        FROM w_rarest AS r JOIN ${cardNameVocab} AS v ON v.word ~>=~ r.word AND v.word ~<~ r.after
        WHERE ${keepGoing} AND r.n <= ${lit(WALK_FROM)}
      UNION ALL
      SELECT u.row_id FROM (SELECT * FROM w_size ORDER BY n, ord LIMIT 2) AS t
        CROSS JOIN LATERAL (
          SELECT DISTINCT unnest(v.row_ids) AS row_id FROM ${cardNameVocab} AS v
          WHERE v.word ~>=~ t.word AND v.word ~<~ t.after) AS u
      WHERE ${keepGoing} AND (SELECT n FROM w_rarest) > ${lit(WALK_FROM)}
      GROUP BY u.row_id HAVING count(*) = 2)`,
    sql`w_row AS (SELECT i.row_id, i.named_rank, ${inOrder} AS in_order, ${wholeCount} AS whole_count
      FROM (SELECT DISTINCT row_id FROM w_found) AS f ${rowById(sql`f.row_id`)}
      WHERE ${pass} AND ${allStarting})`,
    sql`w AS (${wordLists})`,
  ];
}

// Names holding the typed text inside. Three letters or more look among the names holding
// its rarest three-letter run. Two letters look among the most popular names first, then,
// when too few of those hold them, among the names holding a run of three starting or
// ending with them.
function infix(plan: SuggestPlan, pass: SQL, keepGoing: SQL): SQL[] {
  const tf = plan.typedFolded;
  const holds = sql`strpos(i.folded, ${text(tf)}) > 0`;
  if (tf.length === 2) {
    const runs = [...LETTERS_AND_DIGITS].flatMap((letter) => [tf + letter, letter + tf]);
    const keys = runs.map((run) => keyRange(KEY_KIND.trigram, run, WHOLE_KEY_BITS)[0]);
    const most = lit(LIST_SIZE.twoLetterInfix);
    const fewer = sql`(SELECT count(*) FROM x_head) < ${most}`;
    return [
      sql`x_head AS (SELECT i.row_id, i.named_rank FROM ${index}
        WHERE ${keepGoing} AND i.named_rank < ${lit(POPULAR_NAMES)} AND ${holds} AND ${pass}
        ORDER BY i.named_rank LIMIT ${most})`,
      sql`x AS (SELECT * FROM x_head WHERE NOT ${fewer}
        UNION ALL (SELECT i.row_id, i.named_rank
          FROM (SELECT unnest(k.row_ids) AS row_id FROM ${cardNameMwkey} AS k
              WHERE ${keepGoing} AND k.k = ANY (${keyList(keys)})
            UNION SELECT n.row_id FROM ${cardNameIndex} AS n
              WHERE ${keepGoing} AND n.folded = ${text(tf)}) AS f
          ${rowById(sql`f.row_id`)}
          WHERE ${keepGoing} AND ${fewer} AND ${holds} AND ${pass}
          ORDER BY i.named_rank LIMIT ${most}))`,
    ];
  }
  return [
    sql`x_run AS (SELECT k.row_ids FROM unnest(${keyList(plan.trigramKeys)}) WITH ORDINALITY
        AS t (key, ord)
      LEFT JOIN LATERAL (SELECT k.row_ids FROM ${cardNameMwkey} AS k WHERE k.k = t.key LIMIT 1)
        AS k ON TRUE
      WHERE ${keepGoing}
      ORDER BY coalesce(cardinality(k.row_ids), 0), t.ord LIMIT 1)`,
    // A run's names are kept in named_rank order, so this stops at the last one it lists.
    sql`x AS (SELECT i.row_id, i.named_rank
      FROM unnest((SELECT row_ids FROM x_run)) WITH ORDINALITY AS r (row_id, ord)
      ${rowById(sql`r.row_id`)}
      WHERE ${keepGoing} AND ${holds} AND ${pass} ORDER BY r.ord LIMIT ${lit(LIST_SIZE.infix)})`,
  ];
}

// The names a misspelled text may mean, scored by the typed words their words resemble
// and by the whole text, best first. Skipped when a name is the typed text, or starts with
// it word for word, or when a card's own name is the typed text after "The", since the
// ranker then lists no misspellings. Another name after "The" isn't enough: the ranker may
// list its card by a name that only starts with the typed text.
function fuzzyPool(plan: SuggestPlan, fuzzy: FuzzyPlan, every: boolean, keepGoing: SQL): SQL[] {
  const runs =
    every || plan.markedWords.length > 0
      ? sql`TRUE`
      : sql`${keepGoing} AND NOT (EXISTS (SELECT FROM e) OR (SELECT found FROM spx)
          OR EXISTS (SELECT FROM t WHERE row_kind < ${lit(ROW_KIND.flavorName)}))`;
  const probes = fuzzy.probes.map((probe, i) => ({
    i,
    word: probe.word,
    spelling: probe.spelling,
    how: probe.how,
    text: probe.text,
    after: after(probe.text),
    low: probe.low,
    high: probe.high,
    most: probe.most,
    strength: probe.strength,
    strong: probe.strong,
    unless_word: probe.unlessWord,
    strong_below: probe.strongBelow,
    stopword: probe.stopword,
    second: probe.second,
  }));
  const nameProbes = fuzzy.nameProbes.map((probe) => ({
    how: probe.how,
    text: probe.text,
    low: probe.low,
    high: probe.high,
    most_words: probe.mostWords,
    most_names: probe.mostNames,
    weight: probe.weight,
  }));
  const stopped = fuzzy.stopwordWords.map((stopword) => stopword && fuzzy.anyNonStop);
  const single = fuzzy.words.length === 1;
  const tie = single ? sql`v.first_min_prior` : sql`v.idf DESC`;
  const mostWords = single ? 48 : 32;
  const last = fuzzy.lastWordPrefix;
  const lastPattern = last === null ? null : `% ${last}%`;
  const lastBonus = last === null ? 0 : LAST_WORD_BONUS;
  const keyHit = (from: SQL) =>
    sql`${from} CROSS JOIN LATERAL ${keysIn(cardNameVkey, sql`p`)}
      CROSS JOIN unnest(k.word_ids) AS h (word_id)`;
  const prefixHit = (how: number, longer: SQL) =>
    sql`SELECT p.word, p.strength, h.word_id FROM weak_ran AS p CROSS JOIN LATERAL (
      SELECT v.word_id FROM ${cardNameVocab} AS v
      WHERE p.how = ${lit(how)} AND v.word ~>=~ p.text AND v.word ~<~ p.after${longer}
      ORDER BY v.word LIMIT p.most) AS h`;
  const longer = sql` AND length(v.word) > length(p.text)`;
  const nameProbesOf = (how: NameProbeHow) => {
    const count = fuzzy.nameProbes.filter((probe) => probe.how === how).length;
    return sql`(SELECT * FROM name_probe WHERE how = ${lit(how)} LIMIT ${count}) AS np`;
  };
  return [
    sql`f_runs AS (SELECT ${runs} AS runs)`,
    sql`probe AS (SELECT p.* FROM jsonb_to_recordset(${json(probes)}) AS p (i int, word int,
        spelling int, how int, text text, after text, low bigint, high bigint, most int,
        strength int, strong boolean, unless_word boolean, strong_below int, stopword boolean,
        second boolean)
      WHERE (SELECT runs FROM f_runs) LIMIT ${probes.length})`,
    sql`whole_word AS (SELECT p.word, p.spelling FROM probe AS p ${wordWhere(sql`v.word = p.text`)}
      WHERE p.how = ${lit(PROBE.word)} AND p.strength = ${lit(WHOLE_WORD_STRENGTH)})`,
    sql`ran AS (SELECT p.* FROM probe AS p
      WHERE NOT ((p.unless_word OR p.stopword) AND EXISTS (SELECT FROM whole_word AS x
        WHERE x.word = p.word AND x.spelling = p.spelling)))`,
    sql`strong_hit AS (
      SELECT p.i, p.word, p.spelling, p.second, p.strength, v.word_id
        FROM ran AS p ${wordWhere(sql`v.word = p.text`)}
        WHERE p.strong AND p.how = ${lit(PROBE.word)}
      UNION ALL
      SELECT DISTINCT p.i, p.word, p.spelling, p.second, p.strength, h.word_id
        FROM ${keyHit(sql`ran AS p`)} WHERE p.strong AND p.how = ${lit(PROBE.key)})`,
    sql`british_strong AS (SELECT DISTINCT word FROM strong_hit WHERE spelling = 0)`,
    sql`kept_strong AS (SELECT * FROM strong_hit AS h
      WHERE NOT (h.second AND h.word IN (SELECT word FROM british_strong)))`,
    sql`weak_ran AS (SELECT p.* FROM ran AS p
      WHERE NOT p.strong AND NOT (p.second AND p.word IN (SELECT word FROM british_strong))
        AND (p.strong_below = 0 OR (SELECT count(*) FROM kept_strong AS s
          WHERE s.word = p.word AND s.spelling = p.spelling) < p.strong_below))`,
    sql`weak_hit AS (${prefixHit(PROBE.longer, longer)}
      UNION ALL ${prefixHit(PROBE.starting, sql``)}
      UNION ALL SELECT p.word, p.strength, h.word_id FROM ${keyHit(sql`weak_ran AS p`)}
        WHERE p.how = ${lit(PROBE.key)})`,
    sql`matched AS (SELECT word, word_id, max(strength) AS strength FROM (
        SELECT word, word_id, strength FROM kept_strong
        UNION ALL SELECT word, word_id, strength FROM weak_hit) AS h
      GROUP BY word, word_id)`,
    sql`index_size AS (SELECT max(row_id) + 1 AS n FROM ${cardNameIndex})`,
    // LIMIT 1 keeps each word a lookup: joined, Postgres may hash the whole vocabulary.
    sql`picked AS (SELECT m.word, m.strength, v.doc_freq, v.row_ids, v.idf,
        row_number() OVER (PARTITION BY m.word ORDER BY m.strength DESC, ${tie}, m.word_id) AS place
      FROM matched AS m CROSS JOIN LATERAL (SELECT v.doc_freq, v.row_ids, v.first_min_prior,
        ${idf} AS idf FROM ${cardNameVocab} AS v WHERE v.word_id = m.word_id LIMIT 1) AS v)`,
    sql`word_row AS (SELECT pk.word, r.row_id, max(pk.strength * pk.idf) AS weight
      FROM picked AS pk CROSS JOIN LATERAL unnest(pk.row_ids[1:${taken(stopped)}]) AS r (row_id)
      WHERE pk.place <= ${lit(mostWords)}
      GROUP BY pk.word, r.row_id)`,
    sql`name_probe AS (SELECT np.* FROM jsonb_to_recordset(${json(nameProbes)}) AS np (how int,
        text text, low bigint, high bigint, most_words int, most_names int, weight bigint)
      WHERE (SELECT runs FROM f_runs))`,
    sql`fold_row AS (SELECT row_id, max(weight) AS weight FROM (
        SELECT h.row_id, np.weight FROM ${nameProbesOf(NAME_PROBE.folded)} CROSS JOIN LATERAL (
          SELECT i.row_id FROM ${index} WHERE i.folded = np.text OFFSET 0) AS h
        UNION ALL
        SELECT h.row_id, np.weight FROM ${nameProbesOf(NAME_PROBE.nameKey)} CROSS JOIN LATERAL (
          SELECT i.row_id FROM (SELECT DISTINCT unnest(k.row_ids) AS row_id
            FROM ${keysIn(cardNameMwkey, sql`np`)}) AS f
          ${rowById(sql`f.row_id`)}
          ORDER BY i.named_rank LIMIT np.most_names) AS h
        UNION ALL
        SELECT r.row_id, np.weight FROM ${nameProbesOf(NAME_PROBE.word)} CROSS JOIN LATERAL (
          SELECT v.row_ids FROM ${cardNameVocab} AS v WHERE v.word = np.text LIMIT 1) AS v
          CROSS JOIN unnest(v.row_ids[1:np.most_names]) AS r (row_id)
        UNION ALL
        SELECT r.row_id, np.weight FROM ${nameProbesOf(NAME_PROBE.wordKey)} CROSS JOIN LATERAL (
          SELECT DISTINCT h.word_id FROM ${keysIn(cardNameVkey, sql`np`)}
            CROSS JOIN unnest(k.word_ids) AS h (word_id)
          ORDER BY h.word_id LIMIT np.most_words) AS h
          ${wordWhere(sql`v.word_id = h.word_id`)}
          CROSS JOIN unnest(v.row_ids[1:np.most_names]) AS r (row_id)) AS f
      GROUP BY row_id)`,
    sql`scored AS (SELECT row_id, sum(weight)
        + CASE WHEN count(*) FILTER (WHERE word >= 0) >= 2
          THEN ${lit(COVERED_WORD_BONUS)} * count(*) FILTER (WHERE word >= 0) ELSE 0 END AS score
      FROM (SELECT word, row_id, weight FROM word_row
        UNION ALL SELECT -1, row_id, weight FROM fold_row) AS c
      GROUP BY row_id)`,
    sql`cut AS (SELECT coalesce((SELECT score FROM scored ORDER BY score DESC
      LIMIT 1 OFFSET ${lit(LIST_SIZE.fuzzyPool - 1)}), -1) AS score)`,
    sql`pool AS (SELECT * FROM (SELECT s.row_id, i.named_rank,
          (s.score + CASE WHEN ${lastPattern}::text IS NOT NULL
            AND (' ' || i.spaced) LIKE ${lastPattern}::text THEN ${lastBonus}::int ELSE 0 END)::float8 AS score
        FROM scored AS s ${rowById(sql`s.row_id`)}
        WHERE s.score >= (SELECT score FROM cut) - ${lastBonus}::int) AS near
      ORDER BY score DESC, named_rank LIMIT ${lit(LIST_SIZE.fuzzyPool)})`,
  ];
}

/** A word's rarity in ten-thousandths. The search daemon's snapshot stores the same number. */
export const wordRarity = (docFreq: SQL, rows: SQL) =>
  sql`round(10000 * (ln((${rows} + 1)::float8 / (${docFreq} + 1)) + 1))::bigint`;

const idf = wordRarity(sql`v.doc_freq`, sql`(SELECT n FROM index_size)`);

// How many of a word's names a fuzzy word expands to. The search daemon's
// postings_taken gives the same count.
function taken(stopped: boolean[]): SQL {
  const whole = sql`pk.strength >= ${lit(WHOLE_WORD_STRENGTH)}`;
  return sql`least(CASE
    WHEN (${json(stopped)} ->> pk.word)::boolean THEN CASE WHEN ${whole} THEN 40 ELSE 8 END
    WHEN pk.doc_freq > 1500 THEN CASE WHEN ${whole} THEN 72 ELSE 16 END
    WHEN ${whole} THEN 900 WHEN pk.strength >= 78 THEN 300 WHEN pk.strength >= 65 THEN 96
    ELSE 40 END, pk.doc_freq)`;
}

interface FoundRow {
  list: number;
  flag: boolean;
  word_list: number;
  score: number;
  row_id: number | null;
  card_key: string;
  name: string;
  face: string;
  folded: string;
  spaced: string;
  prior: number | null;
  named_rank: number;
  row_kind: number;
  face_place: number | null;
  face_length: number;
  is_front: boolean;
  sets: number;
  game_changer: boolean;
  word_count: number;
  first_count: number | null;
  first_min_prior: number | null;
}

function nameRowOf(row: FoundRow): NameRow {
  return {
    rowId: row.row_id!,
    cardKey: row.card_key,
    name: row.name,
    face: row.face,
    folded: row.folded,
    spaced: row.spaced,
    prior: row.prior,
    namedRank: row.named_rank,
    rowKind: row.row_kind as RowKind,
    facePlace: row.face_place,
    faceLength: row.face_length,
    isFront: row.is_front,
    sets: row.sets,
    gameChanger: row.game_changer,
    wordCount: row.word_count,
  };
}

function candidatesOf(found: FoundRow[]): Candidates {
  const candidates: Candidates = {
    exact: [],
    prefix: [],
    sharedFaces: [],
    theStripped: [],
    spacedPrefix: false,
    acronyms: [],
    words: [],
    infix: [],
    pool: [],
  };
  for (const row of found) {
    if (row.list === LIST.spacedPrefix) {
      candidates.spacedPrefix = true;
      continue;
    }
    const name = nameRowOf(row);
    switch (row.list) {
      case LIST.exact:
        candidates.exact.push(name);
        break;
      case LIST.prefix:
        candidates.prefix.push(name);
        break;
      case LIST.sharedFaces:
        candidates.sharedFaces.push(name);
        break;
      case LIST.theStripped:
        candidates.theStripped.push(name);
        break;
      case LIST.acronym:
        candidates.acronyms.push({ row: name, spoken: row.flag });
        break;
      case LIST.word:
        candidates.words.push({ row: name, list: row.word_list as WordList, whole: row.flag });
        break;
      case LIST.infix:
        candidates.infix.push(name);
        break;
      case LIST.pool: {
        const firstWord: FirstWord | null =
          row.first_count === null
            ? null
            : { firstCount: row.first_count, firstMinPrior: row.first_min_prior! };
        candidates.pool.push({ row: name, score: row.score, firstWord });
        break;
      }
    }
  }
  return candidates;
}
