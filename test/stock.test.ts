import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Area } from "@/db/geography";
import { type Db, rows } from "@/db/query";
import { conditions, finishes } from "@/db/schema";
import { loadShops } from "@/db/shops";
import {
  cardsStock,
  cardStock,
  type ShopStock,
  type ShopStockLine,
  stockSummaryOfShown,
  writeShopStock,
} from "@/db/stock";
import { isShown } from "@/db/shown-printings";
import { errorMessage } from "@/lib/error-message";
import { scryfallLanguages } from "@/lib/scryfall/languages";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { testShop } from "./fixtures";
import {
  loadPrintings,
  markMissing,
  printingId,
  searchLine,
  searchLines,
  testShops,
  TWO_CARD_REVERSIBLE_ID,
  tulsaArea,
  twoCardReversibleLine,
} from "./search-fixtures";

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database, { leftEmpty: ["stock_line"] });
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await writes.stop();
  await database.close();
});

type LineChanges = Partial<Omit<ShopStockLine, "quantity" | "inStock">> &
  ({ quantity?: number } | { inStock: boolean });

// One Near Mint English nonfoil Shock at $1.00, a count of 1 unless the changes give a
// count or only a flag.
const shock = (changes: LineChanges = {}): ShopStockLine =>
  ({
    scryfallId: printingId("Shock"),
    finish: "nonfoil",
    condition: "near_mint",
    lang: "en",
    shopPrice: "1.00",
    ...("inStock" in changes ? {} : { quantity: 1 }),
    ...changes,
  }) as ShopStockLine;

const firebolt = (changes: LineChanges = {}): ShopStockLine =>
  shock({ scryfallId: printingId("Firebolt"), ...changes });

const arrived = new Date("2026-11-03T08:00:00Z");

// A card's key: its oracle ID, as the fixture gives it.
const cardKey = (name: string, set?: string) =>
  (JSON.parse(searchLine(name, set)) as { oracle_id: string }).oracle_id;

const write = (lines: ShopStockLine[], changes: Partial<ShopStock> = {}) =>
  writeShopStock(database.db, {
    shop: "test-downtown",
    source: "test",
    arrivedAt: arrived,
    lines,
    ...changes,
  });

interface StoredLine {
  shop: string;
  name: string;
  finish: string;
  condition: string;
  lang: string;
  quantity: number | null;
  in_stock: boolean;
  shop_price: string | null;
  source: string;
}

async function stored(): Promise<StoredLine[]> {
  return database.rows<StoredLine>(
    sql`SELECT shop.slug AS shop, card_printing.name, line.finish, line.condition, line.lang,
        line.quantity, line.in_stock, line.shop_price::text AS shop_price, line.source
      FROM stock_line AS line
      JOIN shop ON shop.id = line.shop_id
      JOIN card_printing ON card_printing.scryfall_id = line.scryfall_id
      ORDER BY shop.slug, card_printing.name, line.source, line.finish, line.condition, line.lang`,
  );
}

const summary = async () =>
  (await stored()).map((line) => `${line.shop} ${line.name} ${line.finish} ${line.source}`);

