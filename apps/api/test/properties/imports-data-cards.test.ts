import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gzipLines } from "@/lib/gzip-lines";
import { createHttpClient } from "@/lib/http-client";
import { checkScryfall, importScryfall } from "@/lib/scryfall/import";
import { PrintingTally, readPrintings } from "@/lib/scryfall/printings";
import { hasRealPostgres, resetScryfall } from "../db";
import { dayAfter, withTestDatabase } from "../import-helpers";
import {
  fakeScryfall,
  fixtureSetList,
  fixtureTypeCatalogs,
  syntheticId,
  syntheticPrinting,
} from "../scryfall-fixtures";
import { setIdOf } from "../search-fixtures";
import { type Ask, watchingSave } from "./imports-data-helpers";
import { runs } from "./runs";

// Scryfall's card file with any lines: printings on several lines, spelled alike or not,
// broken lines beside good ones, paper and digital-only ones. A printing is loaded when all
// its lines pass and store the same. Otherwise it is an odd record and stays as stored.

const database = withTestDatabase();
afterAll(() => resetScryfall(database));

const CARDS = 5;
// With letters in it, so an ID can be written in capitals.
const cardId = (card: number) => syntheticId(0xabcde0 + card);

// What a line says of its printing, as far as the import stores it.
interface Version {
  // Whether it is in paper, and if not, which of Scryfall's two ways says so.
  sold: "in paper" | "digital" | "on Arena alone";
  keywords: string[];
  number: string;
  set: "m11" | "m21";
  variation: boolean;
  products: { tcgplayer_id?: number | null; tcgplayer_etched_id?: number | null };
}
interface Line {
  card: number;
  version: Version;
  // Changes nothing stored: the ID in capitals, the keys turned round, another price.
  spelling: { capitals: boolean; backwards: boolean; price: string };
  broken?: "a field" | "the JSON";
}

const product = fc.constantFrom(undefined, null, 0, 1, 2147483647);
const versions = fc.record<Version>({
  sold: fc.constantFrom("in paper", "in paper", "in paper", "digital", "on Arena alone"),
  keywords: fc.shuffledSubarray(["Flash", "Flying", "Storm"], { maxLength: 2 }),
  number: fc.constantFrom("1", "2"),
  set: fc.constantFrom("m11", "m11", "m21"),
  variation: fc.boolean(),
  products: fc.record({ tcgplayer_id: product, tcgplayer_etched_id: product }),
});
const spelling = fc.record({
  capitals: fc.boolean(),
  backwards: fc.boolean(),
  price: fc.constantFrom("0.25", "9.99"),
});
const flaw = fc.constantFrom<Line["broken"][]>(...Array(7).fill(undefined), "a field", "the JSON");

// Each printing has 0 to 4 lines, most of them saying the same. The lines come in any order.
const linesOf = (card: number) =>
  fc
    .tuple(
      versions,
      fc.array(fc.record({ spelling, broken: flaw, other: fc.option(versions, { freq: 5 }) }), {
        maxLength: 4,
      }),
    )
    .map(([version, copies]) =>
      copies.map(({ other, ...line }): Line => ({ ...line, card, version: other ?? version })),
    );
const cardFile = fc
  .tuple(
    fc.tuple(...Array.from({ length: CARDS }, (_, card) => linesOf(card))),
    // Now and then enough broken lines to reach the 10 odd records a run allows, or pass it.
    fc.constantFrom(0, 0, 0, 0, 0, 0, 0, 0, 6, 8, 10, 11),
  )
  .map(([cards, unreadable]) => [
    ...cards.flat(),
    ...Array.from({ length: unreadable }, () => line(0, { broken: "the JSON" })),
  ])
  .filter((lines) => lines.length > 0)
  .chain((lines) => fc.shuffledSubarray(lines, { minLength: lines.length }));

