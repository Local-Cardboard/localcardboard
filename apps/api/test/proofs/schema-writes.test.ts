import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { inArea, isDistance, isOnEarth, parseArea } from "@/db/geography";
import { rows, type Db } from "@/db/query";
import { saveSnapshot, SCRYFALL_STAGING, stagePrintings } from "@/db/scryfall";
import { loadShops } from "@/db/shops";
import { createStaging, insertRows } from "@/db/staging";
import { writeShopStock } from "@/db/stock";
import type { TypeCatalogs } from "@/lib/scryfall/api";
import { createHttpClient } from "@/lib/http-client";
import { importScryfall } from "@/lib/scryfall/import";
import { PrintingTally, processPrintingLine, readPrintings } from "@/lib/scryfall/printings";
import type { ScryfallSet } from "@/lib/scryfall/shapes";
import { indexRows, ROW_KIND, type NameSource } from "@/lib/search/suggest-keys";
import { hasRealPostgres, resetScryfall, resetShops } from "../db";
import { dayAfter, withTestDatabase } from "../import-helpers";
import { runs } from "../properties/runs";
import { fakeScryfall, syntheticId } from "../scryfall-fixtures";
import { editedLine, loadPrintings, printingId, searchLine, testShops } from "../search-fixtures";

// Claim: what the imports and stock deliveries write keeps the tables' rules
// (src/db/scryfall.ts mergeTable and rebuildDigitalPrintings, src/db/stock.ts
// writeShopStock, src/db/staging.ts, src/db/card-names.ts). With LCB_PROOFS=full (about
// three minutes) the real code runs one step from every state it can reach, within the
// bounds each test names, so a rule that holds after each step holds after any number of
// them. A normal run takes a few of those states.

const database = withTestDatabase();
const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 1_800_000 };

class RolledBack extends Error {}

// What `work` gives, with everything it wrote rolled back.
async function undone<T>(db: Db, work: (tx: Db) => Promise<T>): Promise<T> {
  let value: T;
  await db
    .transaction(async (tx) => {
      value = await work(tx);
      throw new RolledBack();
    })
    .catch((error: unknown) => {
      if (!(error instanceof RolledBack)) throw error;
    });
  return value!;
}

// Every state `step` reaches from `first` through any number of `moves`, or through `most`.
async function reached<State, Move>(
  first: State,
  moves: readonly Move[],
  step: (state: State, move: Move) => Promise<State>,
  most = Infinity,
): Promise<State[]> {
  const seen = new Map([[JSON.stringify(first), first]]);
  let last = [first];
  for (let taken = 0; taken < most && last.length > 0; taken++) {
    const found: State[] = [];
    for (const state of last) {
      for (const move of moves) {
        const next = await step(state, move);
        const key = JSON.stringify(next);
        if (seen.has(key)) continue;
        seen.set(key, next);
        found.push(next);
      }
    }
    last = found;
  }
  return [...seen.values()];
}

const listsOfAny = <T>(items: readonly T[], length: number): T[][] =>
  length === 0
    ? [[]]
    : listsOfAny(items, length - 1).flatMap((before) => items.map((item) => [...before, item]));