describe("a shop's stock from one source", () => {
  it("replaces that shop's earlier stock from the source, deleting a line it no longer lists", async () => {
    await write([shock(), firebolt()]);
    await write([shock({ finish: "foil" }), firebolt()]);
    expect(await summary()).toEqual([
      "test-downtown Firebolt nonfoil test",
      "test-downtown Shock foil test",
    ]);
  });

  it("leaves the shop's lines from other sources, and other shops' lines, alone", async () => {
    await write([shock()], { source: "a-file" });
    await write([shock()], { shop: "test-midtown" });
    await write([firebolt()]);
    await write([shock({ finish: "foil" })]);
    expect(await summary()).toEqual([
      "test-downtown Shock nonfoil a-file",
      "test-downtown Shock foil test",
      "test-midtown Shock nonfoil test",
    ]);
  });

  it("with no lines, deletes the shop's lines from that source", async () => {
    await write([shock(), firebolt()]);
    await write([shock()], { source: "a-file" });
    await write([]);
    expect(await summary()).toEqual(["test-downtown Shock nonfoil a-file"]);
  });

  it("takes over a line another source gave for the same copies, as the newest word on them", async () => {
    await write([shock({ quantity: 2 })], { source: "a-file" });
    await write([shock({ quantity: 5 })]);
    expect((await stored()).map((line) => [line.source, line.quantity])).toEqual([["test", 5]]);
  });

  // Two connections, so real Postgres only (Greptile on PR #188): without the shop's row
  // locked, the later write deletes nothing it can't yet see and both batches stay. The
  // first write commits only once the later one has either finished or is waiting on a
  // lock, so the test decides the same way however slowly the second connection starts.
  it.runIf(hasRealPostgres)(
    "waits for an overlapping write of the same shop and source, so the later one is the whole stock",
    { timeout: 15_000 },
    async () => {
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        const [backend] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        const pid = backend!.pid;
        let later: Promise<number> | undefined;
        await database.db.transaction(async (tx) => {
          await writeShopStock(tx, {
            shop: "test-downtown",
            source: "test",
            arrivedAt: arrived,
            lines: [shock(), firebolt()],
          });
          let settled = false;
          later = writeShopStock(drizzle({ client: other }), {
            shop: "test-downtown",
            source: "test",
            arrivedAt: arrived,
            lines: [shock({ finish: "foil" })],
          }).finally(() => {
            settled = true;
          });
          const giveUp = Date.now() + 10_000;
          for (;;) {
            if (settled) break;
            // Asked inside the open transaction: its connection is the test's only one.
            const waiting = await rows<{ pid: number }>(
              tx,
              sql`SELECT pid FROM pg_locks WHERE pid = ${pid} AND NOT granted`,
            );
            if (waiting.length > 0) break;
            if (Date.now() > giveUp) throw new Error("the later write neither finished nor waited");
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        });
        await later;
      } finally {
        await other.end();
      }
      expect(await summary()).toEqual(["test-downtown Shock foil test"]);
    },
  );
});

describe("last updated (decision 80)", () => {
  it("is the stock's arrival time on every line written, changed or not", async () => {
    await write([shock(), firebolt()], { arrivedAt: new Date("2026-11-01T08:00:00Z") });
    await write([firebolt()], {
      shop: "test-midtown",
      arrivedAt: new Date("2026-11-01T09:30:00Z"),
    });
    await write([shock(), firebolt({ quantity: 3, shopPrice: "0.75" })], {
      arrivedAt: new Date("2026-11-03T08:00:00Z"),
    });
    const lastUpdated = async (name: string) =>
      (await cardStock(database.db, cardKey(name))).map((line) => [
        line.shop.slug,
        line.lastUpdated.toISOString(),
      ]);
    expect(await lastUpdated("Firebolt")).toEqual([
      ["test-downtown", "2026-11-03T08:00:00.000Z"],
      ["test-midtown", "2026-11-01T09:30:00.000Z"],
    ]);
    expect(await lastUpdated("Shock")).toEqual([["test-downtown", "2026-11-03T08:00:00.000Z"]]);
  });
});

describe("a line's count", () => {
  it("decides whether it is in stock; a line with no count keeps the flag it was given", async () => {
    await write([
      shock({ quantity: 4 }),
      shock({ condition: "lightly_played", quantity: 0 }),
      shock({ condition: "moderately_played", inStock: true }),
      shock({ condition: "damaged", inStock: false }),
    ]);
    expect((await stored()).map((line) => [line.condition, line.quantity, line.in_stock])).toEqual([
      ["damaged", null, false],
      ["lightly_played", 0, false],
      ["moderately_played", null, true],
      ["near_mint", 4, true],
    ]);
  });

  it("always agrees with its flag: a flag given beside a count is the count's", async () => {
    await write([
      { ...shock({ quantity: 0 }), inStock: true },
      { ...shock({ finish: "foil", quantity: 2 }), inStock: false },
    ] as ShopStockLine[]);
    expect((await stored()).map((line) => [line.finish, line.quantity, line.in_stock])).toEqual([
      ["foil", 2, true],
      ["nonfoil", 0, false],
    ]);
  });
});

