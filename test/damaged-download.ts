import { rm, stat, truncate } from "node:fs/promises";
import { connectForImport } from "@/db/client";
import { createHttpClient, type HttpClient } from "@/lib/http-client";
import { importPrices } from "@/lib/mtgjson/import";
import { importScryfall } from "@/lib/scryfall/import";
import { importTagFile } from "@/lib/scryfall/tag-import";
import type { DamagedImport, Damage } from "./command";

// Run by runDamagedImport (test/command.ts) in a process of its own, with
// test/fake-downloads.ts answering its requests: one run of the import IMPORT names on
// the worker's database, each .gz file it downloads damaged as DAMAGE says once the
// client has saved and checked it, before the import reads it. Prints the run's outcome
// as JSON. A stream error nothing listens for stops this process instead, so the test
// sees it fail.
const damages: Record<Damage, (path: string) => Promise<void>> = {
  missing: (path) => rm(path),
  truncated: async (path) => truncate(path, Math.floor((await stat(path)).size / 2)),
};
const damage = process.env.DAMAGE ? damages[process.env.DAMAGE as Damage] : undefined;

const network = createHttpClient();
const client: HttpClient = {
  ...network,
  async download(url, path, expected) {
    await network.download(url, path, expected);
    if (path.endsWith(".gz")) await damage?.(path);
  },
};
const db = connectForImport();

const imports: Record<DamagedImport, () => Promise<unknown>> = {
  scryfall: () => importScryfall({ db, client }),
  "function tags": () => importTagFile({ kind: "function", db, client }),
  prices: () => importPrices({ db, client }),
};
console.log(JSON.stringify(await imports[process.env.IMPORT as DamagedImport]()));
