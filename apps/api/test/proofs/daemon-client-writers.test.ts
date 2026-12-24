// Claim: every save that changes what a search snapshot holds asks for a new snapshot in the
// same step, and for a full build unless only shops and stock changed.
// Bounds: a save of each kind the importers make, on a few fixture cards. What a snapshot
// holds is read with the snapshot plan's own queries. LCB_PROOFS=full makes more saves and
// reads the plan's conditions too.
// Stands for: src/db/import-run.ts (recordSearchChange) and its callers in src/db/shops.ts,
// stock.ts, prices.ts, scryfall.ts and tags.ts, run through the importers.
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { snapshotPlan } from "@/db/search/closed-sql";
import type { ShopEntry } from "@/lib/shop-file";
import { importShopFile } from "@/lib/shop-import";
import { importStockFile } from "@/lib/stock-import";
import { openTestDatabase, resetScryfall, resetShops, resetTags, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import {
  digitalKeywordLines,
  editedLine,
  importSnapshot,
  importTags,
  loadPrices,
  printingId,
  searchLine,
  searchLines,
  setListLines,
  testTags,
} from "../search-fixtures";

const full = process.env.LCB_PROOFS === "full";

// Hashes what a stock refresh rewrites, and everything else the snapshot holds.
const HELD = (() => {
  const plan = snapshotPlan();
  const { shops, lines, ...rest } = plan.queries;
  const conditions = plan.terms.map(({ sql: text }) => `(${text}) IS TRUE`).join(", ");
  const terms = `SELECT scryfall_id, ARRAY[${conditions}] FROM card_printing`;
  // Some queries leave their order open.
  const hash = (queries: (string | undefined)[]) =>
    queries
      .map(
        (query) => `(SELECT coalesce(md5(string_agg(row, ' ' ORDER BY row)), '')
          FROM (SELECT row_to_json(r)::text AS row FROM (${query}) AS r) AS each)`,
      )
      .join(" || ");
  return `SELECT ${hash([shops, lines])} AS stock,
    ${hash([...Object.values(rest), ...(full ? [terms] : [])])} AS rest`;
})();

describe("a save that changes what the search daemon would serve", () => {
  let database: TestDatabase;
  let folder: string;
  let arrivals = 1_700_000_000;

  const reset = async () => {
    await resetShops(database);
    await resetTags(database);
    await resetScryfall(database);
    await database.rows(sql`DELETE FROM search_publication`);
  };

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "search-writers-"));
    database = await openTestDatabase();
    await reset();
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
    await reset();
    await database.close();
  });

  async function held() {
    const [hashes] = await database.rows<{ stock: string; rest: string }>(sql.raw(HELD));
    return hashes!;
  }

  async function asked() {
    const [row] = await database.rows<{ revision: string; full: string }>(
      sql`SELECT revision, full_revision AS full FROM search_publication`,
    );
    return { revision: Number(row?.revision ?? 0), full: Number(row?.full ?? 0) };
  }

  const edited = (line: string, changes: object) =>
    JSON.stringify({ ...(JSON.parse(line) as object), ...changes });
  const cards = (printings: string[], digitalPrintings: string[] = [], sets = setListLines) =>
    importSnapshot(database, { sets, printings, digitalPrintings });
  const price = (amount: string) =>
    loadPrices(database, [{ scryfallId: printingId("Shock"), finish: "nonfoil", price: amount }]);
  const tags = (named: typeof testTags) => importTags(database, named, searchLines);

  async function saved(
    name: string,
    contents: unknown,
    load: (path: string) => Promise<{ status: string }>,
  ) {
    const path = join(folder, name);
    await writeFile(path, JSON.stringify(contents));
    // A stock file must be newer than the last one read.
    arrivals += 1_000;
    await utimes(path, arrivals, arrivals);
    const outcome = await load(path);
    expect(outcome.status, JSON.stringify(outcome)).toBe("succeeded");
  }
  const shopFile = (entries: ShopEntry[]) =>
    saved("shops.json", entries, (path) => importShopFile(database.db, path));
  const stock = (shop: string, lines: { shopPrice: string; quantity: number }[]) => {
    const kind = { finish: "nonfoil", condition: "near_mint", lang: "en" };
    const contents = lines.map((line) => ({ ...kind, scryfallId: printingId("Shock"), ...line }));
    return saved(`${shop}.json`, contents, (path) => importStockFile(database.db, shop, path));
  };

  const [bolt, shock, vial] = [
    searchLine("Lightning Bolt", "lea"),
    searchLine("Shock"),
    searchLine("Aether Vial"),
  ];
  const newText = edited(shock, { oracle_text: "New." });
  const online = editedLine(shock, 972, { digital: true, games: ["arena"] });
  const onlineToo = edited(online, { keywords: ["Ward"] });
  const [one, two] = [testShop("one"), testShop("two")];
  const removal = testTags.find(({ slug }) => slug === "removal")!;
  const removalToo = { ...removal, taggings: ["Abrupt Decay", "Shock"] };
  const below = testTags.filter(({ slug }) => slug === "burn" || slug === "sundial");

  type Save = [name: string, asks: "full" | "stock" | "none", save: () => Promise<unknown>];
  const SAVES: Save[] = [
    ["cards arrive", "full", () => cards([bolt, shock])],
    ["shops join", "stock", () => shopFile([one, two])],
    ["the same shops again", "none", () => shopFile([one, two])],
    ["stock arrives", "stock", () => stock("one", [{ shopPrice: "1.00", quantity: 2 }])],
    ["one of two copies sells", "none", () => stock("one", [{ shopPrice: "1.00", quantity: 1 }])],
    ["the last copy sells", "stock", () => stock("one", [{ shopPrice: "1.00", quantity: 0 }])],
    ["a shop's first list is empty", "stock", () => stock("two", [])],
    ["a card in paper is printed online too", "full", () => cards([bolt, shock], [online])],
    ["the online printing gains a keyword", "full", () => cards([bolt, shock], [onlineToo])],
    ["a printing's rules text changes", "full", () => cards([bolt, newText], [onlineToo])],
    ["a market price arrives", "full", () => price("3.00")],
    ["a tag arrives", "full", () => tags([removal])],
    ["one more card is tagged", "full", () => tags([removalToo])],
  ];
  const MORE: Save[] = [
    ["the same cards again", "none", () => cards([bolt, newText], [onlineToo])],
    ["a shop is renamed", "stock", () => shopFile([{ ...one, name: "Renamed" }, two])],
    ["a shop is taken off the list", "stock", () => shopFile([one, { ...two, listed: false }])],
    ["stock comes back", "stock", () => stock("one", [{ shopPrice: "1.00", quantity: 1 }])],
    ["a shop price changes", "stock", () => stock("one", [{ shopPrice: "1.50", quantity: 1 }])],
    ["a printing joins", "full", () => cards([bolt, newText, vial], [onlineToo])],
    ["a printing goes missing", "full", () => cards([bolt, vial], [onlineToo])],
    [
      "a set is renamed",
      "full",
      () => {
        const [first, ...others] = setListLines;
        return cards([bolt, vial], [onlineToo], [edited(first!, { name: "Renamed" }), ...others]);
      },
    ],
    ["a digital printing goes", "full", () => cards([bolt, vial])],
    ["a card gains a keyword", "full", () => cards([edited(bolt, { keywords: ["Ward"] }), vial])],
    ["a missing printing returns", "full", () => cards([bolt, vial, shock])],
    [
      "a card gets a second printing",
      "full",
      () => cards([bolt, vial, shock, editedLine(shock, 971, {})]),
    ],
    [
      "a card comes online alone",
      "full",
      () => cards([bolt, vial, shock, editedLine(shock, 971, {})], [digitalKeywordLines[0]!]),
    ],
    ["a market price changes", "full", () => price("4.00")],
    ["tags join under another", "full", () => tags([removalToo, ...below])],
    ["a tag gains an alias", "full", () => tags([{ ...removalToo, aliases: ["again"] }, ...below])],
  ];

  it("asks for a new snapshot, and for a full build unless only shops and stock changed", async () => {
    let [before, then] = [await asked(), await held()];
    for (const [name, asks, save] of [...SAVES, ...(full ? MORE : [])]) {
      // The fake files keep one date, and an import skips a file it has read.
      await database.rows(sql`TRUNCATE import_run`);
      await save();
      const [after, now] = [await asked(), await held()];
      const rest = now.rest !== then.rest;
      expect(rest ? "full" : now.stock !== then.stock ? "stock" : "none", name).toBe(asks);
      if (asks !== "none") expect(after.revision, name).toBeGreaterThan(before.revision);
      if (asks === "full") expect(after.full, name).toBe(after.revision);
      else expect(after.full, name).toBe(before.full);
      // A sale that leaves a copy asks for a refresh it doesn't need. The same files must not.
      if (name.startsWith("the same")) expect(after, name).toEqual(before);
      [before, then] = [after, now];
    }
  }, 60_000);
});
