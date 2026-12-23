// The lists the name suggester fetches, compared with what each list is meant to hold. The
// real import fills Postgres with made-up cards, and a plain filter over all their names
// says what each list should hold for many typed texts. The daemon's answers, and every
// card it read for them, are compared with Postgres's. A normal run has 250 cards.
// LCB_PROOFS=full has 2,600, enough to pass the 1,500 and 2,000 names where a list is read
// another way.
// Covers src/db/search/suggest-candidates.ts and searchd/src/suggest/lists.rs, and both
// rankers where a list or a spelling changes the answer.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { suggestCandidates } from "@/db/search/suggest-candidates";
import { cardsAnswerReads, suggest } from "@/db/search/suggest";
import {
  KEY_BITS,
  LIST_SIZE,
  planOf,
  type SuggestPlan,
  type SuggestQuery,
} from "@/lib/search/suggest-plan";
import { KEY_KIND, keyRange, ROW_KIND } from "@/lib/search/suggest-keys";
import { rank, WORD_LIST, type NameRow } from "@/lib/search/suggest-rank";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
} from "../search-daemon-fixture";
import { importNamedCards, type NamedCard } from "./name-catalog";

const FULL = process.env.LCB_PROOFS === "full";
const LIMIT = { timeout: FULL ? 600_000 : 5_000 };
const CARDS = FULL ? 2_600 : 250;

const WORDS = (
  "storm stormy storms stone sol solar soldier ring rings rin the of and a to in grey gray armour " +
  "x2 fire ire realm ice might meek mass lightning bolt light jace dragon th st qu gh wind window"
).split(" ");

// Hundreds of words a letter or two apart, so a typed word is close to more of them than
// the 48, or 32 beside another word, that the misspelling search keeps.
const CLOSE_WORDS = ["sto", "sol", "ri", "ma"].flatMap((start) =>
  [..."aeiourstlnm"].flatMap((a) => [..."aeiourstlnmdk"].map((b) => start + a + b)),
);

// Two words whose hashed sounds share a range, though they sound nothing alike.
const SHARED_RANGE = ["dakatar", "kibiluk"] as const;

// Numbers that look random and are the same in every run.
function picks(seed: number) {
  let state = seed;
  return (most: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % most;
  };
}

// "dol rin" is the first card's other name without its "The". The card is listed by its own
// name instead, which only starts with the text, so the second card may follow as a
// misspelling.
const OTHER_NAME_AFTER_THE: NamedCard[] = [
  { name: "Dolrin Gale", rank: 10, otherNames: ["The Dol Rin"] },
  { name: "Dul Rin", rank: 20 },
];

function madeUpCards(count: number): NamedCard[] {
  const below = picks(11);
  const word = () => WORDS[below(WORDS.length)]!;
  const name = (n: number) => {
    const words = Array.from({ length: below(4) }, word);
    words.splice(below(words.length + 1), 0, CLOSE_WORDS[n % CLOSE_WORDS.length]!);
    // Most names hold a word starting with "storm", so its list is long.
    if (below(10) < 8) words.splice(below(words.length + 1), 0, WORDS[below(3)]!);
    if (below(6) === 0) words.unshift("The");
    return words.map((text) => text[0]!.toUpperCase() + text.slice(1)).join(" ");
  };
  const cards = Array.from({ length: count }, (_, n) => ({
    // One common name, so many cards share a face.
    name: n % 9 === 0 ? "Solar Wind" : name(n),
    rank: below(10) === 0 ? undefined : 1 + below(count),
    otherNames: below(12) === 0 ? [name(n)] : [],
  }));
  return [...cards, ...OTHER_NAME_AFTER_THE, ...SHARED_RANGE.map((name) => ({ name }))];
}

interface IndexedName {
  row_id: number;
  folded: string;
  spaced: string;
  name_matched: string;
  the_stripped: string | null;
  acronyms: string[];
  face: string;
  row_kind: number;
}

let database: TestDatabase;
// Every name in the index, most popular first.
let names: IndexedName[];

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await importNamedCards(database, madeUpCards(CARDS));
  names = await database.rows<IndexedName>(
    sql`SELECT row_id, folded, spaced, name_matched, the_stripped, acronyms, face, row_kind
      FROM card_name_index ORDER BY named_rank`,
  );
}, 120_000);

afterAll(async () => {
  await resetScryfall(database);
  await closeDaemonDatabase(database);
});

const queryFor = (text: string, more: Partial<SuggestQuery> = {}): SuggestQuery => ({
  typedFolded: text.replaceAll(" ", ""),
  typedSpaced: text,
  readWords: text.split(" "),
  markedWords: [],
  joinedByOr: false,
  ...more,
});

