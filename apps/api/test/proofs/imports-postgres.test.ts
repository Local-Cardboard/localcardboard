// What the import saves promise about the tables players read, checked by running the real
// saves on Postgres for every value of a finite domain. LCB_PROOFS=full runs the whole of
// each domain, and a normal run a part of it. Each test names its bounds. It stands for
// saveSnapshot (src/db/scryfall.ts), applyPrices and the market price reads
// (src/db/prices.ts), applyTags (src/db/tags.ts), the staging tables (src/db/staging.ts)
// and the generated columns they fill (src/db/schema.ts).
//
// Where a save can't mix up its rows, many cases share one save, each with IDs of its own.
import { hash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  applyPrices,
  joinableMarketPrice,
  marketPrice,
  marketPriceMeets,
  PRICE_STAGING,
  printingMarketPrice,
  printingMarketPriceMeets,
} from "@/db/prices";
import { rows, type Db } from "@/db/query";
import { cardPrinting, finishes, type Finish } from "@/db/schema";
import { saveSnapshot, SCRYFALL_STAGING, stagePrintings } from "@/db/scryfall";
import { createStaging, insertRows, type Stager } from "@/db/staging";
import { applyTags, TAG_STAGING } from "@/db/tags";
import { MtgjsonTally } from "@/lib/mtgjson/csv";
import { TYPE_CATALOGS, type TypeCatalogs } from "@/lib/scryfall/api";
import { PrintingTally, processPrintingLine, type StagedPrinting } from "@/lib/scryfall/printings";
import { printingShape, type ScryfallSet, type ScryfallSymbol } from "@/lib/scryfall/shapes";
import { TagTally, type TagRead } from "@/lib/scryfall/tags";
import { hasRealPostgres, resetScryfall, resetTags } from "../db";
import { withTestDatabase } from "../import-helpers";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";

const full = process.env.LCB_PROOFS === "full";

// Each test undoes what it wrote, so a normal run empties the tables once. The dead rows a full
// run's largest saves leave would slow the tests after them.
const database = withTestDatabase();
let emptied = false;
beforeEach(async () => {
  if (emptied && !full) return;
  await resetTags(database);
  await resetScryfall(database);
  emptied = true;
});

class RolledBack extends Error {}

