import { basename, join } from "node:path";
import {
  peakMemoryMb,
  runImport,
  type ImportFlags,
  type ImportSource,
  type RunOutcome,
} from "@/db/import-run";
import { drainRows, toRows, type ImportDb, type Stager } from "@/db/staging";
import { applyTags, TAG_STAGING, type TagCounts } from "@/db/tags";
import { withDownloadFolder } from "@/lib/http-client";
import type { OddRecord } from "@/lib/odd-records";
import { fetchBulkListing } from "./api";
import type { ScryfallClient } from "./client";
import { TAG_KINDS, type BulkListing, type TagKind } from "./shapes";
import { readTags, TAG_FILES, TagTally } from "./tags";

export interface TagImportOptions extends ImportFlags {
  // Which file: function tags (Oracle Tags) or art tags (Art Tags).
  kind: TagKind;
  db: ImportDb;
  client: ScryfallClient;
}

export type TagFileOutcome = RunOutcome<TagCounts>;

interface TagFile {
  uri: string;
  updatedAt: Date;
  listing: BulkListing;
}

// The import and --check share this reader. Only the database save can detect
// tag IDs already stored under the other kind.
function tagReader(kind: TagKind, client: ScryfallClient) {
  const tally = new TagTally();
  return {
    tally,
    find: async (): Promise<TagFile> => {
      const listing = await fetchBulkListing(client, TAG_FILES[kind].bulkType);
      return { uri: listing.jsonl_download_uri, updatedAt: new Date(listing.updated_at), listing };
    },
    read: (file: TagFile, stage: Stager) =>
      withDownloadFolder("tags", async (folder) => {
        const path = join(folder, basename(new URL(file.uri).pathname));
        await client.download(file.uri, path, { bytes: file.listing.compressed_size });
        await stageTagFile(stage, kind, path, tally);
      }),
  };
}

function tagSource(kind: TagKind, client: ScryfallClient): ImportSource<TagFile, TagCounts> {
  const reader = tagReader(kind, client);
  const { tally } = reader;
  return {
    name: TAG_FILES[kind].source,
    staging: TAG_STAGING,
    find: reader.find,
    read: reader.read,
    save: (tx, _file, { allowMissing }) => applyTags(tx, { kind, allowMissing, tally }),
    readSoFar: () => (tally.lines > 0 ? tally.summary() : {}),
  };
}

async function stageTagFile(
  stage: Stager,
  kind: TagKind,
  path: string,
  tally: TagTally,
): Promise<void> {
  await stage(
    TAG_STAGING.tags,
    toRows(readTags(kind, path, tally), (tag) => [tag.id, JSON.stringify(tag)]),
  );
}

// One tag file's load, its own run (decision 72).
export function importTagFile(options: TagImportOptions): Promise<TagFileOutcome> {
  const { kind, db, client, ...flags } = options;
  return runImport(db, tagSource(kind, client), flags);
}

// Both tag files, function tags first. Each is its own run, all or nothing with its own
// run-log entry, so one failing leaves the other's load in place (decision 72).
export async function importTagFiles(
  options: Omit<TagImportOptions, "kind">,
): Promise<Record<TagKind, TagFileOutcome>> {
  const outcomes: Partial<Record<TagKind, TagFileOutcome>> = {};
  for (const kind of TAG_KINDS) outcomes[kind] = await importTagFile({ ...options, kind });
  return outcomes as Record<TagKind, TagFileOutcome>;
}

interface TagFileReport {
  fileUri: string;
  fileUpdatedAt: string;
  compressedBytes: number;
  tags: number;
  taggings: number;
  // The lines skipped as odd records (decision 39).
  oddRecords: readonly OddRecord[];
}

export type TagCheckReport = Record<TagKind, TagFileReport> & { peakMemoryMb: number };

// `--check`: each file's run reader in turn, function tags first, its tags drained
// instead of staged, and nothing written to the database.
export async function checkTags(client: ScryfallClient): Promise<TagCheckReport> {
  const files: Partial<Record<TagKind, TagFileReport>> = {};
  for (const kind of TAG_KINDS) {
    const { tally, find, read } = tagReader(kind, client);
    const file = await find();
    await read(file, drainRows);
    files[kind] = {
      fileUri: file.uri,
      fileUpdatedAt: file.listing.updated_at,
      compressedBytes: file.listing.compressed_size,
      tags: tally.tags,
      taggings: tally.taggings,
      oddRecords: tally.oddRecords,
    };
  }
  return {
    ...(files as Record<TagKind, TagFileReport>),
    peakMemoryMb: peakMemoryMb(),
  };
}