describe("the stock table's rules, on a write", () => {
  it("keep one line per printing, finish, condition and language", async () => {
    await write([
      shock(),
      shock({ finish: "foil" }),
      shock({ condition: "lightly_played" }),
      shock({ lang: "ja" }),
    ]);
    await write([shock()], { shop: "test-midtown" });
    expect(await stored()).toHaveLength(5);
    await expect(write([shock(), shock({ quantity: 3 })])).rejects.toThrow();
  });

  it("take each of the five conditions", async () => {
    const conditions = [
      "near_mint",
      "lightly_played",
      "moderately_played",
      "heavily_played",
      "damaged",
    ] as const;
    expect(await write(conditions.map((condition) => shock({ condition })))).toBe(5);
  });

  it.each([
    ["a finish that isn't nonfoil, foil or etched", shock({ finish: "gilded" as "foil" })],
    ["a negative count", shock({ quantity: -1 })],
    // JSON would turn these into no count at all (Greptile on #188).
    ["a count that isn't a number", shock({ quantity: Number.NaN })],
    ["an endless count", shock({ quantity: Number.POSITIVE_INFINITY })],
    ["a count that isn't whole", shock({ quantity: 1.5 })],
    ["a shop price of zero", shock({ shopPrice: "0.00" })],
    ["a negative shop price", shock({ shopPrice: "-1.00" })],
    ["a shop price that isn't a number", shock({ shopPrice: "NaN" })],
    ["an endless shop price", shock({ shopPrice: "Infinity" })],
    ["a shop price passed as the number NaN", shock({ shopPrice: Number.NaN as never })],
    ["a condition outside the five", shock({ condition: "mint" as "damaged" })],
    ["a language that isn't a Scryfall code", shock({ lang: "xx" })],
    [
      "a printing that isn't in Scryfall's file",
      shock({ scryfallId: "00000000-0000-4000-8000-000000000000" }),
    ],
  ])("refuse %s, and the shop's earlier stock stays", async (_, line) => {
    await write([firebolt()]);
    await expect(write([shock({ finish: "foil" }), line])).rejects.toThrow();
    expect(await summary()).toEqual(["test-downtown Firebolt nonfoil test"]);
  });

  async function refusal(
    lines: ShopStockLine[],
    changes: Partial<ShopStock> = {},
  ): Promise<string> {
    try {
      await write(lines, changes);
    } catch (error) {
      return errorMessage(error);
    }
    throw new Error("the write was not refused");
  }

  const playedShock = `test-downtown's stock line of printing ${printingId("Shock")}: nonfoil, lightly_played, en`;

  it.each([
    "NaN",
    "0.00",
    "-1.00",
    "Infinity",
    "abc",
    "123456789",
    "0.004",
    "99999999.995",
    "1.00\u{1F600}",
  ])("name the stock line and the value of a shop price of %s they refuse", async (shopPrice) => {
    const lines = [shock({ finish: "foil" }), shock({ condition: "lightly_played", shopPrice })];
    expect(await refusal(lines)).toBe(
      "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
        `to the cent, not ${shopPrice} (${playedShock})`,
    );
  });

  it.each([
    ["a NUL inside", "12\u00003", String.raw`"12\u00003"`],
    ["a NUL at its end", "1.00\u0000", String.raw`"1.00\u0000"`],
    ["an unpaired high surrogate", "\ud800", String.raw`"\ud800"`],
    ["an unpaired low surrogate", "1.00\udc00", String.raw`"1.00\udc00"`],
  ])(
    "name the stock line and the value, quoted, of a shop price with %s",
    async (_, shopPrice, shown) => {
      const lines = [shock({ finish: "foil" }), shock({ condition: "lightly_played", shopPrice })];
      expect(await refusal(lines)).toBe(
        "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
          `to the cent, not ${shown} (${playedShock})`,
      );
    },
  );

  it.each([
    ["a later shop price with a NUL", { shopPrice: "1.00\u0000" }],
    ["a later shop price that isn't text", { shopPrice: Number.NaN as never }],
    ["a later count that isn't whole", { quantity: 1.5 }],
    ["a later printing with a NUL", { scryfallId: "\u0000" }],
  ])(
    "name the first refused stock line in the stock's order, a shop price refused before %s",
    async (_, later) => {
      const lines = [
        shock({ finish: "foil" }),
        shock({ condition: "lightly_played", shopPrice: "abc" }),
        shock({ condition: "damaged", ...later }),
      ];
      expect(await refusal(lines)).toBe(
        "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
          `to the cent, not abc (${playedShock})`,
      );
    },
  );

  it.each([
    ["it refuses", "1".repeat(5000), `${"1".repeat(40)}… (5000 characters)`],
    ["has a NUL in", `${"1".repeat(5000)}\u0000`, `"${"1".repeat(40)}…" (5001 characters)`],
    [
      "has a surrogate pair across its cut in",
      `${"1".repeat(39)}\u{1F600}${"1".repeat(5000)}\u0000`,
      `"${"1".repeat(39)}\u{1F600}…" (5041 characters)`,
    ],
  ])("show the first 40 characters of a very long shop price %s", async (_, shopPrice, shown) => {
    const lines = [shock({ condition: "lightly_played", shopPrice })];
    expect(await refusal(lines)).toBe(
      "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
        `to the cent, not ${shown} (${playedShock})`,
    );
  });

  it("take a shop price from 0.01 to 99999999.99 once rounded to the cent", async () => {
    await write([
      shock({ shopPrice: "0.005" }),
      shock({ condition: "lightly_played", shopPrice: "0.01" }),
      shock({ condition: "damaged", shopPrice: "99999999.99" }),
    ]);
    expect((await stored()).map((line) => [line.condition, line.shop_price])).toEqual([
      ["damaged", "99999999.99"],
      ["lightly_played", "0.01"],
      ["near_mint", "0.01"],
    ]);
  });

  it("name the stock line and the value of a shop price that isn't text or a count that isn't whole", async () => {
    const lightlyPlayed = (changes: LineChanges) =>
      shock({ condition: "lightly_played", ...changes });
    expect(await refusal([lightlyPlayed({ shopPrice: Number.NaN as never })])).toBe(
      `a stock line's shop price must be text, not NaN (${playedShock})`,
    );
    expect(await refusal([lightlyPlayed({ quantity: 1.5 })])).toBe(
      `a stock line's count must be a whole number, not 1.5 (${playedShock})`,
    );
  });

  it("refuse a shop that isn't stored", async () => {
    await expect(write([shock()], { shop: "no-such-shop" })).rejects.toThrow(/no-such-shop/);
  });

  const unstorable = [
    ["U+0000", "\u0000", String.raw`\u0000`],
    ["an unpaired high surrogate", "\ud800", String.raw`\ud800`],
    ["an unpaired low surrogate", "\udc00", String.raw`\udc00`],
  ] as const;

  const lineTexts = [
    ["printing", "scryfallId"],
    ["finish", "finish"],
    ["condition", "condition"],
    ["language", "lang"],
  ] as const;

  it.each(
    lineTexts.flatMap(([name, field]) =>
      unstorable.map(
        ([kind, character, escaped]) => [name, kind, field, character, escaped] as const,
      ),
    ),
  )(
    "name the stock line and the value, quoted, of a %s with %s, and the shop's earlier stock stays",
    async (name, _, field, character, escaped) => {
      await write([firebolt()]);
      const played = shock({ condition: "lightly_played" });
      const quoted = `"${played[field]}${escaped}"`;
      const shown = { ...played, [field]: quoted };
      const lines = [
        shock({ finish: "foil" }),
        { ...played, [field]: `${played[field]}${character}` },
      ];
      expect(await refusal(lines)).toBe(
        `a stock line's ${name} must be text without U+0000 or an unpaired surrogate, not ` +
          `${quoted} (test-downtown's stock line of printing ${shown.scryfallId}: ` +
          `${shown.finish}, ${shown.condition}, ${shown.lang})`,
      );
      expect(await summary()).toEqual(["test-downtown Firebolt nonfoil test"]);
    },
  );

  const stockTexts = [
    ["a shop's slug", "shop", "test-downtown"],
    ["a stock source", "source", "test"],
  ] as const;

  it.each(
    stockTexts.flatMap(([name, field, text]) =>
      unstorable.map(
        ([kind, character, escaped]) =>
          [name, kind, field, `${text}${character}`, `"${text}${escaped}"`] as const,
      ),
    ),
  )(
    "refuse %s with %s, quoted, writing and deleting nothing, with lines or with none",
    async (name, _, field, text, quoted) => {
      await write([firebolt()]);
      // Half of a surrogate pair sent as text arrives as U+FFFD: a source with one would
      // replace this source's stock.
      await write([shock()], { source: "test\u{FFFD}" });
      for (const lines of [[], [shock({ finish: "foil" })]]) {
        expect(await refusal(lines, { [field]: text })).toBe(
          `${name} must be text without U+0000 or an unpaired surrogate, not ${quoted}`,
        );
      }
      expect(await summary()).toEqual([
        "test-downtown Firebolt nonfoil test",
        "test-downtown Shock nonfoil test\u{FFFD}",
      ]);
    },
  );

  it("write a source with a surrogate pair intact, and look up a shop's slug with one", async () => {
    expect(await write([shock()], { source: "test\u{1F600}" })).toBe(1);
    expect((await stored()).map((line) => line.source)).toEqual(["test\u{1F600}"]);
    expect(await refusal([shock()], { shop: "test-downtown\u{1F600}" })).toBe(
      "no shop with the slug test-downtown\u{1F600}",
    );
  });
});

