import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { Finish } from "@/db/schema";
import { processPrintingLine } from "@/lib/scryfall/printings";
import type { TestDatabase } from "./db";
import { testShop } from "./fixtures";
import { syntheticId } from "./scryfall-fixtures";

// 24 real printings from Scryfall's Default Cards file (Oct 28, 2026), as our import
// stores them (without prices and purchase links). First, 16 picked for name search:
// accents and hyphens (Lim-Dûl), a word inside longer names (bolt), a face named like
// another card (Emeritus of Conflict // Lightning Bolt), a split card (Fire // Ice),
// Scryfall's name order (Agents of HYDRA, Agent Venom, A Good Day to Die), two
// printings of one card (Lightning Bolt), a printing with a content warning (Invoke
// Prejudice), and Æ (Aether Vial, and Ethereal Haze, which has "ther" without the
// "ae"). Then 8 for colours, mana and stats (#55–#57): cards whose two faces differ
// (Ulvenwald Captive, green with a colourless back; Westvale Abbey, colourless with
// a black back), a battle (Invasion of Zendikar), colour groups (Abrupt Decay,
// Sprouting Thrinax, Glint-Eye Nephilim) and mana makers (Azorius Signet, Adarkar
// Wastes).
export const searchLines: string[] = jsonLines("test/fixtures/search/printings.jsonl");

// 4 more real printings for the stats words (#56), kept apart so the colour and name
// tests' lists stay as they are: values that aren't numbers (Tarmogoyf's * and 1+*,
// the X loyalty of Nissa, Steward of Elements), a loyalty on a back face (Nissa,
// Vastwood Seer), and halves (Little Girl, with a mana value of 0.5).
export const statsLines: string[] = jsonLines("test/fixtures/search/stats.jsonl");

// 8 more real printings for the mana cost and devotion words (#57), taken from the
// Default Cards file as our import stored it (Oct 29, 2026): split symbols (Kitchen
// Finks' {G/W}, Crackleburr's {U/R}, Reaper King's {2/W} to {2/G}, Birthing Pod's
// {G/P}), a cost of {0} (Ornithopter), two red symbols (Shivan Dragon), three blue or
// black ones (Mindleech Mass), and a creature with an instant on its other face
// (Bonecrusher Giant // Stomp).
export const manaLines: string[] = jsonLines("test/fixtures/search/mana.jsonl");

// 8 more real printings for the type line and text words (#39, built in parts from
// #63), taken from the Default Cards file as our import stored it (Oct 30, 2026):
// reminder text and a keyword (Arcbound Ravager's Modular), flavour text on a back
// face only (Voldaren Bloodcaster // Bloodbat Summoner), names whose rules text uses
// the part before a comma, "of" or "the" (Alirios, Enraptured; Krydle of Baldur's
// Gate; Phage the Untouchable), a short name without them (Edgar Markov's "Edgar"),
// and names holding "." or "!" that ~ doesn't match (Black Waltz No. 3, Kaboom!).
export const textLines: string[] = jsonLines("test/fixtures/search/text.jsonl");

function jsonLines(path: string): string[] {
  return readFileSync(path, "utf8").trim().split("\n");
}

// The fixture printing of `name`, in `set` when the card has several.
export function searchLine(name: string, set?: string): string {
  const found = searchLines.filter((line) => {
    const printing = JSON.parse(line) as { name: string; set: string };
    return printing.name === name && (set === undefined || printing.set === set);
  });
  if (found.length !== 1) throw new Error(`${found.length} fixture printings of ${name} ${set}`);
  return found[0]!;
}

// A made-up printing: `base` with a new Scryfall ID and collector number, and
// `changes` on top. A key set to undefined is left out.
export function editedLine(base: string, n: number, changes: Record<string, unknown>): string {
  return JSON.stringify({
    ...(JSON.parse(base) as Record<string, unknown>),
    id: syntheticId(n),
    collector_number: `s${n}`,
    ...changes,
  });
}

