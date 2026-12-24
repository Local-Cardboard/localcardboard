// Laws for every search word (src/db/search/engine.ts and each word group beside it): each
// word with each comparison, each listed value and one of every other kind of value. None is
// ever unknown of a printing or a copy, a word reads a copy only when the search joins
// copies, checks and cards read one snapshot, and a statement stays under Postgres's limit
// of parameters. A normal run takes a sample of the terms, and LCB_PROOFS=full them all.

import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows, type Db, type TimedRead } from "@/db/query";
import { prepareSqlSearch, search, termCondition, WORD_GROUPS } from "@/db/search/engine";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { printingShape } from "@/lib/scryfall/shapes";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import { readSearch, type Term } from "@/lib/search/reader";
import { asNameWord, isDisplayOption, searchWords } from "@/lib/search/words";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  cardShapeLines,
  criteriaLines,
  editedLine,
  extrasLines,
  flagLines,
  frameLines,
  layoutLines,
  loadPrintings,
  loadSets,
  lookLines,
  manaLines,
  searchLine,
  searchLines,
  setListLines,
  setsLines,
  statsLines,
  textLines,
  typeRuleLines,
} from "../search-fixtures";
import {
  COMPARISONS,
  FULL,
  inPassing,
  insertPrintings,
  NOWHERE,
  rendered,
} from "./search-sql-rows";

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, [searchLine("Shock")]);
});
afterAll(() => database.close());

const VALUES = [
  ...["1", "0", "x", "tou", "cmc", "even", "w", "c", "m", "{w}{2/u}", "2020-01-01", "2020"],
  ...["today", "lea", "bolt", "+", "~", "flying", "goblin", "en", "any", "rare", "paper"],
  ...["core", '"two words"', '"-"', '"!"', "/a/", "/^~/", "a,b"],
  "d573ef03-4730-45aa-93dd-e45ac1dbaf4a",
];

// Every term the reader takes as searched, in one spelling each: listed values as listed.
const words = Object.keys(searchWords).filter((word) => !isDisplayOption(word));
const termsOf = (word: string): { text: string; term: Term }[] => {
  const listed = Object.entries(searchWords[word]!.values ?? {})
    .filter(([, { built, noData }]) => built && !noData)
    .map(([value]) => value);
  return COMPARISONS.flatMap((comparison) =>
    [...listed, ...VALUES].flatMap((value) => {
      const text = word === "name" ? value : `${word}${comparison}${value}`;
      const reading = readSearch(text);
      if (!reading.ok || reading.terms.length !== 1) return [];
      const term = reading.terms[0]!;
      return term.treatment.kind === "searched" ? [{ text, term }] : [];
    }),
  );
};
const kindOf = ({ word, comparison, form, value }: Term) =>
  [word, comparison, form, value in (searchWords[word]!.values ?? {})].join(" ");
const firstOfEach = <T>(all: T[], key: (each: T) => string) => [
  ...new Map(all.toReversed().map((each) => [key(each), each])).values(),
];
const allTerms = firstOfEach(words.flatMap(termsOf), ({ text }) => text);
// Each is: value and copy word's value has a condition of its own. Other words' share one.
const ownConditions = [
  "is",
  ...WORD_GROUPS.flatMap((group) => Object.keys(group.copyConditions ?? {})),
];
const everyTerm = FULL
  ? allTerms
  : firstOfEach(allTerms, ({ text, term }) =>
      ownConditions.includes(term.word) && term.comparison === ":" ? text : kindOf(term),
    );
const sidesOf = (term: Term, context = NOWHERE) => ({
  printing: termCondition(term, "printing", context),
  pair: termCondition(term, "pair", context),
});

// A database that knows every value a check asks for.
const allKnown: TimedRead = (query) =>
  query({ execute: async () => [{ known: true, found: "{}" }] } as unknown as Db);

describe("a word that doesn't ask about a shop's copy", () => {
  it(`reads the same of a printing and of its copies (${everyTerm.length} terms)`, async () => {
    let withCopies = 0;
    for (const { text, term } of everyTerm) {
      const prepared = await prepareSqlSearch(allKnown, text, NOWHERE);
      if (!prepared.ok) throw new Error(text);
      const { printing, pair } = sidesOf(term);
      const same = JSON.stringify(rendered(printing)) === JSON.stringify(rendered(pair));
      if (prepared.pair) withCopies++;
      else expect(same, text).toBe(true);
    }
    expect(withCopies).toBeGreaterThan(10);
    expect(everyTerm.length - withCopies).toBeGreaterThan(500);
  });
});