describe("a card's stock, for its page", () => {
  it("gives each of its lines with every field and its shop", async () => {
    await write([
      shock({ condition: "lightly_played", quantity: 3, shopPrice: "0.80" }),
      shock({ finish: "foil", inStock: true, shopPrice: null }),
      firebolt(),
    ]);
    expect(await cardStock(database.db, cardKey("Shock"))).toEqual([
      {
        scryfallId: printingId("Shock"),
        finish: "nonfoil",
        condition: "lightly_played",
        lang: "en",
        quantity: 3,
        shopPrice: "0.80",
        lastUpdated: arrived,
        shop: { slug: "test-downtown", name: "Test Downtown Games" },
      },
      {
        scryfallId: printingId("Shock"),
        finish: "foil",
        condition: "near_mint",
        lang: "en",
        quantity: null,
        shopPrice: null,
        lastUpdated: arrived,
        shop: { slug: "test-downtown", name: "Test Downtown Games" },
      },
    ]);
  });
});

describe("a card's stock, nearest first", () => {
  it("comes by shop, nearest first with each shop's distance in an area, else by slug", async () => {
    for (const shop of ["test-oklahoma-city", "test-midtown", "test-downtown"]) {
      await write([shock(), firebolt()], { shop });
    }
    const shops = async (area?: Area) =>
      (await cardStock(database.db, cardKey("Shock"), { area })).map((line) => line.shop);
    expect(await shops()).toEqual([
      { slug: "test-downtown", name: "Test Downtown Games" },
      { slug: "test-midtown", name: "Test Midtown Cards" },
      { slug: "test-oklahoma-city", name: "Test OKC Collectibles" },
    ]);
    const near = await shops({ ...tulsaArea, miles: 300 });
    expect(near.map((shop) => shop.slug)).toEqual([
      "test-downtown",
      "test-midtown",
      "test-oklahoma-city",
    ]);
    expect(near.map((shop) => shop.distanceMiles)).toEqual([
      expect.closeTo(0.7, 1),
      expect.closeTo(5.5, 1),
      expect.closeTo(98, -1),
    ]);
  });

  it("finds a reversible card whose sides are different cards by its printing's ID (decision 47)", async () => {
    await loadPrintings(database, [twoCardReversibleLine()]);
    await write([shock({ scryfallId: TWO_CARD_REVERSIBLE_ID }), shock()]);
    const lines = await cardStock(database.db, TWO_CARD_REVERSIBLE_ID);
    expect(lines.map((line) => line.scryfallId)).toEqual([TWO_CARD_REVERSIBLE_ID]);
  });
});

