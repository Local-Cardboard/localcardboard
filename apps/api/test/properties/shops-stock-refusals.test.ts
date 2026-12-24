import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows, type Db } from "@/db/query";
import { loadShops } from "@/db/shops";
import { type ShopStock, type ShopStockLine, writeShopStock } from "@/db/stock";
import { errorMessage } from "@/lib/error-message";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { loadPrintings, printingId, searchLine, testShops } from "../search-fixtures";
import { runs } from "./runs";
import { quotedIfUnstorable, rolledBack, storable, storedStock } from "./shops-stock-helpers";

const SHOP = "test-downtown";
const SOURCE = "test";
const STORED_AT = Date.parse("2026-11-03T08:00:00Z");
const MINUTE = 60_000;
const printings = [
  printingId("Shock"),
  printingId("Firebolt"),
  printingId("Lightning Bolt", "m11"),
];

let database: TestDatabase;
let before: string;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [
    searchLine("Shock"),
    searchLine("Firebolt"),
    searchLine("Lightning Bolt", "m11"),
  ]);
  await writeShopStock(database.db, stockOf([lineAt(0), lineAt(1)], STORED_AT));
  before = await storedStock(database.db);
});

afterAll(() => database.close());

// A line of its own at each place: no two share a language.
const LANGUAGES = ["en", "es", "fr", "de", "it", "pt", "ja", "ko"];
const lineAt = (place: number, changes: object = {}) =>
  ({
    scryfallId: printings[place % printings.length]!,
    finish: "nonfoil",
    condition: "near_mint",
    lang: LANGUAGES[place]!,
    quantity: 1,
    shopPrice: "1.00",
    ...changes,
  }) as ShopStockLine;

function stockOf(lines: ShopStockLine[], arrivedAt: number, changes: Partial<ShopStock> = {}) {
  return { shop: SHOP, source: SOURCE, arrivedAt: new Date(arrivedAt), lines, ...changes };
}

const arrival = fc.constantFrom(STORED_AT - MINUTE, STORED_AT + MINUTE);

// The end of a refusal, which says which line it refused.
const ofLine = ({ scryfallId, finish, condition, lang }: ShopStockLine) => {
  const [printing, ...rest] = [scryfallId, finish, condition, lang].map(quotedIfUnstorable);
  return ` (${SHOP}'s stock line of printing ${printing}: ${rest.join(", ")})`;
};

// Writes a stock that must be refused, checks that it changed no row, and gives the refusal.
async function refusalOf(stock: ShopStock): Promise<string> {
  const refusal = await writeShopStock(database.db, stock).then(
    (write) => `not refused: ${write.kind}`,
    errorMessage,
  );
  expect(await storedStock(database.db)).toBe(before);
  expect(refusal).not.toMatch(/Failed query|SELECT|INSERT/);
  expect(storable(refusal), refusal).toBe(true);
  return refusal;
}

const storedPrices = (db: Db) =>
  rows<{ lang: string; price: string | null }>(
    db,
    sql`SELECT lang, shop_price::text AS price FROM stock_line WHERE source = ${SOURCE}`,
  );