// Texts of every kind the lists treat apart: two letters, a word's start, several words in
// and out of order, a name, a name without its "The", and slips of names.
function typedTexts(count: number): string[] {
  const below = picks(5);
  const start = () => {
    const word = WORDS[below(WORDS.length)]!;
    return word.slice(0, 1 + below(word.length));
  };
  const texts = new Set([
    "storm",
    "st",
    "or",
    "th",
    "solar wind",
    "solarwind",
    "sola",
    "ire",
    "wi",
    // Close to more words than are kept.
    "stola",
    "stoe stoli",
    "dol rin",
    // Slips beside a word in British spelling, as a few names are printed.
    "grey strom",
    "solr grey",
  ]);
  while (texts.size < count) {
    const { spaced } = names[below(names.length)]!;
    const at = below(spaced.length);
    const kinds = [
      () => Array.from({ length: 1 + below(3) }, start).join(" "),
      () => spaced.slice(0, 2 + below(spaced.length)).trim(),
      () => spaced.replace(/^the /, ""),
      () => (spaced.slice(0, at) + spaced.slice(at + 1)).replaceAll(/ +/g, " ").trim(),
      () => spaced.split(" ").reverse().join(" "),
      () => spaced.replaceAll(" ", "").slice(at, at + 2 + below(4)),
    ];
    const text = kinds[below(kinds.length)]!();
    if (text.replaceAll(" ", "").length >= 2) texts.add(text);
  }
  return [...texts];
}

// What each list should hold, from the whole index.
function meant(plan: SuggestPlan) {
  const { typedFolded: tf, typedSpaced, words } = plan;
  const words_ = ({ spaced }: IndexedName) => spaced.split(" ");
  const starts = (name: IndexedName, text: string) => ` ${name.spaced}`.includes(` ${text}`);
  const passing = names.filter(
    (name) =>
      plan.markedWords.every((word) => name.name_matched.includes(word)) &&
      (!plan.joinedByOr || starts(name, typedSpaced)),
  );
  const read = passing.filter(({ folded }) =>
    plan.readWords.every((word) => folded.includes(word)),
  );
  const ids = (found: IndexedName[]) => found.map(({ row_id }) => row_id);
  const exact = passing.filter(({ folded }) => folded === tf);
  const prefix = passing
    .filter(({ folded }) => folded.startsWith(tf) && folded !== tf)
    .slice(0, LIST_SIZE.prefix);
  const alias = ({ row_kind }: IndexedName) => row_kind >= ROW_KIND.flavorName;
  const faceKeys = new Set(
    [...exact, ...prefix].map((name) => `${name.folded} ${name.face} ${alias(name)}`),
  );
  const shares =
    plan.markedWords.length === 0 && !plan.joinedByOr && prefix.length > LIST_SIZE.prefix / 2;
  const inOrder = new RegExp(words.map((word) => ` ${word}.*`).join(""));
  const isInOrder = ({ spaced }: IndexedName) => inOrder.test(` ${spaced}`);
  const wholes = (name: IndexedName) => words.filter((word) => words_(name).includes(word)).length;
  const hit = (list: number, whole: (name: IndexedName) => boolean) => (name: IndexedName) =>
    `${name.row_id} ${list} ${whole(name)}`;
  const isWhole = (name: IndexedName) => wholes(name) === words.length;
  return {
    exact: ids(exact),
    prefix: ids(prefix),
    sharedFaces: shares
      ? ids(names.filter((name) => faceKeys.has(`${name.folded} ${name.face} ${alias(name)}`)))
      : [],
    theStripped: ids(passing.filter(({ the_stripped }) => the_stripped === tf)),
    spacedPrefix: names.some(
      ({ folded, spaced }) => folded.startsWith(tf) && spaced.startsWith(typedSpaced),
    ),
    acronyms:
      plan.acronymKey === null ? [] : ids(names.filter(({ acronyms }) => acronyms.includes(tf))),
    words:
      words.length === 1
        ? read
            .filter((name) => starts(name, words[0]!))
            .slice(0, LIST_SIZE.words)
            .map(hit(WORD_LIST.one, isWhole))
        : [
            ...read
              .filter((name) => isInOrder(name) && wholes(name) > 0)
              .slice(0, LIST_SIZE.words)
              .map(hit(WORD_LIST.word, isWhole)),
            ...read
              .filter((name) => isInOrder(name) && wholes(name) === 0)
              .slice(0, LIST_SIZE.words)
              .map(hit(WORD_LIST.part, () => false)),
            ...read
              .filter((name) => !plan.joinedByOr && !isInOrder(name) && isWhole(name))
              .slice(0, LIST_SIZE.outOfOrder)
              .map(hit(WORD_LIST.outOfOrder, () => false)),
          ],
    infix: ids(
      passing
        .filter(({ folded }) => folded.includes(tf))
        .slice(0, tf.length === 2 ? LIST_SIZE.twoLetterInfix : LIST_SIZE.infix),
    ),
  };
}

