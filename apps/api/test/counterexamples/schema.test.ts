import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { nameLowered } from "@/db/fold";
import { search } from "@/db/search/engine";
import { squashTag } from "@/db/search/daemon-ops";
import { loadShops } from "@/db/shops";
import { writeShopStock, type ShopStockLine } from "@/db/stock";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { importScryfall } from "@/lib/scryfall/import";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { resetScryfall, resetShops } from "../db";
import { withTestDatabase } from "../import-helpers";
import { fakeScryfall, syntheticId } from "../scryfall-fixtures";
import {
  editedLine,
  importSnapshot,
  printingId,
  searchLine,
  searchLines,
  setIdOf,
  testShops,
} from "../search-fixtures";

// Laws of the stored columns that don't hold today, each with an input the code accepts.
// A test here goes red once its law holds: make it a plain `it` then, and move it beside
// the tests of the code it covers.

const database = withTestDatabase();

async function found(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return { names: result.cards.map((card) => card.name), warnings: result.warnings };
}

let made = 0;
const oddBolt = (changes: Record<string, unknown>) => {
  made += 1;
  return editedLine(searchLine("Shock"), 700 + made, {
    oracle_id: syntheticId(800 + made),
    flavor_text: null,
    ...changes,
  });
};
const face = (name: string, changes: Record<string, unknown> = {}) => ({
  name,
  oracle_text: "",
  ...changes,
});

const SIDES = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

// Refusing such a printing as an odd record would hold its law too, and leave the other
// tests their printings.
const isTaken = (line: string) => processPrintingLine(line, 1).kind === "printing";

describe("a printing Scryfall could send tomorrow", () => {
  const tabKeyword = oddBolt({ name: "Tab Keyword", keywords: ["Long\treach"] });

  beforeAll(async () => {
    await resetScryfall(database);
    await importSnapshot(database, {
      printings: [
        ...searchLines,
        oddBolt({ name: "Fire\u00a0+Ice" }),
        oddBolt({ name: "Lim-Du\u0302l's Vault" }),
        oddBolt({ name: "\ua7ce Rune" }),
        oddBolt({ name: "Bear Keyword", keywords: ["Bj\u00f8rn"] }),
        tabKeyword,
        oddBolt({
          name: "Left Kaiju // Right Kaiju",
          flavor_name: "",
          card_faces: [
            face("Left Kaiju", { flavor_name: "Godzilla" }),
            face("Right Kaiju", { flavor_name: "Mothra" }),
          ],
        }),
        oddBolt({ name: "Costless Land", type_line: "Land", mana_cost: "" }),
        oddBolt({ name: "Null Cost Land", type_line: "Land", mana_cost: null }),
        oddBolt({ name: ", Heir of Nothing", oracle_text: "Draw a card." }),
        oddBolt({
          name: "Deep Reminder",
          oracle_text: "Flying (Outermost (middle (innermost) middle) outermost.) Haste",
        }),
        oddBolt({
          name: "Two Spellings // Two Spellings",
          layout: "reversible_card",
          oracle_id: undefined,
          card_faces: [
            face("Two Spellings", { oracle_id: SIDES }),
            face("Two Spellings", { oracle_id: SIDES.toUpperCase() }),
          ],
        }),
        oddBolt({ name: "Unit\u001fSeparator" }),
        oddBolt({
          name: "Printed Whole // Printed Rest",
          card_faces: [face("Leftmost Half"), face("Rightmost Half")],
        }),
      ].filter(isTaken),
    });
  });

  it.fails("is found by its exact name when that holds a no-break space", async () => {
    expect((await found('!"Fire\u00a0+Ice"')).names).toEqual(["Fire\u00a0+Ice"]);
  });

  it.fails("is found by its name in quotes when its accents are separate marks", async () => {
    expect((await found('"Lim-Dûl\'s Vault"')).names).toEqual(["Lim-Du\u0302l's Vault"]);
  });

  // Node knows Unicode 17 and Postgres 18's pg_c_utf8 Unicode 16, so only Node lowers the
  // letters Unicode 17 added.
  it.fails("is found by its name in quotes when it holds a letter newer than Postgres", async () => {
    expect((await found('"\ua7ce Rune"')).names).toEqual(["\ua7ce Rune"]);
  });

  it.fails("is found by kw: and its own keyword when that holds a letter such as ø", async () => {
    expect(await found('"bear keyword" kw:bjørn')).toEqual({
      names: ["Bear Keyword"],
      warnings: [],
    });
  });

  it.fails("is refused or found by kw: when its keyword holds a tab", async () => {
    const isFound = async () => (await found("kw:longreach")).names.includes("Tab Keyword");
    expect(!isTaken(tabKeyword) || (await isFound())).toBe(true);
  });

  it.fails("is found by its faces' flavour names when its own is empty", async () => {
    expect((await found("mothra")).names).toEqual(["Left Kaiju // Right Kaiju"]);
  });

  it.fails("counts a null mana cost as no cost, as it counts an empty one", async () => {
    expect((await found('m<{0} "cost" land')).names).toEqual(["Costless Land", "Null Cost Land"]);
  });

  it.fails("names itself in its rules text only where the text names it", async () => {
    expect((await found('o:~ "heir of nothing"')).names).toEqual([]);
  });

  it.fails("isn't found by o: and a word of its reminder text, however deep its brackets", async () => {
    expect((await found("o:outermost")).names).toEqual([]);
  });

  it.fails("has its sides' oracle ID whatever the capitals each side writes it in", async () => {
    expect((await found(`oracleid:${SIDES}`)).names).toEqual(["Two Spellings // Two Spellings"]);
  });

  it.fails("has only its faces' names as exact names, whatever marks a name holds", async () => {
    expect((await found("!separator")).names).toEqual([]);
  });

  it.fails("is found by each face's exact name when its own name isn't theirs joined", async () => {
    expect((await found('!"Leftmost Half"')).names).toEqual(["Printed Whole // Printed Rest"]);
  });
});

