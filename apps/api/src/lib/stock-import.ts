import { readFile, stat } from "node:fs/promises";
import { runImport, type ImportSource, type RunOutcome } from "@/db/import-run";
import type { ImportDb } from "@/db/staging";
import { type ShopStockLine, writeShopStock } from "@/db/stock";
import { parseStockFile } from "./stock-file";

// The stock source every arrival file is written as, for every shop. An arrival takes
// over only lines from its own stock source, so one name keeps one shop's files in step.
export const STOCK_FILE_SOURCE = "import-stock";

// The import run source for one shop's arrival files. The file date test and the run
// log read runs by this name, so each shop's files are dated apart from other shops'.
// A slug holds no colon, so no other source can have this name.
export function stockImportSource(slug: string): string {
  return `stock:${slug}`;
}

export type StockFileCounts = {
  // Stock lines in the file.
  lines: number;
  // Stock lines written. 0 when the same stock was loaded before.
  written: number;
  // Written lines on missing printings or printings with a content warning.
  notShown: number;
};

interface ArrivalFile {
  uri: string;
  updatedAt: Date;
}

function stockFileSource(slug: string, path: string): ImportSource<ArrivalFile, StockFileCounts> {
  let lines: ShopStockLine[] | undefined;
  return {
    name: stockImportSource(slug),
    staging: {},
    // The file's modified time is when its stock arrived. Node rounds `mtime`
    // to the millisecond, which can put a file touched just now past now. This cuts the
    // time down to the millisecond instead, as `stat -c %y` shows it.
    find: async (note) => {
      const { mtimeNs } = await stat(path, { bigint: true });
      const file = { uri: path, updatedAt: new Date(Number(mtimeNs / 1_000_000n)) };
      note?.(file);
      if (file.updatedAt.getTime() > Date.now()) {
        throw new Error(
          `${path} was modified at ${file.updatedAt.toISOString()}, which is in the future; ` +
            "nothing was changed",
        );
      }
      return file;
    },
    read: async () => {
      lines = parseStockFile(JSON.parse(await readFile(path, "utf8")));
    },
    save: async (tx, file) => {
      const write = await writeShopStock(tx, {
        shop: slug,
        source: STOCK_FILE_SOURCE,
        arrivedAt: file.updatedAt,
        lines: lines!,
      });
      if (write.kind === "stale") {
        throw new Error(
          `${slug}'s stock that arrived at ${write.latestArrivedAt.toISOString()} is later ` +
            `than this file's ${file.updatedAt.toISOString()}; nothing was changed`,
        );
      }
      const arrivalWritten = write.kind === "written";
      return {
        counts: {
          lines: lines!.length,
          written: arrivalWritten ? write.lines : 0,
          notShown: arrivalWritten ? write.notShown : 0,
        },
        refresh: arrivalWritten ? "stock" : null,
      };
    },
    readSoFar: () => (lines ? { lines: lines.length } : {}),
  };
}

// Loads one shop's stock arrival from a JSON file of its stock lines, dated by the file's
// modified time, in one import run. A file no newer than the last one loaded for the shop
// is logged unchanged and not read, unless `force` is set.
export function importStockFile(
  db: ImportDb,
  slug: string,
  path: string,
  { force = false }: { force?: boolean } = {},
): Promise<RunOutcome<StockFileCounts>> {
  return runImport(db, stockFileSource(slug, path), { force });
}
