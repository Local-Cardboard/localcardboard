import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rows } from "@/db/query";
import { loadShops } from "@/db/shops";
import { checkDeck, type DeckCheckOptions } from "@/lib/deck/check";
import { runDeckCommand } from "@/lib/deck/command";
import type { DeckEntry, DeckList } from "@/lib/deck/deck-list";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import {
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
  await loadStock(database, [
    { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 1 },
    { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "m11") },
    { shop: "test-midtown", scryfallId: printingId("Emeritus of Conflict // Lightning Bolt") },
    { shop: "test-oklahoma-city", scryfallId: printingId("Shock"), quantity: 4 },
    { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
    { shop: "test-unlisted", scryfallId: printingId("Shock"), quantity: 9 },
  ]);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await database.close();
});

const deckOf = (entries: DeckEntry[]): DeckList => ({
  source: { kind: "paste" },
  entries,
  leftOut: [],
});

const twoShock: DeckEntry = {
  section: "main",
  quantity: 2,
  name: "Shock",
  scryfallId: printingId("Shock"),
};
const bolt: DeckEntry = { section: "main", quantity: 1, name: "Lightning Bolt" };
const maybeFirebolt: DeckEntry = { section: "maybe", quantity: 1, name: "Firebolt" };
const notACard: DeckEntry = { section: "sideboard", quantity: 3, name: "Not A Card" };
const deck = deckOf([twoShock, bolt, maybeFirebolt, notACard]);

async function shopsCovering(options: DeckCheckOptions = {}) {
  const check = await checkDeck(database.db, deck, options);
  if (!check.ok) throw new Error(check.refusal);
  return check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`);
}

describe("checking a deck", () => {
  it("finds each counted entry's card and ranks the counted shops by copies covered", async () => {
    const check = await checkDeck(database.db, deck);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.entries.map(({ entry, card }) => [entry.name, card.found])).toEqual([
      ["Shock", "card"],
      ["Lightning Bolt", "card"],
      ["Not A Card", "none"],
    ]);
    expect(check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
      "test-downtown 2",
      "test-oklahoma-city 2",
      "test-midtown 0",
    ]);
    expect(check.shopsLeftOut).toBe(0);
  });

  it("counts the optional boards only when the player includes them", async () => {
    expect(await shopsCovering({ include: new Set(["maybe"]) })).toEqual([
      "test-oklahoma-city 3",
      "test-downtown 2",
      "test-midtown 0",
    ]);
  });

  it("with exact printings, counts only the printing an entry names", async () => {
    const check = await checkDeck(database.db, deck, { mode: "exact" });
    if (!check.ok) throw new Error(check.refusal);
    expect(check.cover.exactShortfall).toBe(1);
    expect(check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
      "test-oklahoma-city 2",
      "test-downtown 1",
      "test-midtown 0",
    ]);
  });

  it("with a search area, ranks only the shops inside it, nearest first on a tie", async () => {
    await loadStock(database, [
      { shop: "test-midtown", scryfallId: printingId("Shock"), quantity: 2 },
      { shop: "test-midtown", scryfallId: printingId("Lightning Bolt", "m11") },
    ]);
    expect(await shopsCovering({ area: tulsaArea })).toEqual(["test-midtown 3", "test-downtown 2"]);
    const check = await checkDeck(database.db, deck, { area: { ...tulsaArea, miles: 300 } });
    if (!check.ok) throw new Error(check.refusal);
    expect(check.cover.shops[0]!.shop).toEqual({
      slug: "test-midtown",
      name: "Test Midtown Cards",
      distanceMiles: expect.closeTo(5.5, 0),
    });
  });

  it("ranks only the shops its stock read reached, and counts those left out", async () => {
    // Downtown's 2 lines fit and Oklahoma City's third passes 2. Midtown, between them by
    // slug, has none of these cards, so it was read and covers none.
    const check = await checkDeck(database.db, deck, { mostStockLines: 2 });
    if (!check.ok) throw new Error(check.refusal);
    expect(check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
      "test-downtown 2",
      "test-midtown 0",
    ]);
    expect(check.shopsLeftOut).toBe(1);
  });

  it("runs inside the caller's transaction, leaving its timeout in place", async () => {
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '9s'`);
      const check = await checkDeck(tx, deck);
      if (!check.ok) throw new Error(check.refusal);
      expect(check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
        "test-downtown 2",
        "test-oklahoma-city 2",
        "test-midtown 0",
      ]);
      const [setting] = await rows<{ timeout: string }>(
        tx,
        sql`SELECT current_setting('statement_timeout') AS timeout`,
      );
      expect(setting).toEqual({ timeout: "9s" });
      // With no card found, the stock read sends no statement.
      const none = await checkDeck(tx, deckOf([notACard]));
      if (!none.ok) throw new Error(none.refusal);
      expect(none.cover.shops.map(({ covered }) => covered)).toEqual([0, 0, 0]);
    });
  });

  it("is refused past its time limit", async () => {
    expect(await checkDeck(database.db, deck, { timeLimitMs: 0 })).toEqual({
      ok: false,
      refusal: "timed-out",
    });
  });
});

