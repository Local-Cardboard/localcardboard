import { join } from "node:path";
import {
  peakMemoryMb,
  runImport,
  type ImportFlags,
  type ImportSource,
  type RunOutcome,
  type SourceFile,
} from "@/db/import-run";
import type { Db } from "@/db/query";
import {
  loadKnownPrintingHashes,
  saveSnapshot,
  SCRYFALL_SOURCE,
  SCRYFALL_STAGING,
  stagePrintings,
  type ScryfallCounts,
  type ScryfallSnapshot,
} from "@/db/scryfall";
import { drainRows, type ImportDb, type Stager } from "@/db/staging";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { fetchBulkListing, fetchSets, fetchTypeCatalogs, typeCounts } from "./api";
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
  setCodes: ReadonlyMap<string, string>;
  loadKnownHashes?: () => Promise<Map<string, string>>;
}

function scryfallReader(client: HttpClient) {
  const tally = new PrintingTally();
  return {
    tally,
    find: async (note?: (file: SourceFile) => void, db?: Db): Promise<ScryfallFile> => {
      const listing = await fetchBulkListing(client, "default_cards");
      const file = { uri: listing.jsonl_download_uri, updatedAt: new Date(listing.updated_at) };
      note?.(file);
      const sets = await fetchSets(client);
      const setCodes = new Map(sets.map((set) => [set.id.toLowerCase(), set.code]));
      return {
        ...file,
        listing,
        sets,
        setCodes,
        typeCatalogs: await fetchTypeCatalogs(client),
        loadKnownHashes: db ? () => loadKnownPrintingHashes(db, setCodes) : undefined,
      };
    },
    read: (file: ScryfallFile, stage: Stager) =>
      withDownloadFolder("scryfall", async (folder) => {
        const path = join(folder, "default-cards.jsonl.gz");
        // Overlap loading known printing hashes from Postgres with downloading the bulk file.
        // Wait for both to settle so folder cleanup never races with an in-flight download.
        const [downloadResult, hashesResult] = await Promise.allSettled([
          client.download(file.uri, path, { bytes: file.listing.compressed_size }),
          file.loadKnownHashes ? file.loadKnownHashes() : Promise.resolve(undefined),
        ]);
        const knownHashes = hashesResult.status === "fulfilled" ? hashesResult.value : undefined;
        try {
          if (downloadResult.status === "rejected") throw downloadResult.reason;
          if (hashesResult.status === "rejected") throw hashesResult.reason;
          await stagePrintings(stage, readPrintings(path, tally, file.setCodes, knownHashes));
        } finally {
          knownHashes?.clear();
        }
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
    types: typeCounts(file.typeCatalogs),
    setsNotListed: [...tally.setCodes].filter((code) => !listed.has(code)).sort(),
    peakMemoryMb: peakMemoryMb(),
  };
}