describe("a set of cards' stock, for checking a deck", () => {
  const keys = [cardKey("Shock"), cardKey("Lightning Bolt", "m11")];

  it("gives each line's shop, card, printing and copies, its shop price in cents", async () => {
    await write([
      shock({ condition: "lightly_played", quantity: 3, shopPrice: "0.80" }),
      shock({ finish: "foil", inStock: true, shopPrice: null }),
      firebolt(),
    ]);
    await write([shock({ shopPrice: "99999999.99" })], { shop: "test-midtown" });
    const shockLine = {
      cardKey: cardKey("Shock"),
      scryfallId: printingId("Shock"),
      setCode: "m21",
      collectorNumber: "159",
      lang: "en",
    };
    expect(await cardsStock(database.db, keys)).toEqual({
      copies: [
        {
          ...shockLine,
          shop: "test-downtown",
          finish: "nonfoil",
          condition: "lightly_played",
          quantity: 3,
          shopPriceCents: 80,
        },
        {
          ...shockLine,
          shop: "test-downtown",
          finish: "foil",
          condition: "near_mint",
          quantity: null,
          shopPriceCents: null,
        },
        {
          ...shockLine,
          shop: "test-midtown",
          finish: "nonfoil",
          condition: "near_mint",
          quantity: 1,
          shopPriceCents: 9_999_999_999,
        },
      ],
      firstShopLeftOut: null,
    });
  });

  it("past its most lines, leaves out the shop it stopped in and those after, whole", async () => {
    const bolt = shock({ scryfallId: printingId("Lightning Bolt", "m11") });
    for (const shop of ["test-downtown", "test-midtown", "test-oklahoma-city"]) {
      await write([shock(), bolt], { shop });
    }
    const shopsRead = async (most: number) => {
      const { copies, firstShopLeftOut } = await cardsStock(database.db, keys, { most });
      return {
        shops: [...new Set(copies.map((line) => line.shop))],
        lines: copies.length,
        firstShopLeftOut,
      };
    };
    expect(await shopsRead(6)).toEqual({
      shops: ["test-downtown", "test-midtown", "test-oklahoma-city"],
      lines: 6,
      firstShopLeftOut: null,
    });
    expect(await shopsRead(5)).toEqual({
      shops: ["test-downtown", "test-midtown"],
      lines: 4,
      firstShopLeftOut: "test-oklahoma-city",
    });
    expect(await shopsRead(4)).toEqual({
      shops: ["test-downtown", "test-midtown"],
      lines: 4,
      firstShopLeftOut: "test-oklahoma-city",
    });
    expect(await shopsRead(1)).toEqual({ shops: [], lines: 0, firstShopLeftOut: "test-downtown" });
  });

  it("reads the shops nearest first with a search area, farthest left out first", async () => {
    for (const shop of ["test-oklahoma-city", "test-midtown", "test-downtown"]) {
      await write([shock()], { shop });
    }
    const area = { ...tulsaArea, miles: 300 };
    const { copies } = await cardsStock(database.db, keys, { area, most: 2 });
    expect(copies.map((line) => line.shop)).toEqual(["test-downtown", "test-midtown"]);
  });

  it("reads nothing for no cards", async () => {
    await write([shock()]);
    expect(await cardsStock(database.db, [])).toEqual({ copies: [], firstShopLeftOut: null });
  });

  it("finds a reversible card whose sides are different cards by its printing's ID (decision 47)", async () => {
    await loadPrintings(database, [twoCardReversibleLine()]);
    await write([shock({ scryfallId: TWO_CARD_REVERSIBLE_ID }), firebolt()]);
    const { copies } = await cardsStock(database.db, [TWO_CARD_REVERSIBLE_ID]);
    expect(copies.map((line) => [line.cardKey, line.scryfallId])).toEqual([
      [TWO_CARD_REVERSIBLE_ID, TWO_CARD_REVERSIBLE_ID],
    ]);
  });
});

