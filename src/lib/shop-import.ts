import { readFile } from "node:fs/promises";
import { runImport, type ImportSource, type RunOutcome, type SourceFile } from "@/db/import-run";
import { loadShops, type LoadSummary, type ShopLosses } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import { parseShopFile, type ShopEntry } from "./shop-file";

export const SHOP_FILE_SOURCE = "shops";

export type ShopFileCounts = LoadSummary & {
  shops: number;
};

function shopFileSource(path: string): ImportSource<SourceFile, ShopFileCounts> {
  let entries: ShopEntry[] | undefined;
  return {
    name: SHOP_FILE_SOURCE,
    staging: {},
    find: async () => ({ uri: path }),
    read: async () => {
      entries = parseShopFile(JSON.parse(await readFile(path, "utf8")));
    },
    save: async (tx) => {
      const counts = { shops: entries!.length, ...(await loadShops(tx, entries!)) };
      return { counts, refresh: counts.added.length || counts.updated.length ? "stock" : null };
    },
    readSoFar: () => (entries ? { shops: entries.length } : {}),
  };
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

export async function importShopFile(
  db: ImportDb,
  path: string,
): Promise<Exclude<RunOutcome<ShopFileCounts>, { status: "unchanged" }>> {
  const outcome = await runImport(db, shopFileSource(path));
  if (outcome.status === "unchanged") throw new Error("the shop file was skipped as unchanged");
  return outcome;
}
