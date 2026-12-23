import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import type { Db } from "@/db/query";
import { conditions, finishes } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { cardsStock, type ShopStockLine, writeShopStock } from "@/db/stock";
import type { CardResponse } from "@/lib/contract";
import { moneyFromCents } from "@/lib/money";
import { resetScryfall, resetShops } from "../db";
import { withTestDatabase } from "../import-helpers";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings, testShops } from "../search-fixtures";

// Claim: a price has one spelling. Postgres's text, the text made from whole cents and the
// text a price check accepts are the same, so a price check compares amounts by comparing
// text, and a deck's prices in cents lose nothing.
// Stands for moneyFromCents (src/lib/money.ts), cardsStockJson (src/db/stock.ts), readQuote
// (src/db/card-endpoint.ts) and the numeric(10, 2) column stock_line.shop_price.
// Bounds: each test names its own. LCB_PROOFS=full widens them (about ten seconds). The sums
// behind them are proved for every price in
// .agents/skills/verify-invariants/smt/shops-stock.py.

const database = withTestDatabase();
const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };
const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";
const shop = "test-downtown";
// The most a stored price can be, in cents.
const MOST = 9_999_999_999;

// Every price a digit away from one with more or fewer digits, and the ends.
const edges = [
  ...new Set(
    Array.from({ length: 11 }, (_, digits) => 10 ** digits).flatMap((power) =>
      [-101, -100, -99, -11, -10, -9, -2, -1, 0, 1, 9, 10, 11, 99, 100, 101].flatMap((near) =>
        [1, 5].map((times) => power * times + near),
      ),
    ),
  ),
].filter((cents) => cents >= 1 && cents <= MOST);

describe("a price", () => {
  it("is the same text from Postgres and from its cents", TIMEOUT, async () => {
    // Every price up to $200 (up to $100,000 in full) and near every change of length.
    const most = full ? 10_000_000 : 20_000;
    const texts = (which: ReturnType<typeof sql>) =>
      database.rows<{ texts: string }>(sql`SELECT string_agg(
          (cents::numeric / 100)::numeric(10, 2)::text, ' ' ORDER BY cents) AS texts
        FROM ${which} AS prices (cents)`);
    let same = 0;
    const batch = Math.min(most, 100_000);
    for (let from = 1; from <= most; from += batch) {
      const to = from + batch - 1;
      const [found] = await texts(sql`generate_series(${from}::int, ${to}::int)`);
      const wrong = found!.texts
        .split(" ")
        .findIndex((text, i) => text !== moneyFromCents(from + i));
      expect(wrong).toBe(-1);
      same += batch;
    }
    const sorted = edges.toSorted((a, b) => a - b);
    const [found] = await texts(sql`unnest(${`{${sorted.join(",")}}`}::text::bigint[])`);
    expect(found!.texts.split(" ")).toEqual(sorted.map((cents) => moneyFromCents(cents)));
    expect(same).toBe(most);
  });

  it("comes back as its own text and its exact cents, however large", TIMEOUT, async () => {
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(database.db, testShops);
    await loadPrintings(database, [syntheticPrinting(1, { finishes: ["nonfoil", "foil"] })]);
    // One listing for each price, told apart by finish, condition and language.
    const listings = ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "ru", "zhs", "zht"].flatMap(
      (lang) =>
        conditions.flatMap((condition) => finishes.map((finish) => ({ lang, condition, finish }))),
    );
    for (let at = 0; at < edges.length; at += listings.length) {
      const lines = edges.slice(at, at + listings.length).map((cents, i) => ({
        ...listings[i]!,
        scryfallId: syntheticId(1),
        shopPrice: moneyFromCents(cents),
        quantity: 1,
      })) as ShopStockLine[];
      const arrivedAt = new Date(Date.UTC(2026, 2, 1) + at);
      await writeShopStock(database.db, { shop, source: "test", arrivedAt, lines });
      const { copies } = await cardsStock(database.db, [cardKey]);
      const cents = copies.map(({ shopPriceCents }) => shopPriceCents!);
      expect(cents.map(moneyFromCents).toSorted()).toEqual(
        lines.map(({ shopPrice }) => shopPrice!).toSorted(),
      );
      const stored = await database.rows<{ text: string }>(
        sql`SELECT shop_price::text AS text FROM stock_line`,
      );
      expect(stored.map(({ text }) => text).toSorted()).toEqual(
        lines.map(({ shopPrice }) => shopPrice!).toSorted(),
      );
    }
  });

  it("is accepted by a price check exactly when it is spelled that way", TIMEOUT, async () => {
    // Stands in for Postgres: a price check that got past the price reads from here.
    const accepted = new Error("read");
    const reads = { transaction: () => Promise.reject(accepted) } as unknown as Db;
    const accepts = async (price: string) => {
      const params = new URLSearchParams({ printing: syntheticId(1), shop, q: "bolt", price });
      const request = new Request(`http://localhost/?${params}`);
      const answer = answerCard(reads, request, { cardKey });
      const found = await answer.catch((error: unknown) => {
        if (error === accepted) return accepted;
        throw error;
      });
      if (found === accepted) return true;
      const body = (await (found as Awaited<typeof answer>).response.json()) as CardResponse;
      expect(body).toMatchObject({ ok: false, refusal: "bad-request" });
      return false;
    };
    const isPrice = (text: string) => {
      const cents = Math.round(Number(text) * 100);
      return cents >= 1 && cents <= MOST && moneyFromCents(cents) === text;
    };

    // Every text of up to 3 of these characters (5 in full).
    const alphabet = [..."0159.-+ e"];
    const found = { accepted: 0, refused: 0 };
    let texts = [""];
    for (let length = 0; length <= (full ? 5 : 3); length++) {
      for (const text of texts) {
        const right = isPrice(text);
        if ((await accepts(text)) !== right) expect.unreachable(`"${text}" is ${!right}`);
        found[right ? "accepted" : "refused"]++;
      }
      texts = texts.flatMap((text) => alphabet.map((next) => text + next));
    }
    expect(found).toEqual(
      full ? { accepted: 255, refused: 66_175 } : { accepted: 0, refused: 820 },
    );

    for (const cents of edges) expect(await accepts(moneyFromCents(cents))).toBe(true);
    const refused = ["0.00", "01.00", "1.0", "1.000", "100000000.00", "NaN", "Infinity"];
    for (const text of [...refused, "1.00\n", "１.00", "1,000.00", "$1.00"])
      expect(await accepts(text), text).toBe(false);
  });

  it.runIf(full)("is accepted by a price check whatever it is", TIMEOUT, () => {
    // The pattern readQuote matches is whole dollars, a point and two digits, so its parts
    // don't affect each other. It has (1 + 99,999,999) x 100 texts, one of them 0.00, which
    // is refused. That is as many as there are prices, and no two prices share a text. So
    // once it takes every price it takes nothing else.
    const source = readFileSync("src/db/card-endpoint.ts", "utf8");
    const [, body] = /!\/(.+)\/\.test\(previousPrice\)/.exec(source)!;
    expect(body).toBe(String.raw`^(?:0|[1-9]\d{0,7})\.\d{2}$`);
    const pattern = new RegExp(body!);
    let refused = 0;
    for (let dollars = 0; dollars < 100_000_000; dollars++)
      if (!pattern.test(`${dollars}.07`)) refused++;
    for (const dollars of [0, 7, 99_999_999])
      for (let cents = 0; cents < 100; cents++)
        if (!pattern.test(`${dollars}.${String(cents).padStart(2, "0")}`)) refused++;
    expect(refused).toBe(0);
  });
});
