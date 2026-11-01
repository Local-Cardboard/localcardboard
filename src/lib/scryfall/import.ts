import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logRun, newestLoadedFileDate } from "@/db/import-run";
import type { Db } from "@/db/query";
import {
  applyStaged,
  keepSkippedPrintings,
  SCRYFALL_SOURCE,
  SCRYFALL_STAGING,
  stageSets,
  stageSymbols,
  type ScryfallCounts,
} from "@/db/scryfall";
import { createStaging, dropStaging, toRows, type RowStager } from "@/db/staging";
import { fetchBulkListing, fetchSets, fetchSymbols, fetchTypeCatalogs, typeCounts } from "./api";
import type { ScryfallClient } from "./client";
import { PrintingTally, readPrintings, type ReadingCounts } from "./printings";

export interface ImportOptions {
  // Must be a single connection: staging uses temporary tables.
  db: Db;
  client: ScryfallClient;
  stageRows: RowStager;
  // Load the card file even if it isn't newer than the newest one loaded.
  force?: boolean;
  // Let a run past the safety brake, after a person has checked the removals.
  allowMissing?: boolean;
}

export interface ImportResult {
  status: "succeeded" | "unchanged";
  fileUri: string;
  counts: ScryfallCounts;
}

// One run of `npm run import:scryfall`. Either everything is applied or nothing is;
// a failed run is still logged in import_run, then the error is thrown on.
export async function importScryfall(options: ImportOptions): Promise<ImportResult> {
  const { db, client } = options;
  const startedAt = new Date();
  const tally = new PrintingTally();
  let file: { uri: string; updatedAt: Date } | undefined;
  let workDir: string | undefined;

  try {
    const listing = await fetchBulkListing(client, "default_cards");
    file = { uri: listing.jsonl_download_uri, updatedAt: new Date(listing.updated_at) };
    const sets = await fetchSets(client);
    const symbols = await fetchSymbols(client);
    const typeCatalogs = await fetchTypeCatalogs(client);

    // Only a newer file is loaded: a stale listing of an older one is skipped.
    const newest = await newestLoadedFileDate(db, SCRYFALL_SOURCE);
    const loadPrintings = options.force || !newest || file.updatedAt.getTime() > newest.getTime();

    await createStaging(db, SCRYFALL_STAGING);
    await stageSets(db, sets);
    await stageSymbols(db, symbols);
    if (loadPrintings) {
      // Download first, so the database never waits on a slow or broken download.
      workDir = await mkdtemp(join(tmpdir(), "localcardboard-scryfall-"));
      const path = join(workDir, "default-cards.jsonl.gz");
      await client.download(file.uri, path, { bytes: listing.compressed_size });
      await options.stageRows(
        db,
        SCRYFALL_STAGING.printings,
        toRows(readPrintings(path, tally), (printing) => [printing.id, printing.json]),
      );
      await keepSkippedPrintings(db, tally.oddRecords);
    }

    const counts = await applyStaged(db, {
      loadPrintings,
      allowMissing: options.allowMissing ?? false,
      digitalKeywords: [...tally.digitalKeywords],
      typeCatalogs,
      run: {
        startedAt,
        fileUri: file.uri,
        fileUpdatedAt: file.updatedAt,
        reading: loadPrintings ? tally.summary() : {},
      },
    });
    return { status: loadPrintings ? "succeeded" : "unchanged", fileUri: file.uri, counts };
  } catch (error) {
    await logRun(db, {
      source: SCRYFALL_SOURCE,
      status: "failed",
      startedAt,
      fileUri: file?.uri,
      fileUpdatedAt: file?.updatedAt,
      counts: tally.lines > 0 ? tally.summary() : {},
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true });
    await dropStaging(db, SCRYFALL_STAGING).catch(() => {});
  }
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
  const workDir = await mkdtemp(join(tmpdir(), "localcardboard-scryfall-"));
  const tally = new PrintingTally();
  try {
    const path = join(workDir, "default-cards.jsonl.gz");
    await client.download(listing.jsonl_download_uri, path, { bytes: listing.compressed_size });
    for await (const printing of readPrintings(path, tally)) void printing;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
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