describe("npm run deck", { timeout: 30_000 }, () => {
  const deckCommand = (...args: string[]) => {
    const ran = spawnSync(
      resolve("node_modules/.bin/tsx"),
      [resolve("src/lib/deck/command.ts"), ...args],
      { encoding: "utf8" },
    );
    return { status: ran.status, error: ran.stderr.trim() };
  };
  const saved = resolve("test/fixtures/moxfield-deck.json");

  // Runs in this process on the test database, with `input` as standard input.
  const deckPrints = async (args: string[], input: string) => {
    let out = "";
    await runDeckCommand(args, {
      withDb: (work) => work(database.db),
      readStdin: async () => input,
      print: (text) => (out += `${text}\n`),
    });
    return out.trim().split("\n");
  };

  it("prints each shop's subtotal to the cent, past what a number holds", async () => {
    // 903 entries of 999 copies, all at downtown's $99,999,999.99, the most a stock
    // line's shop price holds.
    const shock = printingId("Shock");
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, quantity: 903 * 999, shopPrice: "99999999.99" },
      { shop: "test-oklahoma-city", scryfallId: shock, quantity: 3, shopPrice: "1.35" },
      {
        shop: "test-oklahoma-city",
        scryfallId: shock,
        finish: "foil",
        quantity: 2,
        shopPrice: null,
      },
      { shop: "test-midtown", scryfallId: shock, quantity: 1, shopPrice: null },
    ]);
    const paste = Array.from({ length: 903 }, () => "999 Shock").join("\n");
    const printed = await deckPrints(["--paste", "-"], paste);
    // Each shop's line, without the entries it is short of.
    expect(printed.filter((line) => line.startsWith("  test-"))).toEqual([
      "  test-downtown: 902097 of 902097 copies, $90209699990979.03",
      "  test-oklahoma-city: 5 of 902097 copies, $4.05, 2 copies with no shop price",
      "  test-midtown: 1 of 902097 copies, 1 copy with no shop price",
    ]);
  });

  it("exits with 1 on a mode it doesn't know, or a search area that isn't one", () => {
    expect(deckCommand("--saved", saved, "--mode", "both")).toEqual({
      status: 1,
      error: 'deck: --mode takes any or exact, not "both"',
    });
    expect(deckCommand("--saved", saved, "--place", "36.154,-95.9928")).toEqual({
      status: 1,
      error: "deck: --place needs --miles",
    });
    expect(deckCommand("--saved", saved, "--place", "36.154,-95.9928", "--miles", "0")).toEqual({
      status: 1,
      error: "deck: --miles takes a distance above 0, not 0",
    });
  });
});