describe("a shop's listing", () => {
  interface StockState {
    held: { source: string; updated_at: string }[];
    dropped: { source: string; listed_at: string }[];
    arrivals: { source: string; arrived_at: string; lines_digest: string }[];
  }
  const TIME = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS"Z"'`);

  // Two sources deliver one listing, or leave it out, at up to 3 times, in any order and as
  // often as they like. A normal run tries any 2 deliveries at 2 times after b lists it. The
  // shop's row lock puts one shop's deliveries in order, and each listing is read by its
  // own key.
  it("is never both held and dropped, whatever order deliveries come in", TIMEOUT, async () => {
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(database.db, testShops);
    await loadPrintings(database, [searchLine("Shock")]);
    const scryfallId = printingId("Shock");
    const key = sql`1, ${scryfallId}::uuid, 'nonfoil', 'near_mint', 'en'`;
    const [shop] = await database.rows<{ id: number; slug: string }>(
      sql`SELECT id, slug FROM shop WHERE id = 1`,
    );
    const moves = ["a", "b"].flatMap((source) =>
      (full ? [1, 2, 3] : [1, 2]).flatMap((day) =>
        [true, false].map((lists) => ({ source, day, lists })),
      ),
    );
    const step = (state: StockState, { source, day, lists }: (typeof moves)[number]) =>
      undone(database.db, async (tx) => {
        for (const { source: by, updated_at } of state.held)
          await tx.execute(sql`INSERT INTO stock_line (shop_id, scryfall_id, finish, condition, lang,
            quantity, in_stock, source, updated_at) VALUES (${key}, 1, true, ${by}, ${updated_at})`);
        for (const { source: by, listed_at } of state.dropped)
          await tx.execute(
            sql`INSERT INTO dropped_stock_line VALUES (${key}, ${by}, ${listed_at})`,
          );
        for (const { source: by, arrived_at, lines_digest } of state.arrivals)
          await tx.execute(
            sql`INSERT INTO stock_arrival VALUES (1, ${by}, ${arrived_at}, ${lines_digest})`,
          );
        const line = { scryfallId, finish: "nonfoil", condition: "near_mint", lang: "en" } as const;
        await writeShopStock(tx, {
          ...{ shop: shop!.slug, source, arrivedAt: new Date(Date.UTC(2026, 11, day)) },
          lines: lists ? [{ ...line, quantity: 1, shopPrice: null }] : [],
        }).catch((error: Error) => {
          if (!error.message.includes("was written before with other lines")) throw error;
        });
        const [next] = await rows<StockState>(
          tx,
          sql`SELECT
            (SELECT coalesce(json_agg(json_build_object('source', source,
              'updated_at', to_char(updated_at AT TIME ZONE 'UTC', ${TIME}))), '[]') FROM stock_line) AS held,
            (SELECT coalesce(json_agg(json_build_object('source', source,
              'listed_at', to_char(listed_at AT TIME ZONE 'UTC', ${TIME}))), '[]') FROM dropped_stock_line) AS dropped,
            (SELECT coalesce(json_agg(json_build_object('source', source,
              'arrived_at', to_char(arrived_at AT TIME ZONE 'UTC', ${TIME}),
              'lines_digest', lines_digest) ORDER BY source), '[]') FROM stock_arrival) AS arrivals`,
        );
        return next!;
      });
    const none: StockState = { held: [], dropped: [], arrivals: [] };
    const states = full
      ? await reached(none, moves, step)
      : await reached(await step(none, { source: "b", day: 1, lists: true }), moves, step, 2);
    expect(states.filter(({ held, dropped }) => held.length + dropped.length > 1)).toEqual([]);
    expect(states.some(({ dropped }) => dropped.length > 0)).toBe(true);
    expect(states.length).toBeGreaterThan(full ? 70 : 10);
  });

  it("is in stock exactly when its count is above 0", async () => {
    const stored = await undone(database.db, async (tx) => {
      await tx.execute(
        sql`CREATE TEMP TABLE listing (LIKE stock_line INCLUDING CONSTRAINTS INCLUDING DEFAULTS)`,
      );
      const kept: { quantity: number | null; in_stock: boolean | null }[] = [];
      for (const quantity of [null, -1, 0, 1, 2_147_483_647]) {
        for (const in_stock of [true, false, null]) {
          await tx
            .transaction((savepoint) =>
              savepoint.execute(sql`INSERT INTO listing (shop_id, scryfall_id, finish, condition, lang,
                quantity, in_stock, source) VALUES (1, ${printingId("Shock")}::uuid, 'foil', 'near_mint', 'en',
                ${quantity}::int, ${in_stock}::boolean, 'test')`),
            )
            .then(
              () => kept.push({ quantity, in_stock }),
              () => undefined,
            );
        }
      }
      return kept;
    });
    expect(stored).toEqual([
      { quantity: null, in_stock: true },
      { quantity: null, in_stock: false },
      { quantity: 0, in_stock: false },
      { quantity: 1, in_stock: true },
      { quantity: 2_147_483_647, in_stock: true },
    ]);
  });
});