function line(card: number, changes: Partial<Line> & Partial<Version> = {}): Line {
  const { spelling: spelled, broken, ...version } = changes;
  return {
    card,
    spelling: spelled ?? { capitals: false, backwards: false, price: "0.25" },
    broken,
    version: {
      sold: "in paper",
      keywords: ["Flying"],
      number: "1",
      set: "m11",
      variation: false,
      products: { tcgplayer_id: 1 },
      ...version,
    },
  };
}

const objectOf = (card: number, { sold, number, products, ...rest }: Version) =>
  JSON.parse(
    syntheticPrinting(0, {
      id: cardId(card),
      digital: sold === "digital",
      games: sold === "on Arena alone" ? ["arena"] : ["paper"],
      collector_number: number,
      set_id: setIdOf(rest.set),
      tcgplayer_id: undefined,
      ...rest,
      ...products,
    }),
  ) as Record<string, unknown>;

function written({ card, version, spelling: spelled, broken }: Line): string {
  const json = Object.entries({
    ...objectOf(card, version),
    id: spelled.capitals ? cardId(card).toUpperCase() : cardId(card),
    prices: { usd: spelled.price },
    ...(broken === "a field" && { collector_number: 7 }),
  });
  const text = JSON.stringify(Object.fromEntries(spelled.backwards ? json.reverse() : json));
  return broken === "the JSON" ? text.slice(0, -1) : text;
}

// Neither the prices nor the shop links are stored.
const kept = (object: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(object).filter(([key]) => key !== "prices" && key !== "purchase_uris"),
  );
const inPaper = ({ sold }: Version) => sold === "in paper";
// Everything about a paper printing is stored. Of any other, what the print counts and kw: read.
const storedOf = (version: Version) =>
  inPaper(version)
    ? JSON.stringify([
        version.keywords,
        version.number,
        version.set,
        version.variation,
        version.products,
      ])
    : JSON.stringify([version.set, version.variation, version.keywords.toSorted()]);

// What a card file's lines come to, worked out one printing at a time, so with no order.
function readingOf(lines: Line[]) {
  const applied = new Map<number, Version>();
  const keptAsStored = new Set<number>();
  let repeated = 0;
  let odd = 0;
  for (let card = 0; card < CARDS; card++) {
    const all = lines.filter((each) => each.card === card);
    const showing = all.filter((each) => each.broken !== "the JSON");
    const passing = showing.filter((each) => !each.broken);
    odd += all.length - passing.length;
    if (showing.length === 0) continue;
    repeated += Math.max(0, passing.length - 1);
    const agree = new Set(passing.map((each) => storedOf(each.version))).size === 1;
    if (agree && passing.length === showing.length) applied.set(card, passing[0]!.version);
    else {
      keptAsStored.add(card);
      if (passing.length > 0) odd += 1;
    }
  }
  const all = [...applied.values()];
  const paper = all.filter(inPaper);
  const digital = all.filter((each) => !inPaper(each));
  return {
    applied,
    keptAsStored,
    odd,
    counts: {
      lines: lines.length,
      kept: paper.length,
      repeated,
      digitalSkipped: digital.length,
      withoutTcgplayerProductId: paper.filter(
        ({ products }) => products.tcgplayer_id == null && products.tcgplayer_etched_id == null,
      ).length,
    },
    paperKeywords: new Set(paper.flatMap(({ keywords }) => keywords)),
    digitalKeywords: new Set(digital.flatMap(({ keywords }) => keywords)),
    sets: new Set(paper.map(({ set }) => set)),
  };
}

const digitalRow = (card: number, { set, variation }: Version) => ({
  id: cardId(card),
  set,
  setId: setIdOf(set),
  variation,
});
const byId = <Row extends { id: string }>(rows: Row[]) =>
  rows.toSorted((a, b) => (a.id < b.id ? -1 : 1));

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "lcb-card-lines-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const examples: { [name: string]: Line[] } = {
  "the line again with another price": [
    line(0),
    line(0, { spelling: { capitals: true, backwards: true, price: "9.99" } }),
  ],
  "a line that disagrees": [line(0), line(1), line(0, { number: "2" })],
  "a broken line first": [line(0, { broken: "a field" }), line(0), line(1)],
  "a broken line last": [line(1), line(0), line(0, { broken: "a field" })],
  "only an etched product": [line(0, { products: { tcgplayer_etched_id: 12345 } })],
};