// The stock lines each read counts, as "shop name set finish", for the cards these
// tests stock.
const STOCKED: [string, string?][] = [["Shock"], ["Lightning Bolt", "m11"], ["Invoke Prejudice"]];
const setOf = new Map(
  searchLines.map((line) => {
    const { id, set } = JSON.parse(line) as { id: string; set: string };
    return [id, set];
  }),
);
const reads: [string, (area?: Area) => Promise<string[]>][] = [
  [
    "search's summary, joined to shown printings",
    async (area) =>
      (
        await database.rows<{ line: string }>(
          sql`SELECT concat_ws(' ', shop.slug, card_printing.name, card_printing.set_code,
              summary.finish) AS line
            FROM ${stockSummaryOfShown({ area })} AS summary
            JOIN shop ON shop.id = summary.shop_id
            JOIN card_printing ON card_printing.scryfall_id = summary.scryfall_id
            WHERE ${isShown}`,
        )
      )
        .map(({ line }) => line)
        .sort(),
  ],
  [
    "a set of cards' stock",
    async (area) => {
      const names = new Map(STOCKED.map(([name, set]) => [cardKey(name, set), name]));
      const { copies } = await cardsStock(database.db, [...names.keys()], { area });
      return copies
        .map((line) => `${line.shop} ${names.get(line.cardKey)} ${line.setCode} ${line.finish}`)
        .sort();
    },
  ],
  [
    "a card's stock",
    async (area) => {
      const lines = [];
      for (const [name, set] of STOCKED) {
        for (const line of await cardStock(database.db, cardKey(name, set), { area })) {
          lines.push(`${line.shop.slug} ${name} ${setOf.get(line.scryfallId)} ${line.finish}`);
        }
      }
      return lines.sort();
    },
  ],
];

