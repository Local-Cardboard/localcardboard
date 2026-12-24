import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { search } from "@/db/search/engine";
import type { Db } from "@/db/query";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { findWrittenCards, writtenCards, type WrittenCard } from "@/db/written-cards";
import { checkDeck } from "@/lib/deck/check";
import { deckListShape, type DeckEntry, type DeckList } from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import { testShop } from "../fixtures";
import {
  extrasLines,
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
} from "../search-fixtures";
import { TIME_TO_SHRINK } from "./deck-clock";
import { runs } from "./runs";

vi.setConfig({ testTimeout: TIME_TO_SHRINK });

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  // As the site sets it: compiling these statements can take longer than running them.
  await database.rows(sql`SET jit = off`);
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [...searchLines, ...extrasLines]);
  await loadStock(database, [
    { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 3 },
  ]);
});

afterAll(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await database.close();
});

const deckOf = (entries: DeckEntry[]): DeckList => ({
  source: { kind: "paste" },
  entries,
  leftOut: [],
});
const shocks = deckOf([
  { section: "main", quantity: 4, name: "Shock", scryfallId: printingId("Shock") },
]);

// The database as a check reaches it, with work of the test's own around each statement.
interface Around {
  before?: () => Promise<void>;
  after?: (result: unknown) => unknown;
}
function around(db: Db, { before, after }: Around): Db {
  const wrap = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(on, key) {
        const own = Reflect.get(on, key, on) as unknown;
        if (typeof own !== "function") return own;
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>, config?: object) =>
            (own as Db["transaction"]).call(on as unknown as Db, (tx) => work(wrap(tx)), config);
        }
        if (key === "execute") {
          return async (...args: unknown[]) => {
            await before?.();
            const result: unknown = await own.apply(on, args);
            return after ? after(result) : result;
          };
        }
        return (...args: unknown[]) => {
          const made: unknown = own.apply(on, args);
          return typeof made === "object" && made !== null ? wrap(made) : made;
        };
      },
    });
  return wrap(db);
}

describe.runIf(hasRealPostgres)("a deck check while shops and their stock change", () => {
  let other: Sql;
  beforeAll(() => {
    other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(() => other.end());

  // One commit: a shop, listed or not, with this many of the deck's card.
  const commit = fc.record({
    shop: fc.constantFrom("test-new-one", "test-new-two"),
    listed: fc.constantFrom(true, true, true, false),
    copies: fc.constantFrom(0, 1, 2, 4),
  });
  const SHOPS = ["test-new-one", "test-new-two"] as const;
  type Commit = typeof commit extends fc.Arbitrary<infer T> ? T : never;
  let arrival = Date.now();
  const make = (db: Db, { shop, listed, copies }: Commit) =>
    db.transaction(async (tx) => {
      await loadShops(tx, [testShop(shop, { listed })]);
      await writeShopStock(tx, {
        shop,
        source: "test",
        arrivedAt: new Date(++arrival),
        lines: [
          {
            scryfallId: printingId("Shock"),
            finish: "nonfoil",
            condition: "near_mint",
            lang: "en",
            quantity: copies,
            shopPrice: "1.00",
          },
        ],
      });
    });

  it("answers as the database stood after a whole number of their commits (#788)", async () => {
    const db = drizzle({ client: other });
    let during = 0;
    const LISTED = { shop: "test-new-one", listed: true, copies: 2 } as const;
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(fc.boolean(), fc.boolean()),
        // Each later commit lands before the check's statement with this number.
        fc.array(fc.record({ before: fc.constantFrom(0, 1, 2, 3, 3), commit }), {
          minLength: 1,
          maxLength: 2,
        }),
        fc.constantFrom("any" as const, "exact" as const),
        async (listed, later, mode) => {
          for (const [n, shop] of SHOPS.entries())
            await make(db, { shop, listed: listed[n]!, copies: 2 });
          const states = [await checkDeck(db, shocks, { mode })];
          let statement = 0;
          const racing = await checkDeck(
            around(database.db, {
              async before() {
                for (const each of later.filter(({ before }) => before === statement)) {
                  await make(db, each.commit);
                  states.push(await checkDeck(db, shocks, { mode }));
                  if (statement > 0) during++;
                }
                statement++;
              },
            }),
            shocks,
            { mode },
          );
          expect(states).toContainEqual(racing);
        },
      ),
      {
        ...runs(15),
        examples: [
          // Between the check's own statements.
          [[false, false], [{ before: 1, commit: LISTED }], "any"],
          // Where the check once read its shops apart from its stock.
          [[false, false], [{ before: 3, commit: LISTED }], "any"],
        ],
      },
    );
    expect(during).toBeGreaterThan(0);
  });
});