describe("the card file's reading", () => {
  it("takes each printing whose lines agree once, and the others as odd, whatever the order of the lines", async () => {
    const path = join(folder, "cards.jsonl.gz");
    await fc.assert(
      fc.asyncProperty(cardFile, async (lines) => {
        await writeFile(path, gzipSync(lines.map(written).join("\n")));
        const tally = new PrintingTally();
        const staged = new Map<string, string>();
        const reading = (async () => {
          for await (const { id, json } of readPrintings(path, tally)) {
            expect(staged.has(id), `${id} staged twice`).toBe(false);
            staged.set(id, json);
          }
        })();
        const expected = readingOf(lines);
        if (expected.odd > 10) {
          await expect(reading).rejects.toThrow("more than 10 odd records");
          return;
        }
        await reading;
        const { oddRecords, ...counts } = tally.summary();
        expect(counts).toEqual(expected.counts);
        expect(oddRecords).toHaveLength(expected.odd);
        const oddIds = new Set(oddRecords.flatMap(({ id }) => (id ? [id] : [])));
        expect([...oddIds].sort()).toEqual([...expected.keptAsStored].map(cardId).sort());

        const applied = [...expected.applied];
        for (const id of oddIds) staged.delete(id);
        expect([...staged.keys()].sort()).toEqual(
          applied.flatMap(([card, version]) => (inPaper(version) ? [cardId(card)] : [])).sort(),
        );
        expect(byId(tally.digitalPrintings)).toMatchObject(
          byId(
            applied.flatMap(([card, version]) =>
              inPaper(version) ? [] : [digitalRow(card, version)],
            ),
          ),
        );
        expect(tally.paperKeywords).toEqual(expected.paperKeywords);
        expect(tally.digitalKeywords).toEqual(expected.digitalKeywords);
        expect(tally.setCodes).toEqual(expected.sets);
      }),
      { ...runs(60), examples: Object.values(examples).map((lines) => [lines]) },
    );
  });

  // COPY takes a moment to start. Lines that arrived before it asked were once lost (#188).
  it("loses no line, however long the first one or a later one waits to be asked for", async () => {
    const path = join(folder, "waits.jsonl.gz");
    const wait = fc.constantFrom(0, 0, 10, 20);
    const count = fc.oneof(fc.nat(12), fc.integer({ min: 1000, max: 4000 }));
    await fc.assert(
      fc.asyncProperty(count, fc.nat(3), wait, wait, async (length, blankEvery, first, later) => {
        const numbers = Array.from({ length }, (_, n) => n);
        const isBlank = (n: number) => n % 4 < blankEvery;
        const collect = async <T>(reading: AsyncIterable<T>) => {
          await delay(first);
          const all: T[] = [];
          for await (const each of reading) {
            if (all.push(each) === 2) await delay(later);
          }
          return all;
        };

        const texts = numbers.map((n) => (isBlank(n) ? "" : `line ${n}`));
        await writeFile(path, gzipSync(texts.map((text) => `${text}\n`).join("")));
        expect(await collect(gzipLines(path))).toEqual(texts);

        const cards = numbers.slice(0, 12).map((n) => (isBlank(n) ? " " : syntheticPrinting(n)));
        await writeFile(path, gzipSync(cards.join("\n")));
        const tally = new PrintingTally();
        const printings = await collect(readPrintings(path, tally));
        const printed = numbers.slice(0, 12).filter((n) => !isBlank(n));
        expect(printings.map(({ id }) => id)).toEqual(printed.map(syntheticId));
        expect(tally.lines).toBe(printed.length);
      }),
      { ...runs(5), examples: [[12, 0, 20, 0]] },
    );
  });
});

