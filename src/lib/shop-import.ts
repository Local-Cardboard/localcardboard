import { readFile } from "node:fs/promises";
import { runImport, type ImportSource, type RunOutcome, type SourceFile } from "@/db/import-run";
import { loadShops, type LoadSummary } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import { parseShopFile, type ShopEntry } from "./shop-file";

// The run log's name for the shop file.
export const SHOP_FILE_SOURCE = "shops";

export type ShopFileCounts = LoadSummary & {
  // Shops in the file.
  shops: number;
};

// The shop file as a source of the import run. It has no file date, so it is always
// loaded. Reading checks the whole file before anything touches the shops; saving
// writes it in the run's transaction (decisions 23 and 26).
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

// One run of `npm run import:shops`, through the import run: the file is loaded all
// or nothing, and every run is logged with its counts and peak memory. A file that
// fails its check changes nothing and logs a failed run. A failure is returned, not
// thrown. Never unchanged: with no file date, nothing is skipped.
export async function importShopFile(
  db: ImportDb,
  path: string,
): Promise<Exclude<RunOutcome<ShopFileCounts>, { status: "unchanged" }>> {
  const outcome = await runImport(db, shopFileSource(path));
  if (outcome.status === "unchanged") throw new Error("the shop file was skipped as unchanged");
  return outcome;
}
