import { join } from "node:path";
import {
  peakMemoryMb,
  runImport,
  type ImportFlags,
  type ImportSource,
  type RunOutcome,
  type SourceFile,
} from "@/db/import-run";
import {
  saveSnapshot,
  SCRYFALL_SOURCE,
  SCRYFALL_STAGING,
  stagePrintings,
  type ScryfallCounts,
  type ScryfallSnapshot,
} from "@/db/scryfall";
import { drainRows, type ImportDb, type Stager } from "@/db/staging";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { fetchBulkListing, fetchSets, fetchSymbols, fetchTypeCatalogs, typeCounts } from "./api";
import { PrintingTally, readPrintings, type ReadingCounts } from "./printings";
import type { BulkListing } from "./shapes";

export interface ImportOptions extends ImportFlags {
  db: ImportDb;
  client: HttpClient;
}

export type ScryfallOutcome = RunOutcome<ScryfallCounts, ScryfallCounts>;

interface ScryfallFile extends Omit<ScryfallSnapshot, "cardFile"> {
  uri: string;
  updatedAt: Date;
  listing: BulkListing;
}

function scryfallReader(client: HttpClient) {
  const tally = new PrintingTally();
  return {
    tally,
    find: async (note?: (file: SourceFile) => void): Promise<ScryfallFile> => {
      const listing = await fetchBulkListing(client, "default_cards");
      const file = { uri: listing.jsonl_download_uri, updatedAt: new Date(listing.updated_at) };
      note?.(file);
      return {
        ...file,
        listing,
        sets: await fetchSets(client),
        symbols: await fetchSymbols(client),
        typeCatalogs: await fetchTypeCatalogs(client),
      };
    },
    read: (file: ScryfallFile, stage: Stager) =>
      withDownloadFolder("scryfall", async (folder) => {
        const path = join(folder, "default-cards.jsonl.gz");
        await client.download(file.uri, path, { bytes: file.listing.compressed_size });
        const setCodes = new Map(file.sets.map((set) => [set.id.toLowerCase(), set.code]));
        await stagePrintings(stage, readPrintings(path, tally, setCodes));
      }),
  };
}

function scryfallSource(
  client: HttpClient,
): ImportSource<ScryfallFile, ScryfallCounts, ScryfallCounts> {
  const { tally, find, read } = scryfallReader(client);
  return {
    name: SCRYFALL_SOURCE,
    staging: SCRYFALL_STAGING,
    find,
    read,
    save: (tx, file, flags) => saveSnapshot(tx, { ...file, cardFile: tally }, flags),
    saveUnchanged: (tx, file, flags) => saveSnapshot(tx, { ...file, cardFile: null }, flags),
    readSoFar: () => (tally.lines > 0 ? tally.summary() : {}),
  };
}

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
  types: Record<string, number>;
  setsNotListed: string[];
  peakMemoryMb: number;
}

export async function checkScryfall(client: HttpClient): Promise<CheckReport> {
  const { tally, find, read } = scryfallReader(client);
  const file = await find();
  await read(file, drainRows);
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
