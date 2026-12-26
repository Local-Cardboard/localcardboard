import { type FileHandle, open, stat } from "node:fs/promises";
import { runImport, type ImportSource, type RunOutcome } from "@/db/import-run";
import type { ImportDb, Stager } from "@/db/staging";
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

interface StockFileSource extends ImportSource<ArrivalFile, StockFileCounts> {
  close(): Promise<void>;
}

function stockFileSource(slug: string, path: string): StockFileSource {
  // Opened once, so the time and the stock lines come from the same file even when the
  // shop's next one is moved into its place meanwhile.
  let opened: FileHandle | undefined;
  let modified: bigint;
  let lines: ShopStockLine[] | undefined;
  let stager: Stager | undefined;
  return {
    name: stockImportSource(slug),
    staging: {},
    // The file's modified time is when its stock arrived. Node rounds `mtime`
    // to the millisecond, which can put a file touched just now past now. This cuts the
    // time down to the millisecond instead, as `stat -c %y` shows it.
    find: async (note) => {
      const dated = (mtimeNs: bigint) => {
        const file = { uri: path, updatedAt: new Date(Number(mtimeNs / 1_000_000n)) };
        note(file);
        return file;
      };
      // The stock check counts a dated file that can't be opened as a rejected delivery.
      dated((await stat(path, { bigint: true })).mtimeNs);
      opened = await open(path);
      modified = (await opened.stat({ bigint: true })).mtimeNs;
      const file = dated(modified);
      if (file.updatedAt.getTime() > Date.now()) {
        throw new Error(
          `${path} was modified at ${file.updatedAt.toISOString()}, which is in the future; ` +
            "nothing was changed",
        );
      }
      return file;
    },
    read: async (_file, stage) => {
      stager = stage;
      const text = await opened!.readFile("utf8");
      // `cp -p` writes over the file it replaces, then sets its time.
      if ((await opened!.stat({ bigint: true })).mtimeNs !== modified) {
        throw new Error(`${path} was changed while it was being read; nothing was changed`);
      }
      lines = parseStockFile(JSON.parse(text));
    },
    save: async (tx, file) => {
      const write = await writeShopStock(
        tx,
        {
          shop: slug,
          source: STOCK_FILE_SOURCE,
          arrivedAt: file.updatedAt,
          lines: lines!,
        },
        { stage: stager },
      );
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
    close: async () => opened?.close(),
  };
}

// Loads one shop's stock arrival from a JSON file of its stock lines, dated by the file's
// modified time, in one import run. A file no newer than the last one loaded for the shop
// is logged unchanged and not read, unless `force` is set.
export async function importStockFile(
  db: ImportDb,
  slug: string,
  path: string,
  { force = false }: { force?: boolean } = {},
): Promise<RunOutcome<StockFileCounts>> {
  const source = stockFileSource(slug, path);
  try {
    return await runImport(db, source, { force });
  } finally {
    await source.close();
  }
}
