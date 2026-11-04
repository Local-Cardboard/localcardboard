import { join } from "node:path";
import { peakMemoryMb, runImport, type ImportSource, type RunOutcome } from "@/db/import-run";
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
import { PrintingTally, readPrintings, type ReadingCounts, type StagedPrinting } from "./printings";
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

// The Scryfall snapshot reader, the one place that reads Scryfall's files, for the run
// and `--check` alike. `find` fetches the bulk-data listing, sets, card symbols and type
// catalogs; `read` downloads the card file and hands its printings, streamed through the
// tally, to `take`, which must read them all. M5's symbol copy downloads new or redrawn
// symbols here (decision 48).
function scryfallReader(client: ScryfallClient) {
  const tally = new PrintingTally();
  return {
    tally,
    find: async (): Promise<ScryfallFile> => {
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
    read: (file: ScryfallFile, take: (printings: AsyncIterable<StagedPrinting>) => Promise<void>) =>
      withDownloadFolder("scryfall", async (folder) => {
        const path = join(folder, "default-cards.jsonl.gz");
        await client.download(file.uri, path, { bytes: file.listing.compressed_size });
        await take(readPrintings(path, tally));
      }),
  };
}

// Scryfall as a source of the import run. Its file is the Default Cards file, so one
// no newer than the newest loaded is left undownloaded, but its sets, symbols and types
// are still refreshed. Reading streams the card file's printings into staging; saving
// takes the whole snapshot in one call.
function scryfallSource(
  client: ScryfallClient,
): ImportSource<ScryfallFile, ScryfallCounts, ScryfallCounts> {
  const reader = scryfallReader(client);
  const { tally } = reader;
  return {
    name: SCRYFALL_SOURCE,
    staging: SCRYFALL_STAGING,
    find: reader.find,
    read: (db, file) => reader.read(file, (printings) => stagePrintings(db, printings)),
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

// `--check`: the run's own reader against the real file, its printings drained instead
// of staged, and nothing written to the database.
export async function checkScryfall(client: ScryfallClient): Promise<CheckReport> {
  const { tally, find, read } = scryfallReader(client);
  const file = await find();
  await read(file, async (printings) => {
    for await (const printing of printings) void printing;
  });
  const listed = new Set(file.sets.map((set) => set.code));
  return {
    fileUri: file.uri,
    fileUpdatedAt: file.listing.updated_at,
    compressedBytes: file.listing.compressed_size,
    ...tally.summary(),
    sets: file.sets.length,
    symbols: file.symbols.length,
    types: typeCounts(file.typeCatalogs),
    setsNotListed: [...tally.setCodes].filter((code) => !listed.has(code)).sort(),
    peakMemoryMb: peakMemoryMb(),
  };
}