describe("a deck check's time limit", () => {
  it("counts reading the answer and ranking the shops as well as the database's time (#788)", async () => {
    const limits = fc.integer({ min: 2_000, max: 10_000 }).chain((limit) => {
      const time = fc.oneof(
        fc.integer({ min: 0, max: 2 * limit }),
        fc.constantFrom(0, 1, limit - 1, limit, limit + 1),
      );
      return fc.record({
        limit: fc.constant(limit),
        read: time,
        rank: fc.oneof(time, fc.constant(null)),
      });
    });
    let late = 0;
    await fc.assert(
      fc.asyncProperty(limits, async ({ limit, read, rank }) => {
        // Null: exactly what is left after the read.
        const ranking = rank ?? Math.max(0, limit - read);
        let clock = 1_000;
        const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
        try {
          const slow = around(database.db, {
            after(result) {
              const [row] = Array.isArray(result) ? (result as { stock?: string }[]) : [];
              const stock = row?.stock;
              if (typeof stock !== "string") return result;
              clock += read;
              // Taking the text is the first step after the read, before the ranking.
              const taken = { toString: () => ((clock += ranking), stock) };
              return [{ ...row, stock: taken }];
            },
          });
          const { ok } = await checkDeck(slow, shocks, { timeLimitMs: limit });
          if (read < limit && read + ranking >= limit) late++;
          expect(ok).toBe(read + ranking < limit);
        } finally {
          now.mockRestore();
        }
      }),
      runs(60),
    );
    expect(late).toBeGreaterThan(2);
  });
});

describe("a search area", () => {
  it("off the earth or of no size is refused by a check and a search before any database call", async () => {
    const past = (edge: number) => [
      edge,
      -edge,
      edge * (1 + Number.EPSILON),
      -edge * (1 + Number.EPSILON),
    ];
    const degrees = (edge: number) =>
      fc.oneof(
        { weight: 4, arbitrary: fc.double({ min: -edge, max: edge, noNaN: true }) },
        { weight: 2, arbitrary: fc.constantFrom(...past(edge), 0, -0, NaN, Infinity, -Infinity) },
        { weight: 1, arbitrary: fc.double() },
      );
    const miles = fc.oneof(
      { weight: 4, arbitrary: fc.double({ min: 0, max: 1e6, minExcluded: true, noNaN: true }) },
      {
        weight: 2,
        arbitrary: fc.constantFrom(
          ...[0, -0, -1, Number.MIN_VALUE, NaN, Infinity],
          // The most miles with a number of metres, and more.
          ...[Number.MAX_VALUE / 1609.344, Number.MAX_VALUE / 1609, Number.MAX_VALUE],
        ),
      },
      { weight: 1, arbitrary: fc.double() },
    );
    const seen = { refused: 0, asked: 0 };
    await fc.assert(
      fc.asyncProperty(degrees(90), degrees(180), miles, async (lat, lng, miles) => {
        const area = { place: { lat, lng }, miles };
        const possible =
          lat >= -90 &&
          lat <= 90 &&
          lng >= -180 &&
          lng <= 180 &&
          miles > 0 &&
          miles * 1609.344 < Infinity;
        for (const ask of [
          (db: Db) => checkDeck(db, shocks, { area }),
          (db: Db) => search(db, { text: "shock", area }),
        ]) {
          const reached = new Error("reached the database");
          const touched = () => Promise.reject(reached);
          const refusal = await ask({
            transaction: touched,
            execute: touched,
          } as unknown as Db).then(
            () => "answered",
            (error: unknown) => error,
          );
          if (possible) expect(refusal).toBe(reached);
          else expect(refusal).toBeInstanceOf(RangeError);
          seen[possible ? "asked" : "refused"]++;
        }
      }),
      runs(300),
    );
    expect(seen.refused).toBeGreaterThan(20);
    expect(seen.asked).toBeGreaterThan(20);
  });
});