// Runs `work` and undoes what it wrote, so each case starts from the same tables.
async function undone<T>(db: Db, work: (tx: Db) => Promise<T>): Promise<T> {
  let result: { value: T } | undefined;
  try {
    await db.transaction(async (tx) => {
      result = { value: await work(tx) };
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
  return result!.value;
}
const inUndoneSession = <T>(work: (tx: Db) => Promise<T>): Promise<T> =>
  database.db.withSession((db) => undone(db, work));

// Every list of `length` entries of `of`.
function* tuples<T>(of: readonly T[], length: number): Generator<T[]> {
  if (length === 0) return yield [];
  for (const start of tuples(of, length - 1)) for (const each of of) yield [...start, each];
}
// Every choice of up to `most` entries of `of`, repeats allowed, whatever their order.
function* multisets<T>(of: readonly T[], most: number, from = 0): Generator<T[]> {
  yield [];
  if (most === 0) return;
  for (let at = from; at < of.length; at++) {
    for (const rest of multisets(of, most - 1, at)) yield [of[at]!, ...rest];
  }
}

// A save's own temporary tables last until its commit, which these never reach.
const forgetLastSave = (tx: Db) => tx.execute(sql`DISCARD TEMP`);

const SEARCH_TABLES = [
  ...["card_printing", "card_set", "card_type", "card_keyword", "digital_printing"],
  ...["card_name_index", "card_name_vocab", "card_name_vkey", "card_name_mwkey"],
  ...["card_price", "tag", "tagging"],
];

// Every table search reads, without the times a row was written.
async function searched(db: Db): Promise<Record<string, string>> {
  const tables = SEARCH_TABLES.map(
    (name) => sql`SELECT ${name}::text AS name,
        md5(string_agg(row::text, ',' ORDER BY row::text)) AS digest
      FROM (SELECT to_jsonb(t) - 'created_at' - 'updated_at' AS row
        FROM ${sql.identifier(name)} t) held`,
  );
  const held = await rows<{ name: string; digest: string }>(db, sql.join(tables, sql` UNION ALL `));
  return Object.fromEntries(held.map(({ name, digest }) => [name, digest]));
}
const changedTables = (before: Record<string, string>, after: Record<string, string>) =>
  SEARCH_TABLES.filter((name) => before[name] !== after[name]);

const madeUpSet = (id: string, code: string, changes: Partial<ScryfallSet> = {}): ScryfallSet => ({
  ...{ id, code, name: `Set ${code}`, set_type: "core", digital: false },
  ...{ icon_svg_uri: "https://svgs.scryfall.io/sets/default.svg", ...changes },
});

// Reads a card file's lines as readPrintings does, without a file.
function readCards(lines: readonly string[]) {
  const tally = new PrintingTally();
  const staged: StagedPrinting[] = [];
  lines.forEach((text, index) => {
    const result = processPrintingLine(text, index + 1);
    if (result.kind === "odd") return tally.addOdd({ file: "cards", ...result.odd });
    const counted =
      result.kind === "digital"
        ? result
        : {
            kind: result.kind,
            set: result.set,
            hasTcgplayerProductId: result.hasTcgplayerProductId,
            keywords: result.keywords,
          };
    tally.addRead(result.printing.id, index + 1, counted);
    if (result.kind === "printing") staged.push(result.printing);
  });
  return { tally, staged };
}

// What Scryfall gives one night. `cards` is null when the card file hasn't changed.
interface Night {
  cards: readonly string[] | null;
  sets?: ScryfallSet[];
  symbols?: ScryfallSymbol[];
  newType?: string;
}

async function saveNight(tx: Db, { cards, sets = [], symbols = [], newType }: Night) {
  await forgetLastSave(tx);
  await createStaging(tx, SCRYFALL_STAGING);
  const read = cards && readCards(cards);
  if (read) {
    await stagePrintings(
      (table, staged) => insertRows(tx, table, staged),
      (async function* () {
        yield* read.staged;
      })(),
    );
  }
  const typeCatalogs = Object.fromEntries(
    TYPE_CATALOGS.map((name, n) => [
      name,
      [`Type of ${name}`, ...(newType && n === 0 ? [newType] : [])],
    ]),
  ) as TypeCatalogs;
  return saveSnapshot(
    tx,
    { sets, symbols, typeCatalogs, cardFile: read?.tally ?? null },
    { allowMissing: true },
  );
}

describe("saving a night's card file, sets and types", () => {
  // What Scryfall's file can say of one printing on one night.
  const lines = {
    absent: () => [],
    paper: (n: number) => [syntheticPrinting(n, { keywords: ["Flying"] })],
    otherPaper: (n: number) => [syntheticPrinting(n, { keywords: ["Haste"], name: "Bolt Two" })],
    digital: (n: number) => [syntheticPrinting(n, { games: ["arena"], keywords: ["Ward"] })],
    otherKeyword: (n: number) => [syntheticPrinting(n, { games: ["arena"], keywords: ["Haste"] })],
    otherCount: (n: number) => [
      syntheticPrinting(n, { games: ["arena"], keywords: ["Ward"], variation: true }),
    ],
    odd: (n: number) => [syntheticPrinting(n, { set: "" })],
  };
  type Line = keyof typeof lines;
  const file = (...each: Line[]) => each.flatMap((kind, n) => lines[kind](n));

  const [one, two, three] = [1, 2, 3].map((n) => madeUpSet(syntheticId(0x900 + n), `s${n}`)) as [
    ScryfallSet,
    ScryfallSet,
    ScryfallSet,
  ];
  // Each way a night can differ from the first, which each list starts with.
  const ways = {
    cards: {
      same: file("paper", "digital"),
      "an unchanged card file": null,
      "a digital keyword": file("paper", "otherKeyword"),
      "a digital print count": file("paper", "otherCount"),
      "a printing's fields": file("otherPaper", "digital"),
      "an odd line": file("odd", "digital"),
      "a dropped printing": file("absent", "digital"),
      "a printing now on paper": file("paper", "paper"),
    },
    sets: {
      same: [one, two],
      "a set's name": [{ ...one, name: "Another name" }, two],
      "a set's date": [{ ...one, released_at: "2020-01-01" }, two],
      "a set's code": [{ ...one, code: "s9" }, two],
      "two sets' codes": [
        { ...one, code: two.code },
        { ...two, code: one.code },
      ],
      "a new set": [one, two, three],
      "a dropped set": [one],
    },
    types: { same: undefined, "a new type": "A new type" },
    symbols: {
      same: [],
      "a symbol": [{ symbol: "{T}", english: "tap", represents_mana: true }],
    },
  };
  type Changes = [
    keyof typeof ways.cards,
    keyof typeof ways.sets,
    keyof typeof ways.types,
    keyof typeof ways.symbols,
  ];
  const nightOf = ([cards, sets, types, symbols]: Changes): Night => ({
    ...{ cards: ways.cards[cards], sets: ways.sets[sets] },
    ...{ newType: ways.types[types], symbols: ways.symbols[symbols] },
  });

  // Saves each later night on the first one's tables, twice.
  async function checkNights(tx: Db, first: Night, later: (readonly [string, Night])[]) {
    const wrong: string[] = [];
    await saveNight(tx, first);
    const held = await searched(tx);
    for (const [what, night] of later) {
      await undone(tx, async (again) => {
        const { refresh } = await saveNight(again, night);
        const saved = await searched(again);
        const changed = changedTables(held, saved);
        if (!refresh && changed.length > 0) wrong.push(`${what}: changed ${changed.join(", ")}`);
        const second = await saveNight(again, night);
        const moved = changedTables(saved, await searched(again));
        const { sets, symbols, printings } = second.counts;
        const counted = [sets, symbols, printings ?? {}].flatMap((each) => Object.values(each));
        if (second.refresh || moved.length > 0 || counted.some(Boolean)) {
          wrong.push(`${what}, the second time: ${JSON.stringify(second)} ${moved.join(", ")}`);
        }
      });
    }
    return wrong;
  }

  // Bounds: every night that differs from the first in any of these ways (224). A normal run
  // takes six, one for each place the save looks for a change.
  it("asks for a search refresh whenever it changed what search reads, and changes nothing the second time", async () => {
    const keysOf = <T extends object>(of: T) => Object.keys(of) as (keyof T)[];
    const all = keysOf(ways.cards).flatMap((cards) =>
      keysOf(ways.sets).flatMap((sets) =>
        keysOf(ways.types).flatMap((types) =>
          keysOf(ways.symbols).map((symbols): Changes => [cards, sets, types, symbols]),
        ),
      ),
    );
    expect(all).toHaveLength(224);
    const some: Changes[] = [
      ["same", "same", "same", "a symbol"],
      ["a printing's fields", "same", "same", "same"],
      ["a digital keyword", "same", "same", "same"],
      ["a digital print count", "same", "same", "same"],
      ["an unchanged card file", "a set's name", "same", "same"],
      ["an unchanged card file", "same", "a new type", "same"],
    ];
    const nights = (full ? all : some).map(
      (changes) => [changes.join(", "), nightOf(changes)] as const,
    );
    const first = nightOf(["same", "same", "same", "same"]);
    expect(await inUndoneSession((tx) => checkNights(tx, first, nights))).toEqual([]);
  }, 300_000);

  // Bounds: two printings, each of six lines on each of two nights (1,296 pairs of nights).
  it.runIf(full)(
    "does so from any two printings to any other two",
    async () => {
      const kinds = (Object.keys(lines) as Line[]).filter((kind) => kind !== "otherKeyword");
      const files = [...tuples(kinds, 2)];
      const wrong: string[] = [];
      for (const before of files) {
        const later = files.map(
          (after) =>
            [`${before.join("+")} then ${after.join("+")}`, { cards: file(...after) }] as const,
        );
        wrong.push(
          ...(await inUndoneSession((tx) => checkNights(tx, { cards: file(...before) }, later))),
        );
      }
      expect(wrong).toEqual([]);
      expect(files).toHaveLength(36);
    },
    600_000,
  );

  // Bounds: every three nights of one printing over four kinds of line (64 printings), which
  // reach every state its rows can have and then take each line. At most half of them share a
  // run, so no night has more than 8 odd lines of the 10 a run may have. A night that keeps a
  // digital-only row drops no keyword, so those printings have runs of their own.
  it("keeps each printing in one table at most, an odd one as it was, with the keywords it holds", async () => {
    const kinds = ["absent", "paper", "digital", "odd"] as const;
    const lineOf = (n: number, kind: (typeof kinds)[number]) => {
      // Scryfall writes IDs in lower case. The import takes either.
      const id = n % 2 ? syntheticId(n).toUpperCase() : syntheticId(n);
      const keywords = [`Keyword ${n}`];
      if (kind === "absent") return [];
      if (kind === "paper") return [syntheticPrinting(n, { id, keywords })];
      if (kind === "digital") return [syntheticPrinting(n, { id, keywords, games: ["arena"] })];
      return [syntheticPrinting(n, { id, keywords, set: "" })];
    };
    const sequences = [...tuples([0, 1, 2, 3], 3)];
    // Whether a night's odd line leaves a digital-only row as it was.
    const keepsDigital = (nights: number[]) => /23/.test(nights.join(""));
    let checked = 0;
    for (const [half, keeps] of tuples([0, 1], 2)) {
      const printings = sequences.filter(
        (nights) =>
          (nights[0]! + nights[1]! + nights[2]!) % 2 === half &&
          keepsDigital(nights) === (keeps === 1),
      );
      checked += printings.length;
      await inUndoneSession(async (tx) => {
        const states = printings.map(() => ({ paper: false, digital: false, keyword: false }));
        for (let night = 0; night < 3; night++) {
          const kindOf = (n: number) => kinds[printings[n]![night]!]!;
          await saveNight(tx, { cards: printings.flatMap((_, n) => lineOf(n, kindOf(n))) });
          const dropsNone = states.some((state, n) => kindOf(n) === "odd" && state.digital);
          states.forEach((state, n) => {
            const kind = kindOf(n);
            const listed = kind === "odd" ? state.paper : kind !== "absent";
            state.keyword = listed || (dropsNone && state.keyword);
            if (kind === "odd") return;
            state.paper = kind === "paper";
            state.digital = kind === "digital";
          });
          const listed = JSON.stringify(printings.map((_, n) => syntheticId(n)));
          const stored = await rows(
            tx,
            sql`SELECT EXISTS (SELECT FROM card_printing
                  WHERE scryfall_id = id::uuid AND missing_since IS NULL) AS paper,
                EXISTS (SELECT FROM digital_printing WHERE scryfall_id = id::uuid) AS digital,
                EXISTS (SELECT FROM card_keyword WHERE keyword = 'Keyword ' || n) AS keyword
              FROM jsonb_array_elements_text(${listed}::text::jsonb)
                WITH ORDINALITY AS listed(id, place), LATERAL (SELECT place - 1 AS n) numbered
              ORDER BY place`,
          );
          expect(stored, `night ${night + 1} of half ${half}, ${keeps}`).toEqual(states);
        }
      });
    }
    expect(checked).toBe(64);
  });

  // Every pair of the finishes a printing had and has, or not stored at first. The price
  // import reads this count to know when to read its build again (newestAddingRun).
  it("counts the printings that gained a finish, whatever else changed", async () => {
    const some = [[], ["nonfoil"], ["foil"], ["etched"]].concat([
      ...[
        ["nonfoil", "foil"],
        ["foil", "nonfoil"],
        ["foil", "etched"],
        ["nonfoil", "etched"],
      ],
      ["nonfoil", "foil", "etched"],
    ]);
    const cases = [null, ...some].flatMap((before) => some.map((after) => ({ before, after })));
    const file = (side: "before" | "after") =>
      cases.flatMap((one, n) => {
        const had = one[side];
        return had ? [syntheticPrinting(n, { finishes: had, artist: side })] : [];
      });
    const gained = cases.filter(
      ({ before, after }) => before && after.some((finish) => !before.includes(finish)),
    ).length;
    await inUndoneSession(async (tx) => {
      const first = await saveNight(tx, { cards: file("before") });
      expect(first.counts).not.toHaveProperty("gainedFinish");
      const { counts } = await saveNight(tx, { cards: file("after") });
      const stored = some.length ** 2;
      expect(counts).toMatchObject({
        gainedFinish: gained,
        printings: { added: some.length, changed: stored },
      });
      const { counts: again } = await saveNight(tx, { cards: file("after") });
      expect(again).toMatchObject({ printings: { added: 0, changed: 0 } });
      expect(again).not.toHaveProperty("gainedFinish");
    });
  });

  it("stages each row under the key Postgres reads from its data", async () => {
    const capitals = (n: number) => syntheticId(n).toUpperCase();
    const cards = [0xabc0, 0xabc1].map((n) => syntheticPrinting(n, { id: capitals(n) }));
    const sets = [madeUpSet(capitals(0xabcd), "aaa")];
    await inUndoneSession(async (tx) => {
      await saveNight(tx, { cards, sets });
      // An odd line's row is staged again from the stored one.
      await saveNight(tx, { cards: [cards[1]!, syntheticPrinting(0xabc0, { set: "" })], sets });
      const [staged] = await rows(
        tx,
        sql`SELECT count(*)::int AS rows,
            count(*) FILTER (WHERE key <> (data->>'id')::uuid)::int AS wrong
          FROM (TABLE scryfall_printing_staging UNION ALL TABLE scryfall_set_staging) staged`,
      );
      expect(staged).toEqual({ rows: 3, wrong: 0 });
    });
  });
});

describe("saving a set list", () => {
  type Code = string | undefined;
  type Stored = { code: string; missing: boolean; former: string[] } | null;

  // What a list that gives a stored set `code`, or leaves it out, should make of it.
  function next(held: Stored, code: Code): Stored {
    if (!code) return held && { ...held, missing: true };
    if (!held) return { code, missing: false, former: [] };
    const known = held.code === code || held.former.includes(held.code);
    return { code, missing: false, former: known ? held.former : [...held.former, held.code] };
  }

  // Bounds, each over four nights of lists that give different sets different codes:
  // - every way three sets can be stored, each absent, current or missing under one of three
  //   codes, before every list of them (9,724), then the three lists after it. A normal run
  //   takes two sets and two codes (161).
  // - two sets under two codes, from nothing, on every four nights (2,401), in which a set
  //   leaves a code it left before. A normal run takes one set (81).
  // Every case's sets are in one list, under IDs and codes of their own.
  it("gives every listed set its code, however codes are swapped, reused or returned, and keeps its former ones", async () => {
    const distinct = (list: Code[]) => {
      const used = list.filter((code) => code !== undefined);
      return new Set(used).size === used.length;
    };
    const listsOf = (sets: number, codes: string[]) =>
      [...tuples<Code>([undefined, ...codes], sets)].filter(distinct);
    const ALL_CODES = ["aaa", "bbb", "ccc"];

    const size = full ? 3 : 2;
    const codes = ALL_CODES.slice(0, size);
    const states: Stored[] = [
      null,
      ...codes.flatMap((code) =>
        [false, true].map((missing) => ({ code, missing, former: [] as string[] })),
      ),
    ];
    const befores = [...tuples(states, size)].filter((stored) =>
      distinct(stored.map((set) => (set?.missing === false ? set.code : undefined))),
    );
    const lists = listsOf(size, codes);
    const small = listsOf(full ? 2 : 1, ALL_CODES.slice(0, 2));
    const cases = [
      ...befores.flatMap((stored) =>
        lists.map((_, at) => ({
          stored,
          nights: [0, 1, 2, 3].map((night) => lists[(at + night) % lists.length]!),
        })),
      ),
      ...[...tuples(small, 4)].map((nights) => ({
        stored: nights[0]!.map(() => null) as Stored[],
        nights,
      })),
    ].map((each, n) => ({
      nights: each.nights.map((night) => night.map((code) => code && `${code}${n}`)),
      stored: each.stored.map((set) => set && { ...set, code: `${set.code}${n}` }),
    }));
    expect([befores.length, lists.length, cases.length]).toEqual(
      full ? [286, 34, 9724 + 2401] : [23, 7, 161 + 81],
    );
    const idOf = (n: number, set: number) => syntheticId(0x100000 + n * 4 + set);

    await inUndoneSession(async (tx) => {
      const held = cases.flatMap(({ stored }, n) =>
        stored.flatMap((set, at) =>
          set ? [{ data: madeUpSet(idOf(n, at), set.code), missing: set.missing }] : [],
        ),
      );
      await tx.execute(sql`INSERT INTO card_set (data, missing_since)
        SELECT data, CASE WHEN missing THEN current_date END
        FROM jsonb_to_recordset(${JSON.stringify(held)}::text::jsonb) AS x(data jsonb, missing boolean)`);

      const states = cases.map(({ stored }) => stored);
      for (let night = 0; night < 4; night++) {
        const counts = { added: 0, changed: 0, markedMissing: 0, returned: 0 };
        const sets = cases.flatMap(({ nights }, n) => {
          const list = nights[night]!;
          states[n] = states[n]!.map((set, at) => {
            const code = list[at];
            if (!set && code) counts.added += 1;
            if (set && code && set.code !== code) counts.changed += 1;
            if (set?.missing === false && !code) counts.markedMissing += 1;
            if (set?.missing && code) counts.returned += 1;
            return next(set, code);
          });
          return list.flatMap((code, at) => (code ? [madeUpSet(idOf(n, at), code)] : []));
        });
        const saved = await saveNight(tx, { cards: null, sets });
        const stored = await rows<{ id: string }>(
          tx,
          sql`SELECT scryfall_id::text AS id, code, missing_since IS NOT NULL AS missing,
              former_codes AS former FROM card_set`,
        );
        const byId = new Map(stored.map(({ id, ...set }) => [id, JSON.stringify(set)]));
        const wrong = states.flatMap((sets, n) =>
          sets.flatMap((set, at) => {
            const found = byId.get(idOf(n, at));
            const want = set ? JSON.stringify(set) : undefined;
            return found === want ? [] : [`${JSON.stringify(cases[n])}: ${found}, not ${want}`];
          }),
        );
        expect(wrong.slice(0, 5), `night ${night + 1}`).toEqual([]);
        expect(saved.counts.sets, `night ${night + 1}`).toEqual(counts);
      }
    });
  }, 120_000);
});

// Stores printings as a card file import would, without its other tables.
async function storePrintings(tx: Db, lines: readonly string[]) {
  const { staged } = readCards(lines);
  const data = JSON.stringify(staged.map(({ json }) => JSON.parse(json) as object));
  await tx.execute(sql`INSERT INTO card_printing (data)
    SELECT value FROM jsonb_array_elements(${data}::text::jsonb)`);
  expect(staged).toHaveLength(lines.length);
}

// Stores one printing under each of these IDs.
async function storeCopies(tx: Db, line: string, printingIds: readonly string[]) {
  const [printing] = readCards([line]).staged;
  await tx.execute(sql`INSERT INTO card_printing (data)
    SELECT ${printing!.json}::text::jsonb || jsonb_build_object('id', id)
    FROM jsonb_array_elements_text(${JSON.stringify(printingIds)}::text::jsonb) id`);
}

// One build's prices saved in `tx`: its ID rows and price rows as the reader stages them.
async function savePrices(
  tx: Db,
  build: {
    date: string;
    identifiers: { uuid: string; scryfallId: string }[];
    prices: { uuid: string; finish: Finish; price: string }[];
  },
) {
  await forgetLastSave(tx);
  await createStaging(tx, PRICE_STAGING);
  await insertRows(
    tx,
    PRICE_STAGING.identifiers,
    build.identifiers.map((each) => [each.uuid, each.scryfallId]),
  );
  await insertRows(
    tx,
    PRICE_STAGING.prices,
    build.prices.map((each, index) => [index + 2, each.uuid, each.finish, each.price]),
  );
  const tally = new MtgjsonTally();
  // Many cases in one build make more odd records than a run may have.
  tally.odd.add = () => {};
  const counts = await applyPrices(tx, {
    date: build.date,
    fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
    reading: { ...tally.summary(), mtgjsonVersion: "5.3.0" },
    odd: tally.odd,
    skippedPrices: [],
  });
  return counts;
}

describe("saving a build's market prices", () => {
  const PRICES = ["1.00", "2.00", "3.00"];
  const DAYS = ["2026-12-21", "2026-12-22", "2026-12-23"];
  const [, price] = PRICES;
  const [, today] = DAYS;

  // Bounds: a stored price that is absent, lower, the same or higher, from an earlier day,
  // the same or a later one, before a build that holds no price for it, one price, faces
  // that disagree, or a finish the printing doesn't come in. The SQL only compares the two
  // prices and the two days, so these 40 cases stand for all of them (smt/imports.py).
  it("replaces a price only with one from the same day or later, each with its own day", async () => {
    const stored = [null, ...PRICES.flatMap((held) => DAYS.map((day) => ({ price: held, day })))];
    const builds = ["no price", "one price", "faces disagree", "not its finish"] as const;
    const cases = stored.flatMap((held) => builds.map((build) => ({ held, build })));
    expect(cases).toHaveLength(40);
    const uuidOf = (n: number, face = 0) => syntheticId(0x1000 * (face + 1) + n);
    const priced = cases.flatMap(({ build }, n) => {
      const row = { uuid: uuidOf(n), finish: "nonfoil" as Finish, price: price! };
      if (build === "no price") return [];
      return build === "faces disagree"
        ? [row, { ...row, uuid: uuidOf(n, 1), price: "2.50" }]
        : [row];
    });
    const build = {
      date: today!,
      identifiers: cases.flatMap((_, n) =>
        [0, 1].map((face) => ({ uuid: uuidOf(n, face), scryfallId: syntheticId(n) })),
      ),
      prices: priced,
    };
    const want = cases.map(({ held, build: kind }) => {
      const applies = kind === "one price" && (!held || held.day <= today!);
      return applies ? { price: price!, day: today! } : held;
    });
    await inUndoneSession(async (tx) => {
      await storePrintings(
        tx,
        cases.map((each, n) =>
          syntheticPrinting(n, {
            finishes: each.build === "not its finish" ? ["foil"] : ["nonfoil"],
          }),
        ),
      );
      const held = cases.flatMap(({ held: row }, n) =>
        row
          ? [
              sql`(${syntheticId(n)}::uuid, 'tcgplayer', 'nonfoil', ${row.price}::numeric, 'USD', ${row.day}::date)`,
            ]
          : [],
      );
      await tx.execute(sql`INSERT INTO card_price
          (scryfall_id, provider, finish, price, currency, price_date)
          VALUES ${sql.join(held, sql`, `)}`);
      const found = async () => {
        const list = await rows<{ id: string; price: string; day: string }>(
          tx,
          sql`SELECT scryfall_id::text AS id, price::text, price_date::text AS day FROM card_price`,
        );
        return cases.map((_, n) => {
          const row = list.find(({ id }) => id === syntheticId(n));
          return row ? { price: row.price, day: row.day } : null;
        });
      };
      const counts = await savePrices(tx, build);
      expect(await found()).toEqual(want);
      // The run asks for a search refresh when one of these isn't 0.
      const differ = want.filter(
        (row, n) => JSON.stringify(row) !== JSON.stringify(cases[n]!.held),
      );
      expect(counts.added + counts.changed + counts.redated).toBe(differ.length);

      const again = await savePrices(tx, build);
      expect(await found()).toEqual(want);
      expect([again.added, again.changed, again.redated]).toEqual([0, 0, 0]);
    });
  });

  // Bounds: every choice of up to 4 ID rows over two MTGJSON IDs and three printings, one of
  // them not stored (210), with every choice of up to 3 prices of either ID or of one no
  // list holds (20): 4,200 cases in one build, each with IDs of its own. A normal run takes up
  // to 2 ID rows and 1 price of each (84).
  it("links each price to one printing at most, and counts exactly those linked to none", async () => {
    const priceOf = { a: "1.00", b: "2.00", unlisted: "3.00" };
    type Uuid = keyof typeof priceOf;
    const names = Object.keys(priceOf) as Uuid[];
    const idRows = (["a", "b"] as const).flatMap((uuid) =>
      [0, 1, 2].map((printing) => ({ uuid, printing })),
    );
    const STORED = [0, 1];
    const idLists = [...multisets(idRows, full ? 4 : 2)];
    const priceLists = full ? [...multisets(names, 3)] : ([names, ["a"], ["b"]] as Uuid[][]);
    const cases = idLists.flatMap((listed) => priceLists.map((prices) => ({ listed, prices })));
    expect(cases).toHaveLength(full ? 4200 : 84);
    const printingId = (n: number, printing: number) => syntheticId(n * 4 + printing);
    const uuidOf = (n: number, uuid: Uuid) => syntheticId(0x100000 + n * 4 + names.indexOf(uuid));

    let notInCatalogue = 0;
    const want = cases.flatMap(({ listed, prices }, n) => {
      const linkedTo = (uuid: Uuid) => [
        ...new Set(listed.filter((row) => row.uuid === uuid).map((row) => row.printing)),
      ];
      const counted = prices.filter((uuid) => linkedTo(uuid).length <= 1);
      const linked = counted.filter((uuid) => STORED.includes(linkedTo(uuid)[0]!));
      notInCatalogue += counted.length - linked.length;
      return STORED.flatMap((printing) => {
        const found = new Set(
          linked.filter((uuid) => linkedTo(uuid)[0] === printing).map((uuid) => priceOf[uuid]),
        );
        return found.size === 1 ? [{ id: printingId(n, printing), price: [...found][0] }] : [];
      });
    });
    await inUndoneSession(async (tx) => {
      const printings = cases.flatMap((_, n) => STORED.map((each) => printingId(n, each)));
      await storeCopies(tx, syntheticPrinting(1), printings);
      const counts = await savePrices(tx, {
        date: today!,
        identifiers: cases.flatMap(({ listed }, n) =>
          listed.map(({ uuid, printing }) => ({
            uuid: uuidOf(n, uuid),
            scryfallId: printingId(n, printing),
          })),
        ),
        prices: cases.flatMap(({ prices }, n) =>
          prices.map((uuid) => ({
            ...{ uuid: uuidOf(n, uuid), finish: "nonfoil" as const, price: priceOf[uuid] },
          })),
        ),
      });
      expect(counts.notInCatalogue).toBe(notInCatalogue);
      const stored = await rows(
        tx,
        sql`SELECT scryfall_id::text AS id, price::text FROM card_price ORDER BY 1`,
      );
      expect(stored).toEqual(want);
    });
  }, 120_000);
});

describe("reading a printing's market price", () => {
  // Bounds: each of the three finishes listed or not, with no price, one that meets a test or
  // one that misses it (216 printings), for every order of one to three finishes (15). A
  // normal run takes a third of the orders.
  it("gives one price, whether shown, filtered or sorted by", async () => {
    const states = [false, true].flatMap((listed) =>
      (["none", "low", "high"] as const).map((price) => ({ listed, price })),
    );
    const printings = [...tuples(states, 3)];
    expect(printings).toHaveLength(216);
    const priceIn = (finish: number, kind: "low" | "high") =>
      `${kind === "low" ? 1 : 9}.0${finish}`;
    const priceOf = (state: (typeof printings)[number], order: readonly number[]) => {
      const at = order.find((finish) => state[finish]!.listed && state[finish]!.price !== "none");
      return at === undefined ? null : priceIn(at, state[at]!.price as "low" | "high");
    };
    const orders = [1, 2, 3].flatMap((length) =>
      [...tuples([0, 1, 2], length)].filter((order) => new Set(order).size === length),
    );
    expect(orders).toHaveLength(15);
    const tests: [string, (price: SQL) => SQL, (price: number) => boolean][] = [
      ["<5", (price) => sql`${price} < 5`, (price) => price < 5],
      [">=5", (price) => sql`${price} >= 5`, (price) => price >= 5],
      ["=1.01", (price) => sql`${price} = 1.01`, (price) => price === 1.01],
      ["<>9.00", (price) => sql`${price} <> 9.00`, (price) => price !== 9],
    ];
    await inUndoneSession(async (tx) => {
      await storePrintings(
        tx,
        printings.map((state, n) =>
          syntheticPrinting(n, { finishes: finishes.filter((_, at) => state[at]!.listed) }),
        ),
      );
      const priced = printings.flatMap((state, n) =>
        state.flatMap(({ price: kind }, at) =>
          kind === "none"
            ? []
            : [
                sql`(${syntheticId(n)}::uuid, 'tcgplayer', ${finishes[at]}, ${priceIn(at, kind)}::numeric, 'USD', ${today}::date)`,
              ],
        ),
      );
      await tx.execute(sql`INSERT INTO card_price
          (scryfall_id, provider, finish, price, currency, price_date)
          VALUES ${sql.join(priced, sql`, `)}`);
      for (const order of orders.filter((_, n) => full || n % 3 === 2)) {
        const listed = order.map((at) => finishes[at]!);
        const joined = joinableMarketPrice(cardPrinting, { finishes: listed });
        const read = await rows(
          tx,
          sql`SELECT ${printingMarketPrice(cardPrinting, listed)}::text AS shown,
                ${joined.price}::text AS sorted
              FROM ${cardPrinting} LEFT JOIN ${joined.prices} ORDER BY ${cardPrinting.scryfallId}`,
        );
        expect(read, listed.join(", ")).toEqual(
          printings.map((state) => {
            const price = priceOf(state, order);
            return { shown: price, sorted: price };
          }),
        );
      }
      for (const [name, test, meets] of tests) {
        const passes = (price: string | null) => price !== null && meets(Number(price));
        const each = finishes.map((finish) => {
          const typed = sql`${finish}`;
          const meetsTest = marketPriceMeets(cardPrinting, typed, test);
          const shown = test(marketPrice(cardPrinting, typed));
          const [name, shownName] = [finish, `${finish}_shown`].map((as) => sql.identifier(as));
          return sql`${meetsTest} AS ${name}, coalesce(${shown}, false) AS ${shownName}`;
        });
        const everyFinish = sql.join(each, sql`, `);
        const read = await rows(
          tx,
          sql`SELECT ${printingMarketPriceMeets(cardPrinting, test)} AS any, ${everyFinish}
              FROM ${cardPrinting} ORDER BY ${cardPrinting.scryfallId}`,
        );
        expect(read, name).toEqual(
          printings.map((state) => ({
            any: passes(priceOf(state, [0, 1, 2])),
            ...Object.fromEntries(
              finishes.flatMap((finish, at) => {
                const is = passes(priceOf(state, [at]));
                return [
                  [finish, is],
                  [`${finish}_shown`, is],
                ];
              }),
            ),
          })),
        );
      }
    });
  });
  const today = "2026-12-22";
});

describe("saving a tag file", () => {
  const NO_TAG_CHANGES = {
    ...{ tagsAdded: 0, tagsChanged: 0, tagsRemoved: 0 },
    ...{ taggingsAdded: 0, taggingsRemoved: 0 },
  };

  // Bounds: a stored tag with no description, an empty one or some text, 0 to 2 aliases and 0
  // to 2 taggings, with and without parents, whose next line is odd, odd with its ID in
  // capitals, or on two lines with other fields (162 tags, at most 10 a run). A normal run
  // takes one line of the three for each tag.
  it("keeps a tag whose line is odd exactly as stored, and counts nothing of it as going", async () => {
    const ways = ["odd", "odd in capitals", "on two lines"] as const;
    const fields = [null, "", "Some text"].flatMap((description) =>
      [[], ["b"], ["b", "A"]].flatMap((aliases) =>
        [0, 1, 2].flatMap((cards) =>
          [0, 2].map((parents) => ({ description, aliases, cards, parents })),
        ),
      ),
    );
    expect(fields).toHaveLength(54);
    const tags = fields.map(({ description, aliases, cards, parents }, n): TagRead => ({
      id: syntheticId(0xab00 + n),
      kind: "function",
      slug: `tag-${n}`,
      label: `Tag ${n}`,
      aliases,
      description,
      parentIds: Array.from({ length: parents }, (_, each) => syntheticId(9 - each)),
      childIds: Array.from({ length: 2 - parents }, (_, each) => syntheticId(7 - each)),
      taggings: Array.from({ length: cards }, (_, each) => syntheticId(5 - each)),
    }));
    // Saves a file's tags as tag-import.ts does: one line of each, and odd records.
    const save = async (tx: Db, lines: readonly TagRead[], tally: TagTally) => {
      await forgetLastSave(tx);
      await createStaging(tx, TAG_STAGING);
      lines.forEach((tag, index) => tally.count(tag, "tags", index + 1));
      const staged = lines.map((tag) => [tag.id, JSON.stringify(tag)] as const);
      await insertRows(tx, TAG_STAGING.tags, staged);
      return applyTags(tx, { kind: "function", allowMissing: false, tally });
    };
    const held = (tx: Db) =>
      rows(
        tx,
        sql`SELECT tag.*, ARRAY(SELECT oracle_id::text FROM tagging WHERE tag_id = tag.id ORDER BY 1)
          AS taggings FROM tag ORDER BY id`,
      );
    const cases = tags.flatMap((tag, n) =>
      ways.filter((_, at) => full || at === n % 3).map((way) => ({ tag, way })),
    );
    await inUndoneSession(async (tx) => {
      await save(tx, tags, new TagTally());
      const before = await held(tx);
      expect(await save(tx, tags, new TagTally()), "the same file again").toMatchObject(
        NO_TAG_CHANGES,
      );
      for (let start = 0; start < cases.length; start += 10) {
        const night = cases.slice(start, start + 10);
        const odd = new Map(night.map(({ tag, way }) => [tag.id, way]));
        const tally = new TagTally();
        const lines = tags.flatMap((tag) => {
          const way = odd.get(tag.id);
          if (!way) return [tag];
          const id = way === "odd in capitals" ? tag.id.toUpperCase() : tag.id;
          tally.skip({ file: "tags", line: 1, id, problem: way });
          const other = { slug: "other", aliases: ["other"], taggings: [syntheticId(1)] };
          return way === "on two lines" ? [{ ...tag, ...other }] : [];
        });
        await undone(tx, async (again) => {
          expect(await save(again, lines, tally)).toMatchObject(NO_TAG_CHANGES);
          expect(await held(again)).toEqual(before);
        });
      }
    });
  });

  // Bounds: one tag, absent, as first stored, with another slug or with another tagging, on
  // each of two nights (16 cases, each a tag of its own in one file).
  it("counts each tag and tagging it changed, and none the second time", async () => {
    const kinds = [
      null,
      { slug: "first", card: 1 },
      { slug: "second", card: 1 },
      { slug: "first", card: 2 },
    ];
    const cases = [...tuples(kinds, 2)];
    const tagsOn = (night: number) =>
      cases.flatMap((each, n): TagRead[] => {
        const kind = each[night];
        if (!kind) return [];
        const slug = `${kind.slug}-${n}`;
        return [
          {
            ...{ id: syntheticId(n), kind: "function", slug, label: slug, aliases: ["b", "a"] },
            ...{ description: null, parentIds: [], childIds: [] },
            taggings: [syntheticId(kind.card)],
          },
        ];
      });
    const save = async (tx: Db, tags: TagRead[]) => {
      await forgetLastSave(tx);
      await createStaging(tx, TAG_STAGING);
      const staged = tags.map((tag) => [tag.id, JSON.stringify(tag)] as const);
      await insertRows(tx, TAG_STAGING.tags, staged);
      return applyTags(tx, { kind: "function", allowMissing: true, tally: new TagTally() });
    };
    const held = async (tx: Db) => {
      const tags = await rows<{ id: string; row: string }>(
        tx,
        sql`SELECT id, (to_jsonb(tag) - 'updated_at')::text AS row FROM tag`,
      );
      const taggings = await rows<{ row: string }>(
        tx,
        sql`SELECT to_jsonb(tagging)::text AS row FROM tagging`,
      );
      return {
        tags: new Map(tags.map(({ id, row }) => [id, row])),
        taggings: new Set(taggings.map(({ row }) => row)),
      };
    };
    const count = <T>(of: Iterable<T>, test: (each: T) => boolean) => [...of].filter(test).length;
    await inUndoneSession(async (tx) => {
      await save(tx, tagsOn(0));
      const before = await held(tx);
      const counts = await save(tx, tagsOn(1));
      const after = await held(tx);
      const moved = {
        tagsAdded: count(after.tags.keys(), (id) => !before.tags.has(id)),
        tagsChanged: count(after.tags, ([id, row]) => (before.tags.get(id) ?? row) !== row),
        tagsRemoved: count(before.tags.keys(), (id) => !after.tags.has(id)),
        taggingsAdded: count(after.taggings, (row) => !before.taggings.has(row)),
        taggingsRemoved: count(before.taggings, (row) => !after.taggings.has(row)),
      };
      expect(counts).toMatchObject(moved);
      expect(moved).toEqual({
        ...{ tagsAdded: 3, tagsChanged: 4, tagsRemoved: 3 },
        ...{ taggingsAdded: 7, taggingsRemoved: 7 },
      });

      expect(await save(tx, tagsOn(1))).toMatchObject(NO_TAG_CHANGES);
      expect(await held(tx)).toEqual(after);
    });
  });
});

describe("staging", () => {
  const TABLES = {
    notes: {
      name: "proof_note_staging",
      columns: { note: "text", data: "jsonb", number: "integer" },
    },
    alone: { name: "proof_alone_staging", columns: { note: "text" } },
  } as const;

  // COPY's text format gives a meaning to a tab, a line feed, a carriage return and a
  // backslash alone, also in \\N (null) and \\. (the end).
  // Bounds: every string of up to 6 of those six characters (55,987), or 4 in a normal run
  // (1,555), in a row of three columns and in a row of its own.
  it.runIf(hasRealPostgres)(
    "stores the same text through COPY as through inserts",
    async () => {
      const characters = ["\t", "\n", "\r", "\\", "N", "."];
      const texts = Array.from({ length: (full ? 6 : 4) + 1 }, (_, length) => [
        ...tuples(characters, length),
      ])
        .flat()
        .map((each) => each.join(""));
      expect(texts).toHaveLength(full ? 55_987 : 1555);
      const three = texts.map((text, n) => [text, JSON.stringify({ [text]: [text] }), n] as const);
      const one = texts.map((text) => [text]);
      await database.db.withSession(async (db, copy) => {
        const inserts: Stager = (table, staged) => insertRows(db, table, staged);
        for (const stage of [copy, inserts]) {
          await createStaging(db, TABLES);
          await stage(TABLES.notes, three);
          await stage(TABLES.alone, one);
          const stored = await rows<{ note: string; data: Record<string, string[]> }>(
            db,
            sql`SELECT note, data FROM proof_note_staging ORDER BY number`,
          );
          expect(stored).toHaveLength(texts.length);
          const wrong = stored.flatMap(({ note, data }, n) => {
            const text = texts[n]!;
            return note === text && data[text]?.[0] === text
              ? []
              : [JSON.stringify({ text, note })];
          });
          expect(wrong.slice(0, 5)).toEqual([]);
          const alone = await rows<{ note: string }>(db, sql`SELECT note FROM proof_alone_staging`);
          expect(alone.map(({ note }) => note)).toEqual(texts);
        }
      });
    },
    120_000,
  );
});

describe("the columns Postgres works out from a stored printing", () => {
  // A table with the real one's columns and its indexes, which limit how long a key may be.
  // Printings here share IDs, so it has no primary key.
  const emptyCopy = async (tx: Db, name: string) => {
    await tx.execute(
      sql`CREATE TEMPORARY TABLE proof_copy (LIKE ${sql.identifier(name)}
        INCLUDING GENERATED INCLUDING DEFAULTS INCLUDING INDEXES) ON COMMIT DROP`,
    );
    await tx.execute(sql`ALTER TABLE proof_copy DROP CONSTRAINT proof_copy_pkey`);
  };
  // Text of so many bytes that Postgres can't compress.
  const filling = (bytes: number) =>
    Array.from({ length: Math.ceil(bytes / 64) }, (_, i) => hash("sha256", `${bytes} ${i}`))
      .join("")
      .slice(0, bytes);

  const texts = [
    ...["", " ", "a", "\n1", "1\n", "\u001f", "\u2028", "a // b", "a // b // c", ", x", " of the "],
    ...["(", "[", "{", "\\", "\\1", "a.b!", "*", "?", "+", "|", "^$", "~", "(?:", "\\m", "$&", "'"],
    ...["İSTANBUL", "ﬃ", "é", "e\u0301", "絶対領域", "🃏", "²", "∞", "_____", "-", "—"],
    ...["1+*", "*+1", "+", "+1", ".", ".5", "1.", "-.5", "1d4+1", "1e5", "0x1", "NaN", "Infinity"],
    ...["9".repeat(60), `0.${"0".repeat(60)}1`, "٣", "½"],
    // The shape's own limits, which it holds each field to.
    ...[100, 500, 800, 1000].map(filling),
  ];
  const integers = [-(2 ** 31), -1, 0, 1, 2 ** 31 - 1];
  const bigIntegers = [-(2 ** 53 - 1), 0, 2 ** 53 - 1];
  const numbers = [-1.7e308, -0.5, 0, 0.5, 5e-324, 1.7e308, 1_000_000];
  const dates = [
    "0000-01-01",
    "0001-01-01",
    "1900-02-28",
    "2000-02-29",
    "2024-02-29",
    "9999-12-31",
  ];
  const flags = [true, false];
  const scryfallIds = [
    syntheticId(1),
    syntheticId(0xabcdef).toUpperCase(),
    "f".repeat(8) + "-ffff-ffff-ffff-" + "f".repeat(12),
  ];
  const colourLists = [[], ["W"], ["G", "R", "B", "U", "W"], ["W", "W"]];
  const textLists = [[], [""], texts.slice(0, 12), ["a", "a"]];
  const costs = ["", "{R}", "{2}{W/U}{½}", "{1} // {2}", "{∞}", " // "];

  // Values the shape might take for each field a column reads, at its ends and in odd forms.
  // The shape turns the wrong ones away.
  const edges: Record<string, readonly unknown[]> = {
    id: scryfallIds,
    ...Object.fromEntries(
      ["oracle_id", "set_id", "illustration_id", "card_back_id"].map((key) => [key, scryfallIds]),
    ),
    ...Object.fromEntries(
      [
        ...["layout", "name", "set", "collector_number", "lang", "rarity", "artist", "watermark"],
        ...[
          "border_color",
          "security_stamp",
          "frame",
          "resource_id",
          "flavor_name",
          "printed_name",
        ],
        ...["printed_text", "type_line", "oracle_text", "flavor_text", "power", "toughness"],
        ...["loyalty", "defense"],
      ].map((key) => [key, texts]),
    ),
    mana_cost: costs,
    released_at: dates,
    preview: [{}, { previewed_at: null }, ...dates.map((previewed_at) => ({ previewed_at }))],
    ...Object.fromEntries(
      ["edhrec_rank", "penny_rank", "tcgplayer_id", "tcgplayer_etched_id"].map((key) => [
        key,
        integers,
      ]),
    ),
    ...Object.fromEntries(
      ["arena_id", "mtgo_id", "cardmarket_id"].map((key) => [key, bigIntegers]),
    ),
    multiverse_ids: [[], bigIntegers],
    attraction_lights: [[], bigIntegers],
    cmc: numbers,
    ...Object.fromEntries(
      [
        ...["game_changer", "reserved", "booster", "promo", "story_spotlight", "reprint"],
        ...["full_art", "highres_image", "textless", "oversized", "variation", "content_warning"],
      ].map((key) => [key, flags]),
    ),
    colors: colourLists,
    color_identity: colourLists,
    color_indicator: colourLists,
    produced_mana: [...colourLists, ["C", "T"]],
    keywords: [[], [""], ["First strike", "Æther", "a, b"], ["é", "絶対"]],
    finishes: textLists,
    games: [["paper"], ["paper", ...texts.slice(0, 5)]],
    frame_effects: textLists,
    promo_types: textLists,
    artist_ids: [[], scryfallIds],
    legalities: [{}, { vintage: "legal" }, Object.fromEntries(texts.map((text) => [text, text]))],
    all_parts: [
      [],
      texts.flatMap((name) =>
        ["meld_part", "meld_result", ""].map((component) => ({
          id: syntheticId(1),
          name,
          component,
        })),
      ),
    ],
  };
  const face = (n: number) => ({
    ...{ object: "card_face", name: `Face ${n}`, mana_cost: "{1}", type_line: "Instant" },
    ...{ oracle_text: "Draw a card.", colors: ["U"], cmc: n, oracle_id: syntheticId(1) },
  });
  type Fields = Record<string, unknown>;
  type Printing = Fields & { card_faces?: Fields[] };
  const plain = JSON.parse(syntheticPrinting(1)) as Printing;
  const { colors: _colors, cmc: _cmc, type_line: _type, oracle_text: _text, ...sided } = plain;
  const { oracle_id: _oracle, ...ownless } = sided;
  const faced = (count: number) => Array.from({ length: count }, (_, n) => face(n));
  // A printing of each form the columns read apart: no faces, one to five faces under the
  // card's own fields, and two sides with nothing on the card.
  const forms: Printing[] = [
    plain,
    ...[1, 2, 5].map((count) => ({ ...plain, flavor_text: undefined, card_faces: faced(count) })),
    { ...sided, card_faces: faced(2) },
    { ...ownless, layout: "reversible_card", card_faces: faced(2) },
  ];
  const stats = ["power", "toughness", "loyalty"];
  const faceKeys = [
    ...["name", "layout", "oracle_id", "colors", "cmc", "mana_cost", "type_line", "oracle_text"],
    ...["flavor_text", "watermark", "color_indicator", "illustration_id", "artist", "flavor_name"],
    ...["printed_name", "printed_text", ...stats],
  ];
  const valuesOf = (keys: string[]) =>
    keys.map((key) => [key, [undefined, null, ...edges[key]!]] as const);
  const cardFields = valuesOf(Object.keys(edges));
  const faceFields = valuesOf(faceKeys);

  // Row (a, b) of a square gives field k its value a + k * b. As its side is a prime no smaller
  // than the number of fields or of values, any two fields of the card, or of one face, meet
  // in any two of their values somewhere in the square, and in one column of it each field
  // takes every value.
  const SIDE = 67;
  function filled(form: Printing, a: number, b: number): Printing {
    const at = (fields: typeof cardFields, from: number) =>
      Object.fromEntries(
        fields.map(([key, values], k) => [key, values[((from + k * b) % SIDE) % values.length]]),
      );
    const faces = form.card_faces?.map((each, n) => ({
      ...{ ...each, ...at(faceFields, a + 5 * n) },
      // Only the first two faces may have stats.
      ...(n < 2 ? {} : Object.fromEntries(stats.map((key) => [key, undefined]))),
    }));
    return { ...form, ...at(cardFields, a), ...(faces && { card_faces: faces }) };
  }

  // The printing with each field the shape refuses put back as its form has it.
  function accepted(form: Printing, printing: Printing): Printing {
    for (;;) {
      const issues = printingShape.safeParse(printing).error?.issues ?? [];
      if (issues.length === 0) return printing;
      for (const { path } of issues) {
        const [key, at, faceKey] = path as [string, number?, string?];
        if (key === "card_faces") {
          printing.card_faces![at!]![faceKey!] = form.card_faces![at!]![faceKey!];
        } else if (printing[key] !== form[key]) {
          printing[key] = form[key];
        } else {
          // Refused for what another field holds: its faces, or the layout.
          printing.layout = form.layout;
          printing.card_faces?.forEach((each, n) => (each[key] = form.card_faces![n]![key]));
        }
      }
    }
  }

  async function insertAll(tx: Db, batch: readonly string[]): Promise<string[]> {
    try {
      await tx.transaction((inner) =>
        inner.execute(sql`INSERT INTO proof_copy (data)
          SELECT value FROM jsonb_array_elements(${`[${batch.join(",")}]`}::text::jsonb)`),
      );
      return [];
    } catch (error) {
      if (batch.length === 1) return [`${String((error as Error).cause)}: ${batch[0]}`];
      const half = Math.ceil(batch.length / 2);
      return [
        ...(await insertAll(tx, batch.slice(0, half))),
        ...(await insertAll(tx, batch.slice(half))),
      ];
    }
  }

  // Bounds: six forms of printing, with every field a column reads absent, null or at an edge
  // above, on the card and on each face, in every row of the square (26,934 printings). A
  // normal run takes one column of it, over the six forms by turns.
  it("can all be worked out for any printing whose shape passes, up to 1,000 characters a field", async () => {
    for (const fields of [cardFields, faceFields]) {
      expect(Math.max(fields.length, ...fields.map(([, values]) => values.length))).toBeLessThan(
        SIDE + 1,
      );
    }
    const wrong: string[] = [];
    let stored = 0;
    await inUndoneSession(async (tx) => {
      await emptyCopy(tx, "card_printing");
      for (let b = full ? 0 : 1; b < (full ? SIDE : 2); b++) {
        for (const [f, form] of forms.entries()) {
          const batch: string[] = [];
          for (let a = 0; a < SIDE; a++) {
            if (!full && a % 6 !== f) continue;
            const printing = accepted(form, filled(form, a, b));
            const result = processPrintingLine(JSON.stringify(printing), 1);
            if (result.kind !== "printing") throw new Error(`a printing that is ${result.kind}`);
            batch.push(result.printing.json);
          }
          wrong.push(...(await insertAll(tx, batch)));
          stored += batch.length;
        }
        await tx.execute(sql`TRUNCATE proof_copy`);
      }
    });
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(stored).toBe(full ? 6 * SIDE ** 2 : SIDE);
  }, 300_000);

  // Bounds: every character Postgres stores but those the shape turns away (a bar, a quote, a
  // backslash and the control characters below U+0020). Each is a keyword of its own and stands
  // between two letters. A normal run takes every one up to U+0800 and every 421st above.
  it("read a keyword the same on its printing as in the keyword list", async () => {
    const keywords: string[] = [];
    for (let code = 0x20; code <= 0x10ffff; code += full || code < 0x800 ? 1 : 421) {
      const character = String.fromCodePoint(code);
      if (/[|"\\\p{Surrogate}]/u.test(character)) continue;
      keywords.push(character, `a${character}b`);
    }
    if (full) expect(keywords).toHaveLength(2 * (0x110000 - 0x20 - 3 - 2048));
    const turnedAway = [
      ...'|"\\',
      ...Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)),
    ];
    for (const character of turnedAway) {
      const line = syntheticPrinting(1, { keywords: [`a${character}b`] });
      expect(processPrintingLine(line, 1).kind, JSON.stringify(character)).toBe("odd");
    }
    const wrong: string[] = [];
    await inUndoneSession(async (tx) => {
      await emptyCopy(tx, "card_printing");
      await tx.execute(
        sql`CREATE TEMPORARY TABLE proof_keyword (LIKE card_keyword INCLUDING GENERATED)
            ON COMMIT DROP`,
      );
      for (let start = 0; start < keywords.length; start += 2000) {
        const some = keywords.slice(start, start + 2000);
        const printing = processPrintingLine(syntheticPrinting(1, { keywords: some }), 1);
        if (printing.kind !== "printing") throw new Error("a keyword the shape turns away");
        await tx.execute(sql`TRUNCATE proof_copy, proof_keyword`);
        await tx.execute(
          sql`INSERT INTO proof_copy (data) VALUES (${printing.printing.json}::text::jsonb)`,
        );
        const differ = await rows<{ keyword: string }>(
          tx,
          sql`WITH listed AS (
                INSERT INTO proof_keyword (keyword)
                SELECT jsonb_array_elements_text(data->'keywords') FROM proof_copy
                RETURNING keyword, folded
              ), held AS (
                SELECT keyword, folded FROM proof_copy,
                  ROWS FROM (jsonb_array_elements_text(data->'keywords'),
                    unnest(string_to_array(substr(folded_keywords, 2, length(folded_keywords) - 2), '|')))
                    AS each(keyword, folded)
              )
              SELECT keyword FROM held FULL JOIN listed USING (keyword)
              WHERE held.folded IS DISTINCT FROM listed.folded`,
        );
        wrong.push(...differ.map(({ keyword }) => JSON.stringify(keyword)));
      }
    });
    expect(wrong.slice(0, 5)).toEqual([]);
  }, 300_000);
});