describe("a Scryfall import", () => {
  const typeCatalogs = { "card-types": ["Land"] } as unknown as TypeCatalogs;
  const importing = async (fake: ReturnType<typeof fakeScryfall>) => {
    const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
    const outcome = await importScryfall({ db: database.db, client, allowMissing: true });
    if (outcome.status === "failed") throw new Error(outcome.error);
  };

  // Each printing starts in one of the 5 states its rows can be in, then the card file
  // names it on up to 3 lines, each a paper printing, a digital one, another version of
  // either, or odd. A normal run takes no line, one, or a paper and a digital one. No
  // statement reads two printings' rows together, so one import tries many.
  it("leaves no printing both in paper and digital-only", TIMEOUT, async () => {
    const [paper, digital, odd] = [
      { rarity: "common" },
      { digital: true, games: ["arena"] },
      { layout: null },
    ];
    const versions = [paper, { rarity: "rare" }, digital, { ...digital, variation: true }, odd];
    const files = full
      ? [0, 1, 2, 3].flatMap((length) => listsOfAny(versions, length))
      : [[], [paper], [digital], [odd], [paper, digital], [digital, paper]];
    const states = ["none", "paper", "missing", "digital", "missing and digital"];
    const made = (n: number, version: object) => editedLine(searchLine("Shock"), n, { ...version });
    const cases = states
      .flatMap((state) => files.map((file) => ({ state, file })))
      .map((each, n) => ({ ...each, lines: each.file.map((version) => made(n, version)), n }));
    // An import stops past 10 odd records, and a printing with two versions is one more.
    const batches: (typeof cases)[] = [[]];
    let oddRecords = 0;
    for (const each of cases) {
      const records =
        each.file.filter((version) => version === odd).length +
        (new Set(each.file).size > 1 ? 1 : 0);
      if (oddRecords + records > 10) {
        batches.push([]);
        oddRecords = 0;
      }
      oddRecords += records;
      batches.at(-1)!.push(each);
    }

    await resetScryfall(database);
    const ends = new Set<string>();
    const folder = mkdtempSync(join(tmpdir(), "lcb-proof-"));
    try {
      const path = join(folder, "default-cards.jsonl.gz");
      await database.db.withSession(async (db, stage) => {
        await createStaging(db, SCRYFALL_STAGING);
        for (const batch of batches) {
          const cardFile = new PrintingTally();
          writeFileSync(path, gzipSync(batch.flatMap(({ lines }) => lines).join("\n")));
          await db.execute(sql.raw(`TRUNCATE ${SCRYFALL_STAGING.printings.name}`));
          await stagePrintings(stage, readPrintings(path, cardFile));
          const after = await undone(db, async (tx) => {
            for (const { state, n } of batch) {
              const id = syntheticId(n);
              const missing = state.includes("missing") ? "2026-01-01" : null;
              if (missing || state === "paper")
                await tx.execute(sql`INSERT INTO card_printing (data, missing_since)
                  VALUES (${made(n, paper)}::text::jsonb, ${missing}::date)`);
              if (state.includes("digital"))
                await tx.execute(sql`INSERT INTO digital_printing (scryfall_id, set_code, variation)
                  VALUES (${id}, 'm21', false)`);
            }
            const snapshot = { sets: [], symbols: [], typeCatalogs, cardFile };
            await saveSnapshot(tx, snapshot, { allowMissing: true });
            return rows<{ id: string; paper: boolean; digital: boolean }>(
              tx,
              sql`SELECT scryfall_id AS id, COALESCE(p.missing_since IS NULL AND p.data IS NOT NULL, false) AS paper,
                  d.set_code IS NOT NULL AS digital
                FROM card_printing AS p FULL JOIN digital_printing AS d USING (scryfall_id)`,
            );
          });
          expect(after.filter((row) => row.paper && row.digital)).toEqual([]);
          for (const row of after)
            ends.add(row.paper ? "paper" : row.digital ? "digital" : "missing");
        }
      });
    } finally {
      rmSync(folder, { recursive: true });
    }
    expect([...ends].sort()).toEqual(["digital", "missing", "paper"]);
  });

  interface SetState {
    id: string;
    code: string;
    current: boolean;
  }

  // Any set list over 3 sets and 3 codes after any other, however long before: sets that
  // swap codes, take a dropped set's code, or come back with their own or another. A normal
  // run tries any list of 2 sets and 2 codes after both sets, and after one that holds the
  // other's old code.
  it("gives each listed set its code, whichever set held it before", TIMEOUT, async () => {
    await resetScryfall(database);
    const ids = Array.from({ length: full ? 3 : 2 }, (_, i) => syntheticId(i + 1));
    const codes = ["aaa", "bbb", "ccc"].slice(0, ids.length);
    const listsOf = (
      left: readonly string[],
      free: readonly string[],
    ): { id: string; code: string }[][] => {
      const [id, ...rest] = left;
      if (id === undefined) return [[]];
      return [
        ...listsOf(rest, free),
        ...free.flatMap((code) =>
          listsOf(
            rest,
            free.filter((other) => other !== code),
          ).map((list) => [{ id, code }, ...list]),
        ),
      ];
    };
    const problems: unknown[] = [];
    await database.db.withSession(async (db) => {
      await createStaging(db, SCRYFALL_STAGING);
      const step = (state: SetState[], list: { id: string; code: string }[]) =>
        undone(db, async (tx) => {
          const stored = state.map(({ id, code, current }) => {
            const data = JSON.stringify(set(id, code));
            return sql`(${data}::text::jsonb, ARRAY['zzz'], CASE WHEN ${!current} THEN DATE '2026-01-01' END)`;
          });
          if (stored.length > 0)
            await tx.execute(sql`INSERT INTO card_set (data, former_codes, missing_since)
              VALUES ${sql.join(stored, sql`, `)}`);
          const snapshot = {
            sets: list.map(({ id, code }) => set(id, code)),
            symbols: [],
            typeCatalogs,
          };
          await saveSnapshot(tx, { ...snapshot, cardFile: null }, { allowMissing: true });
          const after = await rows<SetState & { former: string[] }>(
            tx,
            sql`SELECT scryfall_id AS id, code, missing_since IS NULL AS current, former_codes AS former
              FROM card_set ORDER BY scryfall_id`,
          );
          const listed = after.filter((row) => row.current).map(({ id, code }) => ({ id, code }));
          const forgotten = state.filter(({ id, code }) => {
            const row = after.find((each) => each.id === id);
            return !row || ![code, "zzz"].every((held) => [row.code, ...row.former].includes(held));
          });
          if (JSON.stringify(listed) !== JSON.stringify(list) || forgotten.length > 0)
            problems.push({ state, list, after });
          return after.map(({ id, code, current }) => ({ id, code, current }));
        });
      const lists = listsOf(ids, codes);
      if (full) {
        expect(
          (await reached<SetState[], (typeof lists)[number]>([], lists, step)).length,
        ).toBeGreaterThan(200);
        return;
      }
      const both = ids.map((id, i) => ({ id, code: codes[i]!, current: true }));
      const oneDropped = both.map((row, i) => ({ ...row, code: codes[0]!, current: i === 0 }));
      for (const state of [both, oneDropped]) for (const list of lists) await step(state, list);
    });
    expect(problems).toEqual([]);
  });

  function set(id: string, code: string): ScryfallSet {
    return {
      ...{ id, code, name: `Set ${id}`, set_type: "expansion", digital: false },
      icon_svg_uri: "https://svgs.scryfall.io/sets/x.svg",
    };
  }

  // IDs in capitals, as a set's or a printing's could be, name the rows already stored.
  it("updates a stored row under its own key", async () => {
    await resetScryfall(database);
    const ids = ["aaaaaaaa-0000-4000-8000-00000000000a", "AAAAAAAA-0000-4000-8000-00000000000B"];
    const swapped = ids.map((id) =>
      id === id.toLowerCase() ? id.toUpperCase() : id.toLowerCase(),
    );
    const fileOf = (given: string[], name: string) => ({
      lines: given.map((id) => editedLine(searchLine("Shock"), 1, { id, name })),
      sets: given.map((id, i) => ({ ...set(id, `s${i}`), name })),
      symbols: [{ symbol: "{T}", english: name, svg_uri: null, represents_mana: false }],
    });
    const stored = () =>
      database.rows<{ key: string; name: string; row: string }>(sql`
        SELECT scryfall_id::text AS key, name, created_at::text AS row FROM card_printing
        UNION ALL SELECT scryfall_id::text, name, created_at::text FROM card_set
        UNION ALL SELECT symbol, english, created_at::text FROM card_symbol ORDER BY key`);
    const fake = fakeScryfall(fileOf(ids, "Old"));
    await importing(fake);
    const before = await stored();
    Object.assign(fake.state, fileOf(swapped, "New"), {
      updatedAt: dayAfter(fake.state.updatedAt),
    });
    await importing(fake);
    expect(before).toHaveLength(5);
    expect(await stored()).toEqual(before.map((row) => ({ ...row, name: "New" })));
  });
});