describe.each(reads)("the stock lines that count, in %s", (_, read) => {
  it("are in stock, at a listed shop, on a shown printing (decisions 49, 60 and 77)", async () => {
    const bolt = (set: string, changes: LineChanges = {}) =>
      shock({ scryfallId: printingId("Lightning Bolt", set), ...changes });
    await write([
      shock(),
      shock({ finish: "foil", quantity: 0 }),
      shock({ condition: "damaged", inStock: false }),
      bolt("m11"),
      // Missing.
      bolt("lea"),
      // A content warning.
      shock({ scryfallId: printingId("Invoke Prejudice") }),
    ]);
    await write([shock(), bolt("m11")], { shop: "test-unlisted" });
    await write([shock({ inStock: true })], { shop: "test-oklahoma-city" });
    await markMissing(database, [printingId("Lightning Bolt", "lea")]);
    expect(await read()).toEqual([
      "test-downtown Lightning Bolt m11 nonfoil",
      "test-downtown Shock m21 nonfoil",
      "test-oklahoma-city Shock m21 nonfoil",
    ]);
  });

  it("with a search area, are only those at shops inside it (decision 74)", async () => {
    for (const shop of ["test-downtown", "test-midtown", "test-oklahoma-city", "test-unlisted"]) {
      await write([shock()], { shop });
    }
    expect(await read(tulsaArea)).toEqual([
      "test-downtown Shock m21 nonfoil",
      "test-midtown Shock m21 nonfoil",
    ]);
  });
});

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  Plans?: PlanNode[];
}