// Loads printings the way the Scryfall import keeps them: each must pass its
// shape check, and only the stored object goes in.
export async function loadPrintings(database: TestDatabase, lines: string[]): Promise<void> {
  const kept = lines.map((line, i) => {
    const result = processPrintingLine(line, i + 1);
    if (result.kind !== "printing")
      throw new Error(`fixture line ${i + 1}: ${JSON.stringify(result)}`);
    return result.printing.json;
  });
  await database.rows(
    sql`INSERT INTO card_printing (data) VALUES ${sql.join(
      kept.map((json) => sql`(${json}::text::jsonb)`),
      sql`, `,
    )}`,
  );
  // kw: knows the keywords the printings list, as after an import.
  await database.rows(
    sql`INSERT INTO card_keyword (keyword)
      SELECT DISTINCT jsonb_array_elements_text(data->'keywords') FROM card_printing
      ON CONFLICT DO NOTHING`,
  );
}

// Keywords kw: knows though no loaded printing lists them, as the import keeps those of
// the digital-only printings it skips.
export async function loadKeywords(database: TestDatabase, keywords: string[]): Promise<void> {
  await database.rows(
    sql`INSERT INTO card_keyword (keyword) VALUES ${sql.join(
      keywords.map((keyword) => sql`(${keyword})`),
      sql`, `,
    )}`,
  );
}

// The Scryfall ID of the fixture printing of `name`, in `set` when it has several.
export function printingId(name: string, set?: string): string {
  return (JSON.parse(searchLine(name, set)) as { id: string }).id;
}

// The middle of the test search area: near the BOK Center, downtown Tulsa.
export const downtownTulsa = { lat: 36.154, lng: -95.9928 };

// Test shops, by how far each is from downtown Tulsa in a straight line.
export const testShops = [
  // About 0.7 miles.
  testShop("test-downtown", {
    name: "Test Downtown Games",
    location: { lat: 36.1539, lng: -95.9808, source: "manual" },
  }),
  // About 5.6 miles.
  testShop("test-midtown", {
    name: "Test Midtown Cards",
    location: { lat: 36.0742, lng: -95.9839, source: "manual" },
  }),
  // About 98 miles.
  testShop("test-oklahoma-city", {
    name: "Test OKC Collectibles",
    city: "Oklahoma City",
    location: { lat: 35.4676, lng: -97.5164, source: "manual" },
  }),
  // Downtown, but not listed.
  testShop("test-unlisted", {
    name: "Test Unlisted Hobby",
    listed: false,
    location: { ...downtownTulsa, source: "manual" },
  }),
];

export interface TestStockLine {
  shop: string;
  scryfallId: string;
  finish?: Finish;
  condition?: string;
  lang?: string;
  // Null when the shop says only whether it has the printing.
  quantity?: number | null;
  inStock?: boolean;
  shopPrice?: string | null;
}

// Writes made-up stock lines, the way only tests and the development stock loader
// may (decision 66). Each shop is named by slug; by default a line is one Near Mint
// English nonfoil copy at $1.00.
export async function loadStock(database: TestDatabase, lines: TestStockLine[]): Promise<void> {
  await database.rows(
    sql`INSERT INTO stock_line (shop_id, scryfall_id, finish, condition, lang, quantity,
      in_stock, shop_price, source)
    SELECT shop.id, line.scryfall_id::uuid, line.finish, line.condition, line.lang,
      line.quantity::integer, line.in_stock::boolean, line.shop_price::numeric, 'test'
    FROM (VALUES ${sql.join(
      lines.map((line) => {
        const quantity = line.quantity === undefined ? 1 : line.quantity;
        const inStock = line.inStock ?? (quantity === null || quantity > 0);
        const price = line.shopPrice === undefined ? "1.00" : line.shopPrice;
        return sql`(${line.shop}, ${line.scryfallId}, ${line.finish ?? "nonfoil"},
          ${line.condition ?? "near_mint"}, ${line.lang ?? "en"}, ${quantity}, ${inStock},
          ${price})`;
      }),
      sql`, `,
    )}) AS line (slug, scryfall_id, finish, condition, lang, quantity, in_stock, shop_price)
    JOIN shop ON shop.slug = line.slug`,
  );
}
