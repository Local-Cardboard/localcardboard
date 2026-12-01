import { readFile } from "node:fs/promises";
import { runImport, type ImportSource, type RunOutcome, type SourceFile } from "@/db/import-run";
import { loadShops, type LoadSummary, type ShopLosses } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import { parseShopFile, type ShopEntry } from "./shop-file";

export const SHOP_FILE_SOURCE = "shops";

export type ShopFileCounts = LoadSummary & {
  shops: number;
};

// The shop file as a source of the import run. It has no file date, so it is always
// loaded. Reading checks the whole file before anything touches the shops; saving
// writes it in the run's transaction (docs/agents/data-sources.md).
function shopFileSource(path: string) {
  let entries: ShopEntry[] | undefined;
  const source: ImportSource<SourceFile, ShopFileCounts> = {
    name: SHOP_FILE_SOURCE,
    staging: {},
    find: async () => ({ uri: path }),
    read: async () => {
      entries = parseShopFile(JSON.parse(await readFile(path, "utf8")));
    },
    save: async (tx) => ({ shops: entries!.length, ...(await loadShops(tx, entries!)) }),
    readSoFar: () => (entries ? { shops: entries.length } : {}),
  };
  return source;
}

const LOSS_KINDS: Record<keyof ShopLosses, { one: string; several: string }> = {
  hours: { one: "hours", several: "hours" },
  weeklyEvents: { one: "weekly events", several: "weekly events" },
  listing: { one: "its listing", several: "their listing" },
};

export function describeShopLosses(lost: ShopLosses): string[] {
  return Object.entries(LOSS_KINDS).flatMap(([kind, phrase]) => {
    const slugs = lost[kind as keyof ShopLosses];
    if (slugs.length === 0) return [];
    const [shops, lostWhat] = slugs.length === 1 ? ["shop", phrase.one] : ["shops", phrase.several];
    return [`${slugs.length} ${shops} lost ${lostWhat}: ${slugs.join(", ")}`];
  });
}

// A failed save rolls back all shop updates. The undated file is loaded on every run.
export async function importShopFile(
  db: ImportDb,
  path: string,
): Promise<Exclude<RunOutcome<ShopFileCounts>, { status: "unchanged" }>> {
  const outcome = await runImport(db, shopFileSource(path));
  if (outcome.status === "unchanged") throw new Error("the shop file was skipped as unchanged");
  return outcome;
}