// How a plan reads the stock table: each of its scans of it, as its kind and the index it
// uses.
function stockScans(node: PlanNode): string[] {
  const own =
    node["Relation Name"] === "stock_line"
      ? [[node["Node Type"], node["Index Name"]].filter(Boolean).join(" using ")]
      : [];
  return [...own, ...(node.Plans ?? []).flatMap(stockScans)];
}

// How Postgres plans to read the stock table for `read`: each statement it sends runs
// under EXPLAIN first.
async function stockReadPlan(read: (db: Db) => Promise<unknown>): Promise<string[]> {
  const scans: string[] = [];
  const explaining = new Proxy(database.db, {
    get(target, key, receiver) {
      if (key !== "execute") return Reflect.get(target, key, receiver);
      return async (query: SQL) => {
        const explain = sql`EXPLAIN (FORMAT JSON) ${query}`;
        const [result] = await rows<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(target, explain);
        const [{ Plan }] = result!["QUERY PLAN"];
        scans.push(...stockScans(Plan));
        return target.execute(query);
      };
    },
  });
  await read(explaining);
  return scans;
}

// A search area only drops the lines at shops outside it: Postgres reads the stock the
// same way with one as without. It judges an area to hold one shop however many it holds,
// so a read that joins the area's shops to the stock in one go starts from them and looks
// at every line they hold to find one card's few (LOC-60, decision 134).
describe("a search area's shops full of other cards' stock", () => {
  // A card with many printings, as Plains has 833 (Nov 25, 2026), three of them stocked.
  const printings = Array.from({ length: 600 }, (_, place) => {
    const id = `00000000-0000-4000-8000-${String(place).padStart(12, "0")}`;
    return { ...JSON.parse(searchLine("Shock")), id, collector_number: `${1000 + place}` };
  });
  // 16 shops in the area, as the development database has, each with lines of other cards.
  const shops = Array.from({ length: 16 }, (_, place) => testShop(`test-area-${place}`));
  const otherLines = searchLines
    .map((line) => (JSON.parse(line) as { id: string }).id)
    .filter((id) => id !== printingId("Shock"))
    .flatMap((scryfallId) =>
      finishes.flatMap((finish) =>
        conditions.flatMap((condition) =>
          scryfallLanguages
            .slice(0, 2)
            .map((lang) => shock({ scryfallId, finish, condition, lang })),
        ),
      ),
    );
  const cardLines = printings.slice(0, 3).map(({ id }) => shock({ scryfallId: id }));

  it(
    "reads the stock for a card the same way with the area as without",
    { timeout: 30_000 },
    async () => {
      await loadShops(database.db, [...testShops, ...shops]);
      await loadPrintings(
        database,
        printings.map((printing) => JSON.stringify(printing)),
      );
      for (const { slug } of shops) await write([...otherLines, ...cardLines], { shop: slug });
      await database.rows(sql`ANALYZE stock_line, card_printing`);
      const key = cardKey("Shock");
      const reads: [string, (area?: Area) => (db: Db) => Promise<unknown>][] = [
        ["cardsStock", (area) => (db) => cardsStock(db, [key], { area })],
        ["cardStock", (area) => (db) => cardStock(db, key, { area })],
      ];
      for (const [name, read] of reads) {
        const near = await stockReadPlan(read(tulsaArea));
        const anywhere = await stockReadPlan(read());
        expect({ name, near }).toEqual({ name, near: anywhere });
      }
    },
  );
});