async function fetched(plan: SuggestPlan) {
  const lists = await suggestCandidates(database.db, plan, "once");
  const ids = (rows: NameRow[]) => rows.map(({ rowId }) => rowId);
  return {
    exact: ids(lists.exact),
    prefix: ids(lists.prefix),
    sharedFaces: ids(lists.sharedFaces),
    theStripped: ids(lists.theStripped),
    spacedPrefix: lists.spacedPrefix,
    acronyms: ids(lists.acronyms.map(({ row }) => row)),
    words: lists.words
      .toSorted((a, b) => a.list - b.list || a.row.namedRank - b.row.namedRank)
      .map(({ row, list, whole }) => `${row.rowId} ${list} ${whole}`),
    infix: ids(lists.infix),
  };
}

// Names with the typed text's rarest run of three letters. The infix list looks at 400.
const withRarestRun = (tf: string) =>
  Math.min(
    ...Array.from({ length: tf.length - 2 }, (_, i) => {
      const run = tf.slice(i, i + 3);
      return names.filter(({ folded }) => folded.includes(run)).length;
    }),
  );

describe("the lists a suggestion reads", () => {
  it("hold the most popular names that fit, for every kind of typed text", LIMIT, async () => {
    for (const text of typedTexts(FULL ? 1_500 : 40)) {
      const plan = planOf(queryFor(text));
      const [got, want] = [await fetched(plan), meant(plan)];
      const tf = plan.typedFolded;
      if (tf.length > 2 && withRarestRun(tf) > LIST_SIZE.infixLooked) want.infix = got.infix;
      expect(got, text).toEqual(want);
    }
  });

  it("leave out names without a marked word, or without the text an OR joins", LIMIT, async () => {
    for (const text of typedTexts(FULL ? 300 : 18)) {
      const [first] = text.split(" ");
      for (const more of [{ markedWords: [first!, "s"] }, { joinedByOr: true, readWords: [] }]) {
        const plan = planOf(queryFor(text, more));
        const [got, want] = [await fetched(plan), meant(plan)];
        const tf = plan.typedFolded;
        if (tf.length > 2 && withRarestRun(tf) > LIST_SIZE.infixLooked) want.infix = got.infix;
        expect(got, text).toEqual(want);
      }
    }
  });
});

describe("the pool of names a misspelling may mean", () => {
  it("holds the names of every word whose key shares the typed word's range", async () => {
    const ranges = SHARED_RANGE.map((word) =>
      keyRange(KEY_KIND.wordPhonetic, word, KEY_BITS[KEY_KIND.wordPhonetic]!),
    );
    expect(ranges[0]).toEqual(ranges[1]);
    for (const typed of SHARED_RANGE) {
      const { pool } = await suggestCandidates(database.db, planOf(queryFor(typed)), "all");
      const pooled = pool.map(({ row }) => row.name);
      expect(pooled, typed).toEqual(expect.arrayContaining([...SHARED_RANGE]));
    }
  });

  it(
    "gives one answer in any order, and is left unread only when it can't change it",
    LIMIT,
    async () => {
      for (const text of typedTexts(FULL ? 1_500 : 60)) {
        const plan = planOf(queryFor(text));
        const read = await suggestCandidates(database.db, plan, "once");
        const { pool } = await suggestCandidates(database.db, plan, "all");
        const answer = rank(plan, read, false);
        expect(rank(plan, { ...read, pool }, false), text).toEqual(answer);
        expect(rank(plan, { ...read, pool: pool.toReversed() }, false), text).toEqual(answer);
      }
    },
  );
});

const gate = daemonTestGate("suggest-lists.test.ts");

describe.skipIf(gate.skip)("the daemon", () => {
  it("gives Postgres's names and confidence, having read the same cards", LIMIT, async () => {
    const daemon = await startSearchDaemon(gate.requireBinary(), "suggest-lists-");
    try {
      await verified(database, daemon.checkedGeneration());
      const texts = typedTexts(FULL ? 1_500 : 23);
      const answers = async () => {
        const all = [];
        for (const text of texts) {
          all.push([
            text,
            await suggest(database.db, text),
            await cardsAnswerReads(database.db, text),
          ]);
        }
        return all;
      };
      const fromPostgres = await answers();
      vi.stubEnv("LCB_SEARCH_SOCKET", daemon.socket);
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
      expect(await answers()).toEqual(fromPostgres);
    } finally {
      vi.unstubAllEnvs();
      await daemon.stop();
    }
  });
});