describe("a printing the shape check takes", () => {
  const uuid = fc.uuid().chain((id) => fc.constantFrom(id, id.toUpperCase()));
  const text = fc.oneof(
    fc.constantFrom(
      "",
      " ",
      ", Foo",
      "a // b",
      "(((",
      "\\",
      "[",
      "*+?{2}",
      "\u001f",
      "\u{16ea0}",
      "~",
      "∞",
      "1+*",
    ),
    fc.string({ unit: "grapheme", maxLength: 40 }),
  );
  const some = text.filter((value) => value !== "" && !/[\0\p{Surrogate}]/u.test(value));
  // What the shape takes of a code, 100 bytes at most, and of a name, without U+001F.
  const short = (value: string) => Buffer.byteLength(value) <= 100;
  const [code, someCode] = [text.filter(short), some.filter(short)];
  const named = (value: string) => !value.includes("\u001f") && Buffer.byteLength(value) <= 500;
  const [name, someName] = [text.filter(named), some.filter(named)];
  const maybe = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: null });
  const int32 = fc.integer({ min: -(2 ** 31), max: 2 ** 31 - 1 });
  const day = fc
    .oneof(
      fc.date({ min: new Date("0100-01-01"), max: new Date("9999-12-31"), noInvalidDate: true }),
    )
    .map((date) => date.toISOString().slice(0, 10));
  const colours = fc.array(fc.constantFrom("W", "U", "B", "R", "G"), { maxLength: 6 });
  const cost = fc.constantFrom("", "{R}", "{2}{R}", "{W/U}{X}", "{½}");
  const stat = fc.constantFrom(
    "1",
    "-1",
    "*",
    "1+*",
    "+",
    "²",
    "∞",
    ".5",
    "5.",
    "1e5",
    "--1",
    "",
    "9".repeat(60),
  );
  const number = fc.double({ noNaN: true, noDefaultInfinity: true });
  const shared = {
    mana_cost: maybe(cost),
    type_line: some,
    oracle_text: text,
    flavor_name: maybe(name),
    printed_name: maybe(name),
    watermark: maybe(code),
    illustration_id: maybe(uuid),
    oracle_id: uuid,
    artist: maybe(text),
    color_indicator: maybe(colours),
  };
  const stats = { power: maybe(stat), toughness: maybe(stat), loyalty: maybe(stat) };
  const required = ["type_line", "oracle_text", "oracle_id", "name", "colors", "cmc"] as const;
  const face = (withStats: boolean) =>
    fc.record(
      { ...shared, name: someName, colors: colours, cmc: number, ...(withStats ? stats : {}) },
      { requiredKeys: [...required] },
    );
  const changes = fc
    .record(
      {
        ...shared,
        ...stats,
        id: uuid,
        name: someName,
        set: someCode,
        set_id: uuid,
        collector_number: fc.oneof(someCode, fc.constant("9".repeat(100))),
        lang: some,
        layout: fc.constantFrom("normal", "split", "transform", "meld"),
        released_at: day,
        preview: maybe(fc.record({ previewed_at: maybe(day) }, { requiredKeys: [] })),
        rarity: some,
        border_color: someCode,
        frame: some,
        security_stamp: maybe(code),
        frame_effects: maybe(fc.array(text, { maxLength: 3 })),
        edhrec_rank: maybe(int32),
        penny_rank: maybe(int32),
        tcgplayer_id: maybe(int32),
        tcgplayer_etched_id: maybe(int32),
        finishes: fc.array(text, { maxLength: 3 }),
        legalities: fc.dictionary(some, text, { maxKeys: 4 }),
        artist_ids: fc.array(uuid, { maxLength: 3 }),
        promo_types: fc.array(text, { maxLength: 3 }),
        keywords: fc.array(
          code.map((value) => value.replace(/[|"\\\x00-\x1f]/g, "")),
          { maxLength: 4 },
        ),
        multiverse_ids: maybe(fc.array(fc.nat(), { maxLength: 2 })),
        attraction_lights: maybe(fc.array(fc.nat(6), { maxLength: 2 })),
        all_parts: maybe(
          fc.array(
            fc.record({ id: uuid, name: text, component: fc.constantFrom("meld_part", "token") }),
            {
              maxLength: 3,
            },
          ),
        ),
        card_back_id: maybe(uuid),
        colors: colours,
        color_identity: colours,
        produced_mana: maybe(fc.array(fc.constantFrom("W", "C", "T", "G"), { maxLength: 4 })),
        cmc: number,
        promo: maybe(fc.boolean()),
        reprint: maybe(fc.boolean()),
        content_warning: maybe(fc.boolean()),
        extra: fc.jsonValue(),
        card_faces: fc
          .integer({ min: 1, max: 5 })
          .chain((count) => fc.tuple(...Array.from({ length: count }, (_, i) => face(i < 2)))),
      },
      { requiredKeys: ["id"] },
    )
    .chain((made) => {
      // A card with two faces may leave these to them.
      const optional = made.card_faces?.length === 2 ? ["colors", "cmc", "type_line"] : [];
      return fc.subarray(optional).map((left) => ({ ...made, left }));
    });

  // Text up to 400 characters. test/import-scryfall.test.ts loads a printing with every field
  // at its limit.
  it("can be stored, with every column it must have", TIMEOUT, async () => {
    const base = JSON.parse(searchLine("Shock")) as Record<string, unknown>;
    const lines = fc.sample(changes, runs(100).numRuns).map(({ left, ...made }) => {
      const printing: Record<string, unknown> = { ...base, flavor_text: null, ...made };
      for (const field of left) delete printing[field];
      return JSON.stringify(printing);
    });
    const taken = lines.flatMap((line) => {
      const result = processPrintingLine(line, 1);
      return result.kind === "printing" ? [result.printing.json] : [];
    });
    expect(taken.length).toBeGreaterThan(lines.length * 0.9);
    const refused: { json: string; error: string }[] = [];
    const stored = await undone(database.db, async (tx) => {
      await tx.execute(sql`TRUNCATE card_printing CASCADE`);
      const store = async (batch: string[]): Promise<void> => {
        const values = batch.map((json) => sql`(${json}::text::jsonb)`);
        try {
          await tx.transaction((savepoint) =>
            savepoint.execute(
              sql`INSERT INTO card_printing (data) VALUES ${sql.join(values, sql`, `)}`,
            ),
          );
        } catch (error) {
          const half = Math.ceil(batch.length / 2);
          if (batch.length === 1)
            refused.push({ json: batch[0]!, error: String((error as Error).cause) });
          else {
            await store(batch.slice(0, half));
            await store(batch.slice(half));
          }
        }
      };
      for (let start = 0; start < taken.length; start += 100)
        await store(taken.slice(start, start + 100));
      return (await rows<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM card_printing`))[0]!
        .n;
    });
    expect(refused.slice(0, 3)).toEqual([]);
    expect(stored).toBe(taken.length);
  });
});

describe("the card names", () => {
  // Every name of up to 3 pieces (5 with LCB_PROOFS=full), each on a card of its own and on
  // one of 7 cards many share, so a card's printings disagree on its name.
  it("have one row for each card and face, and one full name a card", TIMEOUT, async () => {
    const pieces = ["Ann", "Bob", " // ", " "];
    let made = [""];
    const names = new Set<string>();
    for (let length = 1; length <= (full ? 5 : 3); length++) {
      made = made.flatMap((before) => pieces.map((piece) => before + piece));
      for (const name of made) names.add(name);
    }
    const base = JSON.parse(searchLine("Shock")) as Record<string, unknown>;
    const printings = [...names].flatMap((name, n) =>
      [1000 + n, 1 + (n % 7)].map((card, i) =>
        JSON.stringify({ ...base, name, id: syntheticId(2 * n + i), oracle_id: syntheticId(card) }),
      ),
    );
    const [counts] = await undone(database.db, async (tx) => {
      await tx.execute(sql`TRUNCATE card_printing CASCADE`);
      const values = printings.map((json) => sql`(${json}::text::jsonb)`);
      await tx.execute(sql`INSERT INTO card_printing (data) VALUES ${sql.join(values, sql`, `)}`);
      await tx.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY card_name`);
      return rows<Record<"cards" | "faces" | "rows" | "names" | "whole", number>>(
        tx,
        sql`SELECT count(DISTINCT card_key)::int AS cards, count(*)::int AS rows,
          count(DISTINCT (card_key, face))::int AS faces, count(DISTINCT (card_key, name))::int AS names,
          count(*) FILTER (WHERE face = name)::int AS whole FROM card_name`,
      );
    });
    expect(counts!.cards).toBe(names.size + 7);
    expect(counts).toEqual({
      ...counts,
      names: counts!.cards,
      whole: counts!.cards,
      faces: counts!.rows,
    });
    expect(counts!.rows).toBeGreaterThan(counts!.cards);
  });
});

describe("the card-name index's order", () => {
  const source = (row: Partial<NameSource>): NameSource => ({
    ...{ cardKey: syntheticId(1), name: "Ann", face: "Ann", folded: "ann", spaced: "ann" },
    ...{ nameMatched: "ann", prior: null, basicLand: false, rowKind: ROW_KIND.card, facePlace: 1 },
    ...{ isFront: false, sets: 1, gameChanger: false },
    ...row,
  });
  const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
  const ranked = (sources: NameSource[]) =>
    indexRows(sources).toSorted((a, b) => a.namedRank - b.namedRank);

  // One name for each code point (each of a plane's first and last 300 in a normal run),
  // from last to first.
  it("sorts names by their UTF-8 bytes, as the search daemon does", TIMEOUT, () => {
    const points = Array.from({ length: 0x10ffff }, (_, i) => 0x10ffff - i).filter(
      (point) =>
        (point < 0xd800 || point > 0xdfff) &&
        (full || (point + 300) % 0x10000 < 600 || (point > 0xd700 && point < 0xe100)),
    );
    const order = ranked(points.map((point) => source({ name: String.fromCodePoint(point) })));
    const misplaced = order.findIndex(
      (row, i) => i > 0 && byBytes(order[i - 1]!.name, row.name) >= 0,
    );
    expect(misplaced).toBe(-1);
    expect(order).toHaveLength(points.length);
  });

  it("gives every row one place, best first, whatever ties", () => {
    const letter = fc.constantFrom(
      "a",
      "Z",
      "é",
      "\ud7ff",
      "\ue000",
      "\uffff",
      "\u{10000}",
      "\u{10ffff}",
    );
    const row = fc
      .record({
        name: fc.array(letter, { minLength: 1, maxLength: 3 }).map((letters) => letters.join("")),
        cardKey: fc.nat(3).map(syntheticId),
        prior: fc.option(fc.nat(2)),
        rowKind: fc.constantFrom(...Object.values(ROW_KIND)),
        facePlace: fc.option(fc.integer({ min: 1, max: 2 })),
      })
      .map(source);
    fc.assert(
      fc.property(fc.array(row, { minLength: 2, maxLength: 30 }), (sources) => {
        const order = ranked(sources);
        expect(order.map((each) => each.namedRank)).toEqual(order.map((_, i) => i));
        for (const [i, after] of order.entries()) {
          if (i === 0) continue;
          const before = order[i - 1]!;
          const last = (value: number | null) => value ?? Infinity;
          const alias = (each: typeof before) => Number(each.rowKind >= ROW_KIND.flavorName);
          const compared = [
            alias(before) - alias(after),
            last(before.prior) === last(after.prior) ? 0 : last(before.prior) - last(after.prior),
            before.nameLength - after.nameLength,
            byBytes(before.name, after.name),
            byBytes(before.cardKey, after.cardKey),
            before.rowKind - after.rowKind,
            last(before.facePlace) === last(after.facePlace)
              ? 0
              : last(before.facePlace) - last(after.facePlace),
            before.rowId - after.rowId,
          ];
          expect(compared.find((each) => each !== 0)).toBeLessThan(0);
        }
      }),
      runs(300),
    );
  });
});

describe("staging", () => {
  // Every text of up to 3 characters (5 with LCB_PROOFS=full, 37,449 texts) over those
  // COPY's text format reads specially, in two columns beside each other.
  it.runIf(hasRealPostgres)(
    "stores every value as given and in its own column",
    TIMEOUT,
    async () => {
      const symbols = ["\\", "\t", "\n", "\r", "N", ".", "t", "x"];
      let last = [""];
      const texts = [""];
      for (let length = 1; length <= (full ? 5 : 3); length++) {
        last = last.flatMap((text) => symbols.map((symbol) => text + symbol));
        texts.push(...last);
      }
      const given = texts.map((text, n) => [n, text, texts[texts.length - 1 - n]!] as const);
      const columns = { place: "integer", first: "text", second: "text" };
      const tables = {
        copied: { name: "proof_copied", columns },
        inserted: { name: "proof_inserted", columns },
      };
      await database.db.withSession(async (db, stage) => {
        await createStaging(db, tables);
        await stage(tables.copied, given);
        await insertRows(db, tables.inserted, given);
        for (const { name } of Object.values(tables)) {
          const stored = await rows<{ place: number; first: string; second: string }>(
            db,
            sql`SELECT * FROM ${sql.identifier(name)} ORDER BY place`,
          );
          expect(stored).toHaveLength(given.length);
          const changed = stored.filter(
            (row, n) => row.first !== given[n]![1] || row.second !== given[n]![2],
          );
          expect(changed, name).toEqual([]);
        }
      });
    },
  );
});

describe("a search area", () => {
  const dialect = new PgDialect();
  const metresOf = (miles: number) =>
    dialect.sqlToQuery(inArea(sql`location`, { place: { lat: 0, lng: 0 }, miles })).params.at(-1);
  const miles = fc.double({ noNaN: false, noDefaultInfinity: false });

  it("reaches a finite distance above 0", () => {
    fc.assert(
      fc.property(miles, (typed) => {
        const metres = metresOf(typed) as number;
        expect(isDistance(typed)).toBe(typed > 0 && metres > 0 && metres < Infinity);
      }),
      runs(2_000),
    );
    for (const edge of [Number.MIN_VALUE, Number.MAX_VALUE / 1610])
      expect(isDistance(edge)).toBe(true);
    for (const past of [0, -0, Number.MAX_VALUE, Infinity, NaN])
      expect(isDistance(past)).toBe(false);
  });

  it("is read only from a place on earth and such a distance", () => {
    const typed = fc.oneof(
      fc.double().map(String),
      fc.constantFrom(
        "",
        " ",
        "1e309",
        "0x10",
        "-0",
        "NaN",
        "Infinity",
        "90",
        "180.0000001",
        "1,2",
      ),
    );
    fc.assert(
      fc.property(typed, typed, typed, (lat, lng, distance) => {
        const read = parseArea(`${lat},${lng}`, distance);
        if (!("area" in read)) return;
        expect(isOnEarth(read.area!.place) && isDistance(read.area!.miles)).toBe(true);
      }),
      runs(2_000),
    );
  });
});