// What a price comes to in cents, rounded half up, or undefined when it isn't a number.
function centsOf(price: string): bigint | undefined {
  const parts = /^\s*([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/.exec(price);
  if (!parts || !`${parts[2]}${parts[3] ?? ""}`) return undefined;
  const [, sign, whole, fraction = "", exponent = "0"] = parts;
  const shift = 2 - fraction.length + Number(exponent);
  const digits = BigInt(`${whole}${fraction}`);
  const cents =
    shift >= 0
      ? digits * 10n ** BigInt(shift)
      : (digits + 5n * 10n ** BigInt(-shift - 1)) / 10n ** BigInt(-shift);
  return sign === "-" ? -cents : cents;
}

describe("a stock line's shop price", () => {
  const digits = (maxLength: number) =>
    fc.string({ unit: fc.constantFrom(..."0001234567899"), maxLength });
  const number = fc
    .record({
      space: fc.constantFrom("", "", "", " "),
      sign: fc.constantFrom("", "", "", "", "+", "-"),
      whole: digits(10),
      fraction: fc.option(digits(5), { nil: undefined }),
      exponent: fc.option(fc.integer({ min: -4, max: 4 }), { nil: undefined, freq: 4 }),
    })
    .map(({ space, sign, whole, fraction, exponent }) =>
      [
        space,
        sign,
        whole,
        fraction === undefined ? "" : `.${fraction}`,
        exponent === undefined ? "" : `e${exponent}`,
        space,
      ].join(""),
    );
  const nearALimit = fc.constantFrom(
    ...["0", "-0", "0.00", "0.004", "0.0049999", "0.005", "0.01", "-0.01", "1e2", "1E-2", "5e-3"],
    ...["99999999.99", "99999999.994", "99999999.995", "100000000", "1e8", "1e9", "1e308"],
  );
  const notANumber = fc.constantFrom(
    ...["NaN", "nan", " NaN ", "Infinity", "-Infinity", "inf", "", " ", ".", "abc", "$1", "1,50"],
    ...["1.2.3", "--1", "1.00\0", "1.00\ud800", "\udc00"],
  );
  const notText = fc.constantFrom<unknown>(
    ...[Number.NaN, Infinity, -Infinity, 0, 1.5, true, false, undefined, {}, []],
  );
  const price = fc.oneof(number, nearALimit, notANumber, notText, fc.constant(null));

  // (#561, #583, #635) Postgres sorts NaN above every number, and JSON turns the number NaN
  // into null.
  it("is null or a text that rounds to 0.01 to 99999999.99, and is stored as that, or refuses the stock", async () => {
    await fc.assert(
      fc.asyncProperty(
        price,
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 5 }),
        arrival,
        async (shopPrice, place, others, arrivedAt) => {
          const lines = Array.from({ length: Math.max(place, others) + 1 }, (_, n) =>
            lineAt(n, n === place ? { shopPrice } : {}),
          );
          const stock = stockOf(lines, arrivedAt);
          const cents = typeof shopPrice === "string" ? centsOf(shopPrice) : undefined;
          if (shopPrice === null || (cents && cents > 0n && cents <= 99_999_999_99n)) {
            const stored = await rolledBack(database.db, async (tx) => {
              const { kind } = await writeShopStock(tx, stock);
              expect(kind).toBe(arrivedAt > STORED_AT ? "written" : "stale");
              return kind === "written" ? await storedPrices(tx) : undefined;
            });
            if (!stored) return;
            const text = cents === undefined ? null : String(cents).padStart(3, "0");
            expect(stored.find(({ lang }) => lang === LANGUAGES[place])!.price).toBe(
              text && `${text.slice(0, -2)}.${text.slice(-2)}`,
            );
            expect(stored).toHaveLength(lines.length);
          } else {
            const refusal = await refusalOf(stock);
            expect(refusal).toMatch(/^a stock line's shop price must be /);
            const shown = typeof shopPrice === "string" ? quotedIfUnstorable(shopPrice) : shopPrice;
            const end = `, not ${shown}${ofLine(lines[place]!)}`;
            expect(refusal.slice(-end.length)).toBe(end);
          }
        },
      ),
      {
        ...runs(120),
        examples: [
          ["NaN", 1, 2, STORED_AT + MINUTE],
          [Number.NaN, 1, 2, STORED_AT + MINUTE],
          ["abc", 1, 4, STORED_AT + MINUTE],
        ],
      },
    );
  });

  // (LOC-162) A price can be thousands of characters long, and a refusal is printed and logged.
  it("is shown in a refusal up to its 40th character, with its length when that cuts it", async () => {
    const character = fc.constantFrom("0", "7", "x", "é", "\u{1F0CF}", "\u{1F0CF}", "\0", "\ud83c");
    const length = fc.oneof(
      { weight: 3, arbitrary: fc.integer({ min: 38, max: 42 }) },
      fc.integer({ min: 1, max: 60 }),
      fc.integer({ min: 1_000, max: 6_000 }),
    );
    // The first letter keeps every one of them from being a number.
    const refused = fc
      .tuple(length, fc.array(character, { minLength: 1, maxLength: 60 }))
      .map(([length, some]) => [
        "x",
        ...Array.from({ length: length - 1 }, (_, n) => some[n % some.length]!),
      ]);
    await fc.assert(
      fc.asyncProperty(refused, async (characters) => {
        // Two halves that meet are one character.
        const shopPrice = characters.join("");
        const count = Array.from(shopPrice).length;
        const line = lineAt(0, { shopPrice });
        const refusal = await refusalOf(stockOf([line], STORED_AT + MINUTE));
        const from = refusal.indexOf(", not ") + ", not ".length;
        const said = refusal.slice(from, -ofLine(line).length);
        const [, shown, size] = /^(.*?)(?: \((\d+) characters\))?$/s.exec(said)!;
        const text = storable(shopPrice) ? shown! : (JSON.parse(shown!) as string);
        if (count <= 40) {
          expect([text, size]).toEqual([shopPrice, undefined]);
        } else {
          expect(Array.from(text)).toEqual([...Array.from(shopPrice).slice(0, 40), "…"]);
          expect(size).toBe(String(count));
        }
      }),
      runs(60),
    );
  });
});

describe("a stock with lines it can't take", () => {
  type Fault = { of: string; changes: object; shown: string };
  // A text with U+0000 or half of a surrogate pair at its start, middle or end.
  const unstorable = (text: string) =>
    fc
      .tuple(
        fc.constantFrom("\0", "\ud83c", "\udccf", "\udccf\ud83c"),
        fc.constantFrom(0, 1, text.length),
      )
      .map(([bad, at]) => text.slice(0, at) + bad + text.slice(at));
  const field = (name: string, of: string, values: fc.Arbitrary<string>) =>
    values.map((value): Fault => ({
      of,
      changes: { [name]: value },
      shown: quotedIfUnstorable(value),
    }));
  const id = printings[0]!;
  const valueFault = fc.oneof(
    field("shopPrice", "shop price", fc.constantFrom("abc", "0.004", "100000000", "NaN", "1\0")),
    fc.constant<Fault>({
      of: "shop price",
      changes: { shopPrice: Number.NaN },
      shown: "NaN",
    }),
    field("scryfallId", "printing", unstorable(id)),
    field(
      "finish",
      "finish",
      fc.oneof(unstorable("foil"), fc.constantFrom("gilded", "Foil", "\u{1F0CF}")),
    ),
    field(
      "condition",
      "condition",
      fc.oneof(unstorable("damaged"), fc.constantFrom("mint", "\ufffd")),
    ),
    field("lang", "language", fc.oneof(unstorable("en"), fc.constantFrom("xx", "EN"))),
    fc
      .constantFrom(1.5, -1, Number.NaN, Infinity, 2 ** 31, 2 ** 53)
      .map((quantity): Fault => ({ of: "count", changes: { quantity }, shown: `${quantity}` })),
  );
  // Read only once every line's values are good.
  const badId = field(
    "scryfallId",
    "printing",
    fc.constantFrom("", "not-a-uuid", id.slice(1), `${id}0`, `g${id.slice(1)}`, `${id} `, `{${id}`),
  );
  const unknownPrinting = fc.constant<Fault>({
    of: "printing",
    changes: { scryfallId: "00000000-0000-4000-8000-000000000000" },
    shown: "",
  });
  // Postgres takes capitals, braces and any or no hyphens between groups of four.
  const respelled = fc.constantFrom<(id: string) => string>(
    (id) => id.toUpperCase(),
    (id) => `{${id}}`,
    (id) => id.replaceAll("-", ""),
    (id) => id.replaceAll("-", "").replace(/(.{4})(?!$)/g, "$1-"),
  );
  type Place =
    | { kind: "good" }
    | { kind: "value" | "id" | "unknown"; fault: Fault }
    | { kind: "respelled"; respell: (id: string) => string }
    | { kind: "again" };
  const place: fc.Arbitrary<Place> = fc.oneof(
    { weight: 5, arbitrary: fc.constant<Place>({ kind: "good" }) },
    { weight: 1, arbitrary: respelled.map((respell): Place => ({ kind: "respelled", respell })) },
    { weight: 3, arbitrary: valueFault.map((fault): Place => ({ kind: "value", fault })) },
    { weight: 1, arbitrary: badId.map((fault): Place => ({ kind: "id", fault })) },
    { weight: 1, arbitrary: unknownPrinting.map((fault): Place => ({ kind: "unknown", fault })) },
    { weight: 1, arbitrary: fc.constant<Place>({ kind: "again" }) },
  );

  // (#583, #635, #682, LOC-162, #864)
  it("is refused for the first of them by its own copies, a bad value before a bad printing, and is stored without any", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(place, { minLength: 1, maxLength: LANGUAGES.length }),
        arrival,
        async (places, arrivedAt) => {
          const good: number[] = [];
          const lines = places.map((at, n) => {
            if (at.kind === "again" && good.length > 0) return lineAt(good[0]!, { quantity: 2 });
            if (at.kind === "good" || at.kind === "respelled" || at.kind === "again") good.push(n);
            if (at.kind === "respelled")
              return lineAt(n, { scryfallId: at.respell(lineAt(n).scryfallId) });
            return lineAt(n, "fault" in at ? at.fault.changes : {});
          });
          const first = (...kinds: Place["kind"][]) => {
            const n = places.findIndex(
              ({ kind }, n) => kinds.includes(kind) && !(kind === "again" && good.includes(n)),
            );
            return n < 0 ? undefined : n;
          };
          const stock = stockOf(lines, arrivedAt);
          const refused = first("value") ?? first("id") ?? first("unknown", "again");
          if (refused === undefined) {
            await rolledBack(database.db, async (tx) => {
              const later = arrivedAt > STORED_AT;
              expect(await writeShopStock(tx, stock)).toMatchObject(
                later ? { kind: "written", lines: lines.length } : { kind: "stale" },
              );
              if (!later) return;
              const stored = await rows<{ id: string; lang: string }>(
                tx,
                sql`SELECT scryfall_id::text AS id, lang FROM stock_line`,
              );
              expect(new Set(stored.map(({ id, lang }) => `${id} ${lang}`))).toEqual(
                new Set(lines.map((_, n) => `${lineAt(n).scryfallId} ${LANGUAGES[n]}`)),
              );
            });
            return;
          }
          const refusal = await refusalOf(stock);
          const end = ofLine(lines[refused]!);
          expect(refusal.slice(-end.length)).toBe(end);
          const at = places[refused]!;
          if ("fault" in at) {
            expect(refusal).toMatch(new RegExp(`^a stock line's ${at.fault.of} `));
            if (at.kind === "value") expect(refusal).toContain(`, not ${at.fault.shown}`);
          } else {
            expect(refusal).toContain("lists the same copies as an earlier line");
          }
        },
      ),
      runs(150),
    );
  });
});