describe("a value folded in two places", () => {
  it.fails("squashes a tag name typed with full-width digits alike in both engines", async () => {
    const [stored] = await database.rows<{ squashed: string }>(
      sql`SELECT squashed_tag_name(${"ramp２"}::text) AS squashed`,
    );
    expect(squashTag("ramp２")).toBe(stored!.squashed);
  });

  it.fails("squashes a tag name ending in a capital sigma alike in both engines", async () => {
    const [stored] = await database.rows<{ squashed: string }>(
      sql`SELECT squashed_tag_name(${"ΟΔΟΣ"}::text) AS squashed`,
    );
    expect(squashTag("ΟΔΟΣ")).toBe(stored!.squashed);
  });

  // COLLATE "C" stands in for a database made with LC_CTYPE C, where lower() lowers only
  // ASCII. PGlite's LC_CTYPE is C.UTF-8, which lowers Ω but not every newer capital.
  it.fails("lowers a name's capitals alike in a database whose locale is C", async () => {
    const [lowered] = await database.rows<{ c: string; unicode: string }>(
      sql`SELECT ${nameLowered(sql`${"Ωmega"}::text COLLATE "C"`)} AS c,
        ${nameLowered(sql`${"Ωmega"}::text COLLATE pg_c_utf8`)} AS unicode`,
    );
    expect(lowered!.c).toBe(lowered!.unicode);
  });
});

describe("the Scryfall import", () => {
  const importing = (fake: ReturnType<typeof fakeScryfall>) =>
    importScryfall({
      db: database.db,
      client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
    });
  const set = (code: string, name: string) => ({
    id: setIdOf("old"),
    ...{ code, name, set_type: "expansion", released_at: "2024-01-01", digital: false },
    icon_svg_uri: "https://svgs.scryfall.io/sets/old.svg",
  });

  it.fails("keeps a set's printings findable when its code changes before the card file does", async () => {
    await resetScryfall(database);
    const fake = fakeScryfall({
      lines: [editedLine(searchLine("Shock"), 790, { set: "old" })],
      sets: [set("old", "Renamed Set")],
      symbols: [],
    });
    expect(await importing(fake)).toMatchObject({ status: "succeeded" });
    expect((await found('s:"Renamed Set"')).names).toEqual(["Shock"]);
    fake.state.sets = [set("new", "Renamed Set")];
    expect.assert((await importing(fake)).status !== "failed");
    expect((await found('s:"Renamed Set"')).names).toEqual(["Shock"]);
  });

  // Postgres refuses an index entry over about 2,700 bytes, a number of more than 131,072
  // digits before its point and a count past 16 bits. Random text doesn't compress below them.
  const long = Array.from({ length: 6000 }, (_, i) =>
    ((i * i * 7919 + i * 104729) % 65521).toString(36).slice(-1),
  ).join("");
  it.fails.each<[string, Record<string, unknown>]>([
    ["collector number", { collector_number: long }],
    ["name", { name: long }],
    ["keyword", { keywords: [long] }],
    ["watermark", { watermark: long }],
    ["power", { power: "9".repeat(131_073) }],
    ["list of artists", { artist_ids: Array.from({ length: 32_768 }, (_, i) => syntheticId(i)) }],
  ])("stores the other printings when one has too long a %s", async (_, changes) => {
    await resetScryfall(database);
    const lines = [searchLine("Shock"), oddBolt(changes)];
    const outcome = await importing(fakeScryfall({ lines, sets: [], symbols: [] }));
    expect("error" in outcome ? outcome.error : outcome.status).toBe("succeeded");
  });
});

describe("a shop's stock", () => {
  it.fails("names the listing when its count is too large to store", async () => {
    await resetShops(database);
    await loadShops(database.db, testShops);
    const line: ShopStockLine = {
      ...{ scryfallId: printingId("Shock"), finish: "nonfoil", condition: "near_mint" },
      ...{ lang: "en", shopPrice: "1.00", quantity: 2_147_483_648 },
    };
    const write = writeShopStock(database.db, {
      ...{ shop: "test-downtown", source: "test", lines: [line] },
      arrivedAt: new Date("2026-12-01T00:00:00Z"),
    });
    const refusal = await write.then(() => "written", errorMessage);
    expect(refusal).toContain("test-downtown's stock line of printing");
  });
});