describe("a word and the same word with a minus sign", () => {
  // Every field the import takes as null or missing, alone, on printings of each shape.
  const bases = [
    searchLine("Shock"),
    ...["transform", "reversible_card", "token", "saga", "split", "meld"].map((layout) =>
      [...layoutLines, ...searchLines, ...statsLines].find((line) =>
        line.includes(`"layout": "${layout}"`),
      ),
    ),
  ]
    .filter((line) => line !== undefined)
    .slice(0, FULL ? undefined : 2);
  const fieldsTaking = (
    missing: unknown,
    shape: Record<string, { safeParse(value: unknown): { success: boolean } }>,
  ) =>
    Object.entries(shape)
      .filter(([, field]) => field.safeParse(missing).success)
      .map(([name]) => name);
  const cardFields = [null, undefined].flatMap((missing) =>
    fieldsTaking(missing, printingShape.shape).map((name) => ({ name, missing })),
  );
  const faceShape = printingShape.shape.card_faces.unwrap().element.shape;
  const faceFields = [null, undefined].flatMap((missing) =>
    fieldsTaking(missing, faceShape).map((name) => ({ name, missing })),
  );
  let id = 1;
  const edits = bases.flatMap((base) => {
    const { card_faces: faces } = JSON.parse(base) as { card_faces?: Record<string, unknown>[] };
    const onFace = (faces ?? []).flatMap((_, place) =>
      faceFields.map(({ name, missing }) => ({
        cost: name === "mana_cost" && missing === null,
        change: {
          card_faces: faces!.map((face, i) => (i === place ? { ...face, [name]: missing } : face)),
        },
      })),
    );
    const onCard = cardFields.map(({ name, missing }) => ({
      cost: name === "mana_cost" && missing === null,
      change: { [name]: missing },
    }));
    return [{ cost: false, change: {} }, ...onCard, ...onFace].map(({ cost, change }) => ({
      cost,
      line: editedLine(base, id++, change),
    }));
  });
  // Real printings of many kinds beside them, each as the card file has it.
  const real = [
    ...[...layoutLines, ...cardShapeLines, ...searchLines],
    ...(FULL ? [...statsLines, ...manaLines, ...textLines, ...setsLines] : []),
    ...(FULL ? [...lookLines, ...criteriaLines, ...typeRuleLines, ...flagLines] : []),
    ...(FULL ? [...extrasLines, ...frameLines] : []),
  ].map((line) => ({ cost: false, line: editedLine(line, id++, {}) }));
  const lines = [...edits, ...real].filter(
    ({ line }) => processPrintingLine(line, 1).kind === "printing",
  );

  // A cost written null is a known gap in is:hybrid and is:phyrexian, and a card file
  // without a format one in f:, banned: and restricted: (test/counterexamples).
  const KNOWN_GAP = /^is[:=](hybrid|phyrexian)$/;

  it(`split the printings between them (${lines.length} printings)`, async () => {
    expect(lines.length).toBeGreaterThan(100);
    // A date: value that is neither a date nor a set's code is ignored before the search.
    const answerable = everyTerm.filter(
      ({ term: { word, value } }) => word !== "date" || /^\d{4}|^today$/.test(value),
    );
    await inPassing(database, async (tx, inTransaction) => {
      await rows(tx, insertPrintings(lines.map(({ line }) => line)));
      await loadSets(inTransaction, setListLines.slice(0, 40));
      await rows(
        tx,
        sql`INSERT INTO card_price (scryfall_id, provider, finish, price, currency, price_date)
        SELECT scryfall_id, 'tcgplayer', 'nonfoil', 1, 'USD', '2026-01-01' FROM card_printing
        WHERE collector_number LIKE '%1'`,
      );
      const nullCosts = JSON.stringify(
        lines.filter(({ cost }) => cost).map(({ line }) => JSON.parse(line).id),
      );
      const isNullCost = sql`card_printing.scryfall_id IN (
        SELECT jsonb_array_elements_text(${nullCosts}::text::jsonb)::uuid)`;
      const unknownIn = async (from: SQL, tests: { text: string; test: SQL }[]) => {
        const BATCH = 60;
        const unknown: string[] = [];
        for (let start = 0; start < tests.length; start += BATCH) {
          const batch = tests.slice(start, start + BATCH);
          const counts = batch.map(({ text, test }) =>
            KNOWN_GAP.test(text)
              ? sql`count(*) FILTER (WHERE (${test}) IS NULL AND NOT ${isNullCost})`
              : sql`count(*) FILTER (WHERE (${test}) IS NULL)`,
          );
          const [row] = await rows<{ unknown: number[] }>(
            tx,
            sql`SELECT to_json(ARRAY[${sql.join(counts, sql`, `)}]) AS unknown FROM ${from}`,
          );
          unknown.push(...batch.filter((_, i) => row!.unknown[i] !== 0).map(({ text }) => text));
        }
        return unknown;
      };
      const needsCopy = (test: SQL) => rendered(test).sql === "NULL::boolean";
      const ofPrintings = answerable
        .filter(({ term }, i) => FULL || term.comparison === ":" || i % 4 === 0)
        .map(({ text, term }) => ({ text, test: sidesOf(term).printing }));
      expect(
        await unknownIn(
          sql`card_printing`,
          ofPrintings.filter(({ test }) => !needsCopy(test)),
        ),
      ).toEqual([]);
      // A copy with a price and one without, in each finish.
      const copies = sql`card_printing CROSS JOIN LATERAL (
        SELECT card_printing.scryfall_id, 1 AS shop_id, finish, 'en' AS lang, shop_price
        FROM unnest(ARRAY['nonfoil', 'foil', 'etched']) AS finish,
          unnest(ARRAY[NULL, 1.5]) AS shop_price) AS stock_copy`;
      const ofCopies = answerable
        .map(({ text, term }) => ({ text, ...sidesOf(term) }))
        .filter(({ printing, pair }) => rendered(printing).sql !== rendered(pair).sql)
        .map(({ text, pair }) => ({ text, test: pair }));
      expect(ofCopies.length).toBeGreaterThan(10);
      expect(await unknownIn(copies, ofCopies)).toEqual([]);
    });
  }, 600_000);
});