describe("a deck list's text", () => {
  it("is accepted only when Postgres can store what the lookup sends (#794)", async () => {
    const piece = fc.oneof(
      { weight: 6, arbitrary: fc.constantFrom("Shock", "a", "1", " ", "é", "★", "\u{1d7d9}") },
      { weight: 1, arbitrary: fc.constantFrom("\ud800", "\udbff", "\udc00", "\udfff", "\0") },
    );
    const text = fc.array(piece, { minLength: 1, maxLength: 5 }).map((parts) => parts.join(""));
    const entry: fc.Arbitrary<DeckEntry> = fc.record(
      {
        section: fc.constant("main" as const),
        quantity: fc.constant(1),
        name: text,
        setCode: text,
        collectorNumber: text,
      },
      { requiredKeys: ["section", "quantity", "name"] },
    );
    const seen = { accepted: 0, refused: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(entry, { minLength: 1, maxLength: 3 }), async (entries) => {
        const sent = entries.flatMap(({ name, setCode, collectorNumber }) => [
          name,
          setCode ?? "",
          collectorNumber ?? "",
        ]);
        // Half of a surrogate pair doesn't survive UTF-8.
        const storable = sent.every(
          (value) => Buffer.from(value).toString() === value && !value.includes("\0"),
        );
        const named = entries.every(({ name }) => name.trim() !== "");
        const deck = deckListShape.safeParse(deckOf(entries));
        expect(deck.success).toBe(storable && named);
        seen[deck.success ? "accepted" : "refused"]++;

        // The same text as a pasted list, whose lines left out are never looked up.
        const pasted = readPastedDeck(
          entries
            .map(
              ({ name, setCode, collectorNumber }) =>
                `1 ${name} ${setCode ? `(${setCode})` : ""} ${collectorNumber ?? ""}`,
            )
            .join("\n"),
        );
        const accepted = [
          ...(deck.success ? deck.data.entries : []),
          ...(pasted.ok ? pasted.deck.entries : []),
        ];
        expect(await findWrittenCards(database.db, accepted)).toHaveLength(accepted.length);
      }),
      {
        ...runs(120),
        examples: [
          [
            [
              {
                section: "main",
                quantity: 1,
                name: "Shock",
                setCode: "m21",
                collectorNumber: "\ud800",
              },
            ],
          ],
        ],
      },
    );
    expect(seen.accepted).toBeGreaterThan(1);
    expect(seen.refused).toBeGreaterThan(1);
  });
});

describe("a deck list's repeated lines", () => {
  // The lookups a list sends, one row for each.
  const lookupsSent = (entries: DeckEntry[]) => {
    const { params } = new PgDialect().sqlToQuery(writtenCards(entries));
    const sent = params.filter((param) => typeof param === "string" && param.startsWith("["));
    expect(sent).toHaveLength(1);
    return JSON.parse(sent[0] as string) as unknown[];
  };

  it("are looked up once, and each gets the answer it has alone (#948)", async () => {
    const written = fc.record(
      {
        section: fc.constantFrom("main" as const, "sideboard" as const, "schemes" as const),
        quantity: fc.integer({ min: 1, max: 4 }),
        name: fc.constantFrom("Shock", "Lightning Bolt", "All in Good Time", "Not A Card"),
        setCode: fc.constantFrom("m21", "M11", "lea"),
        collectorNumber: fc.constantFrom("159", "149"),
        finish: fc.constantFrom("foil" as const, "nonfoil" as const),
      },
      { requiredKeys: ["section", "quantity", "name"] },
    );
    const answers = new Map<string, WrittenCard>();
    await fc.assert(
      fc.asyncProperty(
        fc.array(written, { minLength: 1, maxLength: 6 }),
        fc.array(fc.nat({ max: 5 }), { minLength: 1, maxLength: 1_000, size: "max" }),
        async (lines, picks) => {
          const entries = picks.map((pick) => lines[pick % lines.length]!);
          // Only the extras boards change how a card is looked up, and no quantity or finish.
          const keyOf = ({ section, name, setCode, collectorNumber }: DeckEntry) =>
            JSON.stringify([section === "schemes", name, setCode, collectorNumber]);
          const different = new Map(entries.map((entry) => [keyOf(entry), entry]));
          expect(lookupsSent(entries)).toHaveLength(different.size);
          for (const [key, entry] of different) {
            if (!answers.has(key))
              answers.set(key, (await findWrittenCards(database.db, [entry]))[0]!);
          }
          expect(await findWrittenCards(database.db, entries)).toEqual(
            entries.map((entry) => answers.get(keyOf(entry))),
          );
        },
      ),
      runs(12),
    );
  });
});