const clientFor = (fake: ReturnType<typeof fakeScryfall>) =>
  createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
// The two sets the made-up printings are in, and one type in each catalog.
const quickScryfall = (state: Parameters<typeof fakeScryfall>[0]) =>
  fakeScryfall({
    sets: fixtureSetList.data.filter(({ code }) => code === "m11" || code === "m21"),
    symbols: [],
    catalogs: Object.fromEntries(
      Object.entries(fixtureTypeCatalogs).map(([name, { data }]) => [
        name,
        { object: "catalog", total_values: 1, data: data.slice(0, 1) },
      ]),
    ),
    ...state,
  });

const dialect = new PgDialect();
const textOf = (statement: SQL) => dialect.sqlToQuery(statement).sql;

interface PlanNode {
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Local Hit Blocks": number;
  "Local Read Blocks": number;
  Plans?: PlanNode[];
}
// How Postgres runs a statement, undone again.
async function planOf(statement: SQL, ask: Ask): Promise<PlanNode> {
  await ask(sql`SAVEPOINT before_plan`);
  const [explained] = await ask<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
    sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`,
  );
  await ask(sql`ROLLBACK TO SAVEPOINT before_plan`);
  return explained!["QUERY PLAN"][0]!.Plan;
}
const nodesOf = (plan: PlanNode): PlanNode[] => [plan, ...(plan.Plans ?? []).flatMap(nodesOf)];

// The tables a card file fills, as they stand after some nights.
interface Tables {
  printings: Map<number, { version: Version; missing: boolean }>;
  digital: Map<number, Version>;
  keywords: Set<string>;
}
function afterNight({ printings, digital, keywords }: Tables, lines: Line[]): Tables {
  const { applied, keptAsStored, paperKeywords, digitalKeywords } = readingOf(lines);
  const next: Tables = {
    printings: new Map(),
    digital: new Map(),
    keywords: new Set([...paperKeywords, ...digitalKeywords]),
  };
  // No row holds the keywords of a digital-only printing. When one is kept as stored, so is
  // every keyword.
  if ([...keptAsStored].some((card) => digital.has(card)))
    for (const each of keywords) next.keywords.add(each);
  for (let card = 0; card < CARDS; card++) {
    const now = printings.get(card);
    const read = applied.get(card);
    if (keptAsStored.has(card)) {
      if (now) next.printings.set(card, now);
      if (now && !now.missing) for (const each of now.version.keywords) next.keywords.add(each);
      if (digital.has(card)) next.digital.set(card, digital.get(card)!);
    } else if (read && inPaper(read)) next.printings.set(card, { version: read, missing: false });
    else {
      if (now) next.printings.set(card, { ...now, missing: true });
      if (read) next.digital.set(card, read);
    }
  }
  return next;
}
const shown = ({ printings, digital, keywords }: Tables) => ({
  printings: [...printings]
    .sort(([a], [b]) => a - b)
    .map(([card, { version, missing }]) => ({ data: kept(objectOf(card, version)), missing })),
  digital: byId([...digital].map(([card, version]) => digitalRow(card, version))),
  keywords: [...keywords].sort(),
});
const storedNow = async () => ({
  printings: await database.rows(sql`
    SELECT data, missing_since IS NOT NULL AS missing FROM card_printing ORDER BY scryfall_id`),
  digital: await database.rows(sql`
    SELECT scryfall_id AS id, set_code AS set, set_id AS "setId", variation
    FROM digital_printing ORDER BY scryfall_id`),
  keywords: (await database.rows<{ keyword: string }>(sql`SELECT keyword FROM card_keyword`))
    .map(({ keyword }) => keyword)
    .sort(),
});

describe("loading a card file", () => {
  it("stores its agreeing printings, keeps the odd ones as stored and rereads only those, and --check says the same", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(cardFile, { minLength: 2, maxLength: 2 }), async (nights) => {
        await resetScryfall(database);
        const fake = quickScryfall({ lines: [] });
        let tables: Tables = { printings: new Map(), digital: new Map(), keywords: new Set() };
        for (const lines of nights) {
          Object.assign(fake.state, {
            lines: lines.map(written),
            updatedAt: dayAfter(fake.state.updatedAt),
          });
          const { odd, counts, keptAsStored } = readingOf(lines);
          const checked = checkScryfall(clientFor(fake)).then(
            (report) => ({ report }),
            (error: Error) => ({ error: error.message }),
          );
          let reread = 0;
          const db = !hasRealPostgres
            ? database.db
            : watchingSave(async (statement, _, ask) => {
                if (!/insert into "card_keyword"/i.test(textOf(statement))) return;
                for (const node of nodesOf(await planOf(statement, ask)))
                  if (node["Relation Name"] === "card_printing")
                    reread += node["Actual Rows"] * node["Actual Loops"];
              });
          // The brake has laws of its own, and these files are small.
          const outcome = await importScryfall({ db, client: clientFor(fake), allowMissing: true });

          const report = await checked;
          if (odd > 10) {
            expect(outcome).toMatchObject({ status: "failed" });
            expect(report).toEqual({ error: (outcome as { error: string }).error });
          } else {
            tables = afterNight(tables, lines);
            expect(outcome).toMatchObject({
              status: "succeeded",
              counts: {
                ...counts,
                digitalKept: tables.digital.size,
                keywords: tables.keywords.size,
              },
            });
            const { oddRecords } = outcome.counts as { oddRecords: readonly unknown[] };
            expect(report).toMatchObject({ report: { ...counts, oddRecords } });
            expect(oddRecords).toHaveLength(odd);
            expect(reread, "stored printings read for the keywords").toBeLessThanOrEqual(
              keptAsStored.size,
            );
          }
          expect(await storedNow()).toEqual(shown(tables));
        }
      }),
      {
        ...runs(5),
        examples: [
          [[[line(0), line(1, { sold: "digital" })], examples["a line that disagrees"]!]],
          [
            [
              [line(0, { sold: "digital", keywords: ["Storm"] })],
              [line(0), line(0, { number: "2" })],
            ],
          ],
          [
            [
              [line(0, { keywords: ["Storm"] }), line(1, { sold: "digital" }), line(2)],
              [
                line(0, { broken: "a field" }),
                line(1, { sold: "digital", broken: "a field" }),
                line(2),
              ],
            ],
          ],
        ],
      },
    );
  });

  // The staging table holds a long object compressed and out of line. Each column worked out
  // from it once read it again, which made a first load four times slower (LOC-200).
  it.runIf(hasRealPostgres)("stores each object exactly as given, reading it once", async () => {
    const tricky = fc.string({
      unit: fc.constantFrom("\\", '"', "\t", "\n", "\\N", "\\.", "\u{1f409}", "{}", "a"),
      maxLength: 6,
    });
    const extra = fc.oneof(
      fc.jsonValue({ maxDepth: 3 }),
      fc.dictionary(tricky, fc.oneof(tricky, fc.constant({}), fc.constant([])), { maxKeys: 4 }),
    );
    // Text that doesn't get shorter, so the object can't stay in its row.
    const noise = (seed: number, kilobytes: number) =>
      Array.from({ length: kilobytes * 12 }, (_, n) =>
        createHash("sha512").update(`${seed} ${n}`).digest("base64"),
      ).join("");
    const objects = fc.array(
      fc.record({ extra, seed: fc.nat(), kilobytes: fc.integer({ min: 4, max: 12 }) }),
      { minLength: 1, maxLength: 4 },
    );
    await fc.assert(
      fc.asyncProperty(objects, async (given) => {
        await resetScryfall(database);
        const lines = given.map(({ extra: added, seed, kilobytes }, n) =>
          syntheticPrinting(n, { extra: added, noise: noise(seed, kilobytes) }),
        );
        const blocks: number[] = [];
        const localBlocks = async (statement: SQL, ask: Ask) => {
          const plan = await planOf(statement, ask);
          return plan["Local Hit Blocks"] + plan["Local Read Blocks"];
        };
        const db = watchingSave(async (statement, _, ask) => {
          if (!textOf(statement).includes("INSERT INTO card_printing")) return;
          const once = sql`SELECT length((data - '{}'::text[])::text) FROM scryfall_printing_staging`;
          blocks.push(await localBlocks(once, ask), await localBlocks(statement, ask));
        });
        const outcome = await importScryfall({ db, client: clientFor(quickScryfall({ lines })) });
        expect(outcome).toMatchObject({ status: "succeeded", counts: { kept: given.length } });

        const [once, whole] = blocks;
        expect(once).toBeGreaterThan(given.length);
        // The insert also looks for the printings already stored.
        expect(whole).toBeLessThanOrEqual(2 * once! + 2 * given.length);

        const expected = JSON.stringify(
          lines.map((each) => kept(JSON.parse(each) as Record<string, unknown>)),
        );
        const [same] = await database.rows(sql`
          SELECT jsonb_agg(data ORDER BY scryfall_id) = ${expected}::text::jsonb AS same
          FROM card_printing`);
        expect(same).toEqual({ same: true });
      }),
      runs(4),
    );
  });
});

describe("sets that trade codes", () => {
  const CODES = ["aaa", "bbb", "ccc", "ddd", "eee"];
  const base = fixtureSetList.data.find(({ code }) => code === "m11")!;
  const night = fc.record({
    order: fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 5 }),
    renamed: fc.subarray([0, 1, 2, 3, 4], { maxLength: 2 }),
  });

  it("each end with their new code, and every code a set had before is kept once", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 5 }),
        fc.array(night, { minLength: 1, maxLength: 3 }),
        async (size, nights) => {
          await resetScryfall(database);
          const sets = CODES.slice(0, size).map((code, n) => ({
            ...base,
            id: syntheticId(n),
            code,
            name: `Set ${n}`,
          }));
          const former: string[][] = sets.map(() => []);
          const fake = quickScryfall({ lines: [syntheticPrinting(0)], sets });
          // The card file stays the same, so later nights save only the sets.
          await importScryfall({ db: database.db, client: clientFor(fake) });
          for (const [nth, { order, renamed }] of nights.entries()) {
            const codes = order.filter((n) => n < size).map((n) => CODES[n]!);
            let changed = 0;
            for (const [n, set] of sets.entries()) {
              const moves = set.code !== codes[n];
              if (moves && !former[n]!.includes(set.code)) former[n]!.push(set.code);
              const name = renamed.includes(n) ? `Set ${n}, night ${nth}` : set.name;
              if (moves || name !== set.name) changed += 1;
              sets[n] = { ...set, code: codes[n]!, name };
            }
            fake.state.sets = sets;
            const outcome = await importScryfall({ db: database.db, client: clientFor(fake) });
            expect(outcome).toMatchObject({
              status: "unchanged",
              counts: { sets: { added: 0, changed, markedMissing: 0, returned: 0 } },
            });
            expect(
              await database.rows(
                sql`SELECT name, code, former_codes AS former FROM card_set ORDER BY scryfall_id`,
              ),
            ).toEqual(sets.map(({ name, code }, n) => ({ name, code, former: former[n] })));
          }
        },
      ),
      {
        ...runs(4),
        // A swap, then back again.
        examples: [
          [
            2,
            [
              { order: [1, 0, 2, 3, 4], renamed: [] },
              { order: [0, 1, 2, 3, 4], renamed: [] },
            ],
          ],
        ],
      },
    );
  });
});
