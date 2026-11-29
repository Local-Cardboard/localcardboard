import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { connectForImport } from "@/db/client";
import { createHttpClient, type HttpClient } from "@/lib/http-client";
import { importPrices } from "@/lib/mtgjson/import";
import { importScryfall } from "@/lib/scryfall/import";
import { importTagFile } from "@/lib/scryfall/tag-import";
import type { DamagedImport, Damage, DamageWhen } from "./command";

// Run by runDamagedImport (test/command.ts) in a process of its own, with
// test/fake-downloads.ts answering its requests: one run of the import IMPORT names on
// the worker's database, each .gz file it downloads damaged as DAMAGE says, when
// DAMAGE_WHEN says: once the client has saved and checked it, before the import reads
// it, or once the import has read it, before it reads it again. Prints the run's outcome
// as JSON. A stream error nothing listens for stops this process instead, so the test
// sees it fail.
const damages: Record<Damage, (path: string) => void> = {
  missing: (path) => fs.rmSync(path),
  truncated: (path) => fs.truncateSync(path, Math.floor(fs.statSync(path).size / 2)),
};
const damage = process.env.DAMAGE ? damages[process.env.DAMAGE as Damage] : undefined;
const when = (process.env.DAMAGE_WHEN || "saved") as DamageWhen;

const network = createHttpClient();
const client: HttpClient = {
  ...network,
  async download(url, path, expected) {
    await network.download(url, path, expected);
    if (path.endsWith(".gz") && when === "saved") damage?.(path);
  },
};

// The Scryfall import reads its card file again when a printing ID is on more than one
// line (decision 143): the file is spoiled as it is opened the second time.
if (damage && when === "read once") {
  const open = fs.createReadStream;
  const opened = new Set<string>();
  fs.createReadStream = ((...args: Parameters<typeof open>) => {
    const path = String(args[0]);
    if (path.endsWith(".gz") && opened.has(path)) damage(path);
    opened.add(path);
    return open(...args);
  }) as typeof open;
  // The modules that import it by name, as gzipLines does, get this one too.
  syncBuiltinESMExports();
}
const db = connectForImport();

const imports: Record<DamagedImport, () => Promise<unknown>> = {
  scryfall: () => importScryfall({ db, client }),
  "function tags": () => importTagFile({ kind: "function", db, client }),
  prices: () => importPrices({ db, client }),
};
console.log(JSON.stringify(await imports[process.env.IMPORT as DamagedImport]()));
