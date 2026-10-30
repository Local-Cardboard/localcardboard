import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { processPrintingLine } from "@/lib/scryfall/printings";
import type { TestDatabase } from "./db";
import { syntheticId } from "./scryfall-fixtures";

// 16 real printings from Scryfall's Default Cards file (Oct 28, 2026), as our import
// stores them (without prices and purchase links), picked for name search: accents
// and hyphens (Lim-Dûl), a word inside longer names (bolt), a face named like another
// card (Emeritus of Conflict // Lightning Bolt), a split card (Fire // Ice), Scryfall's
// name order (Agents of HYDRA, Agent Venom, A Good Day to Die), two printings of one
// card (Lightning Bolt), a printing with a content warning (Invoke Prejudice), and Æ
// (Aether Vial, and Ethereal Haze, which has "ther" without the "ae").
export const searchLines: string[] = readFileSync("test/fixtures/search/printings.jsonl", "utf8")
  .trim()
  .split("\n");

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
}