interface Statement {
  text: string;
  params: number;
  transaction: number | undefined;
  snapshot: boolean;
}

// The test database, noting each statement and the transaction it runs in.
function watched(): { db: Db; statements: Statement[] } {
  const statements: Statement[] = [];
  let transactions = 0;
  const watch = (db: Db, transaction: number | undefined, snapshot: boolean): Db =>
    new Proxy(db, {
      get(target, key) {
        if (key === "execute") {
          return (query: SQL) => {
            const { sql: text, params } = rendered(query);
            statements.push({ text, params: params.length, transaction, snapshot });
            return target.execute(query);
          };
        }
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>, config?: { isolationLevel?: string }) => {
            const id = transaction ?? ++transactions;
            const inSnapshot = snapshot || config?.isolationLevel === "repeatable read";
            return target.transaction(
              (tx) => work(watch(tx, id, inSnapshot)),
              ...([config].filter(Boolean) as []),
            );
          };
        }
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return { db: watch(database.db, undefined, false), statements };
}

const isCards = ({ text }: Statement) => text.includes("counted.left_out");
const readsTables = ({ text }: Statement) =>
  /\b(from|join)\s+"?(card_|shop|tag|stock_)/i.test(text);

describe("a search's checks and its cards", () => {
  it("read the tables in one snapshot, whenever a check reads one (every word and value)", async () => {
    const wordsWithChecks = WORD_GROUPS.flatMap(({ checks, keptWarnings }) =>
      Object.keys({ ...checks, ...keptWarnings }),
    );
    const wordOf = (term: Term) => (asNameWord(term) ?? term).word;
    // One listed value stands for the word's others, whose checks are the same.
    const some = FULL
      ? allTerms
      : firstOfEach(allTerms, ({ term }) => {
          const { form, value } = term;
          const word = wordOf(term);
          const listed = value in (searchWords[word]?.values ?? {});
          return wordsWithChecks.includes(word) ? `${word} ${form} ${listed}` : "another word";
        });
    const checked = new Set<string>();
    for (const { text, term } of some) {
      const { db, statements } = watched();
      const found = await search(db, { text: `t:instant ${text}`, hiddenTags: [] });
      const cards = statements.findIndex(isCards);
      expect(found.ok && cards !== -1, text).toBe(true);
      const before = statements.slice(0, cards).filter(readsTables);
      if (before.length === 0) continue;
      checked.add(wordOf(term));
      const { transaction, snapshot } = statements[cards]!;
      expect(snapshot, text).toBe(true);
      expect(new Set(before.map((check) => check.transaction)), text).toEqual(
        new Set([transaction]),
      );
    }
    expect([...checked].sort()).toEqual(wordsWithChecks.sort());
  }, 300_000);
});

describe("a statement's parameters", () => {
  const MOST = 65_535;
  const LONGEST = 1_000;
  // A tag's word sends every hidden tag's ID (data/hidden-tags.json), four times over.
  const hiddenTags = hiddenTagIds();

  // The most parameters in one statement of a search. A shop's word writes the search out
  // twice, for the printings and for their copies.
  async function paramsOf(term: string, times: number) {
    let params = 0;
    const capture: Db = {
      transaction: (work: (tx: Db) => Promise<unknown>) => work(capture),
      execute: async (query: SQL) => {
        params = Math.max(params, rendered(query).params.length);
        const counts = { total: 1, left_out: 0, counted_shops: 1, shops_with_arrivals: 1 };
        return [{ known: true, found: "{}", display: null, shops: "[]", ...counts }];
      },
    } as unknown as Db;
    const text = [...Array.from({ length: times }, () => term), "shop:a"].join(" ");
    expect(text.length).toBeLessThanOrEqual(LONGEST);
    await search(capture, { text, hiddenTags });
    return params;
  }
  const shortest = (texts: string[]) => texts.toSorted((a, b) => a.length - b.length)[0]!;
  const density = ({ text, term }: { text: string; term: Term }) =>
    rendered(termCondition(term, "printing", { hiddenTags })).params.length / text.length;

  it("stay under PostgreSQL's limit for the longest search of any one term repeated", async () => {
    const LISTS = ["{w/u}", "{w/u}{w/b}{u/b}{u/r}{b/r}{b/g}", "a,a,a,a,a,a,a,a"];
    const typed = words.flatMap((word) => {
      const { aliases: names = [], values = {} } = searchWords[word]!;
      const name = shortest([word, ...names]);
      const listed = Object.entries(values).map(([value, { aliases }]) =>
        shortest([value, ...(aliases ?? [])]),
      );
      return [...listed, ...VALUES, ...LISTS].flatMap((value) =>
        (FULL ? [":", ">", ">=", "<="] : [":"]).flatMap((comparison) => {
          const text = `${name}${comparison}${value}`;
          const reading = readSearch(text);
          if (!reading.ok || reading.terms.length !== 1) return [];
          const term = reading.terms[0]!;
          return term.treatment.kind === "searched" ? [{ text, term }] : [];
        }),
      );
    });
    // The densest, and the set words, which add to the test for extras too.
    const dense = typed.map((found) => ({ ...found, density: density(found) }));
    const some = FULL
      ? typed
      : [
          ...dense.toSorted((a, b) => b.density - a.density).slice(0, 4),
          ...typed.filter(({ text }) => /^[sbg]:(lea|a,a.*)$/.test(text)),
        ];
    expect(some.length).toBeGreaterThan(8);
    const longest: { text: string; times: number; params: number }[] = [];
    for (const { text } of some) {
      // Each repeat adds the same, so two short searches give the longest.
      const [two, four] = [await paramsOf(text, 2), await paramsOf(text, 4)];
      const times = Math.floor((LONGEST - "shop:a".length) / (text.length + 1));
      longest.push({ text, times, params: two + ((times - 2) * (four - two)) / 2 });
    }
    longest.sort((a, b) => b.params - a.params);
    for (const { text, times, params } of longest.slice(0, FULL ? 5 : 1)) {
      expect(await paramsOf(text, times), text).toBe(params);
    }
    expect(longest[0]!.params).toBeGreaterThan(10_000);
    expect(longest[0]!.params).toBeLessThan(MOST);
  }, 300_000);
});
