import { join } from "node:path";
import { runImport, type ImportSource, type RunOutcome } from "@/db/import-run";
import {
  saveSnapshot,
  SCRYFALL_SOURCE,
  SCRYFALL_STAGING,
  stagePrintings,
  type ScryfallCounts,
  type ScryfallSnapshot,
} from "@/db/scryfall";
import type { ImportDb } from "@/db/staging";
import { withDownloadFolder } from "@/lib/http-client";
import { fetchBulkListing, fetchSets, fetchSymbols, fetchTypeCatalogs, typeCounts } from "./api";
import type { ScryfallClient } from "./client";
import { PrintingTally, readPrintings, type ReadingCounts } from "./printings";
import type { BulkListing } from "./shapes";

export interface ImportOptions {
  db: ImportDb;
  client: ScryfallClient;
  // Load the card file even if it isn't newer than the newest one loaded.
  force?: boolean;
  // Let a run past the safety brake, after a person has checked the removals.
  allowMissing?: boolean;
}

// How a run ended. An unchanged card file's run still refreshed sets, symbols and types.
export type ScryfallOutcome = RunOutcome<ScryfallCounts, ScryfallCounts>;

// The card file a run found, with the set list, card symbols and type catalogs, all
// fetched and shape-checked before anything is downloaded.
interface ScryfallFile extends Omit<ScryfallSnapshot, "cardFile"> {
  uri: string;
  updatedAt: Date;
  listing: BulkListing;
}

// Scryfall as a source of the import run. Its file is the Default Cards file, so one
// no newer than the newest loaded is left undownloaded, but its sets, symbols and types
// are still refreshed. Reading downloads the card file and streams its printings
// through the tally into staging; saving takes the whole snapshot in one call.
function scryfallSource(
  client: ScryfallClient,
): ImportSource<ScryfallFile, ScryfallCounts, ScryfallCounts> {
  const tally = new PrintingTally();
  return {
    name: SCRYFALL_SOURCE,
    staging: SCRYFALL_STAGING,
    find: async () => {
      const listing = await fetchBulkListing(client, "default_cards");
      return {
        uri: listing.jsonl_download_uri,
        updatedAt: new Date(listing.updated_at),
        listing,
        sets: await fetchSets(client),
        symbols: await fetchSymbols(client),
        typeCatalogs: await fetchTypeCatalogs(client),
      };
    },
    read: (db, file) =>
      withDownloadFolder("scryfall", async (folder) => {
        const path = join(folder, "default-cards.jsonl.gz");
        await client.download(file.uri, path, { bytes: file.listing.compressed_size });
        await stagePrintings(db, readPrintings(path, tally));
      }),
    save: (tx, file, flags) => saveSnapshot(tx, { ...file, cardFile: tally }, flags),
    saveUnchanged: (tx, file, flags) => saveSnapshot(tx, { ...file, cardFile: null }, flags),
    readSoFar: () => (tally.lines > 0 ? tally.summary() : {}),
  };
}

// One run of `npm run import:scryfall`, through the import run: either everything is
// applied or nothing is, and every run is logged. A failure is returned, not thrown.
export function importScryfall(options: ImportOptions): Promise<ScryfallOutcome> {
  const { db, client, ...flags } = options;
  return runImport(db, scryfallSource(client), flags);
}

export interface CheckReport extends ReadingCounts {
  fileUri: string;
  fileUpdatedAt: string;
  compressedBytes: number;
  sets: number;
  symbols: number;
  // How many types each type catalog holds.
  types: Record<string, number>;
  // Set codes used by printings but missing from the set list.
  setsNotListed: string[];
  peakMemoryMb: number;
}

// `--check`: every step against the real file except writing to the database.
export async function checkScryfall(client: ScryfallClient): Promise<CheckReport> {
  const listing = await fetchBulkListing(client, "default_cards");
  const sets = await fetchSets(client);
  const symbols = await fetchSymbols(client);
  const typeCatalogs = await fetchTypeCatalogs(client);
  const tally = new PrintingTally();
  await withDownloadFolder("scryfall", async (folder) => {
    const path = join(folder, "default-cards.jsonl.gz");
    await client.download(listing.jsonl_download_uri, path, { bytes: listing.compressed_size });
    for await (const printing of readPrintings(path, tally)) void printing;
  });
  const listed = new Set(sets.map((set) => set.code));
  return {
    fileUri: listing.jsonl_download_uri,
    fileUpdatedAt: listing.updated_at,
    compressedBytes: listing.compressed_size,
    ...tally.summary(),
    sets: sets.length,
    symbols: symbols.length,
    types: typeCounts(typeCatalogs),
    setsNotListed: [...tally.setCodes].filter((code) => !listed.has(code)).sort(),
    // maxRSS is in kilobytes.
    peakMemoryMb: Math.round(process.resourceUsage().maxRSS / 1024),
  };
}