describe("a stock's shop and source", () => {
  const character = fc.constantFrom(
    ...["a", "Z", "é", "e\u0301", "\ufffd", "\ufffd", "\u{1F0CF}"],
    ...["\0", "\ud83c", "\ud83c", "\udccf"],
  );
  const name = fc.string({ unit: character, maxLength: 4 });

  // (#635) Node sends half of a surrogate pair as U+FFFD, so "till\ud800" replaced the stock
  // of the source really named "till\ufffd".
  it("are kept code unit for code unit, or refuse the stock, with or without lines", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("shop", "source"),
        name,
        fc.boolean(),
        async (which, end, empty) => {
          const named = `till${end}`;
          const lines = empty ? [] : [lineAt(3)];
          const stock = stockOf(lines, STORED_AT + MINUTE, { [which]: named });
          await rolledBack(database.db, async (tx) => {
            // The source that this text would turn into if sent as it is.
            const sent = Buffer.from(named, "utf8").toString("utf8").replaceAll("\0", "");
            await writeShopStock(tx, stockOf([lineAt(4)], STORED_AT, { source: sent }));
            const earlier = await storedStock(tx);
            // A savepoint, as a refusal by Postgres itself would end the transaction.
            const write = await tx
              .transaction((inner) => writeShopStock(inner, stock))
              .then(({ kind }) => kind, errorMessage);
            if (!storable(named)) {
              expect(write).toMatch(
                which === "shop" ? /^a shop's slug must be text/ : /^a stock source must be text/,
              );
              expect(write).toContain(JSON.stringify(named));
              expect(await storedStock(tx)).toBe(earlier);
            } else if (which === "shop") {
              expect(write).toBe(`no shop with the slug ${named}`);
              expect(await storedStock(tx)).toBe(earlier);
            } else {
              expect(write).toBe("written");
              const [found] = await rows<{ sources: string[]; lines: string[] }>(
                tx,
                sql`SELECT (SELECT json_agg(source) FROM stock_arrival) AS sources,
                  (SELECT coalesce(json_agg(source), '[]') FROM stock_line WHERE lang = ${LANGUAGES[3]})
                    AS lines`,
              );
              expect(new Set(found!.sources)).toEqual(new Set([SOURCE, named]));
              expect(found!.lines).toEqual(empty ? [] : [named]);
            }
          });
        },
      ),
      { ...runs(50), examples: [["source", "\ud800", true]] },
    );
  });
});
