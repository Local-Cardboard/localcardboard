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
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import type { OddRecord } from "@/lib/odd-records";
import { fetchBulkListing } from "./api";
import { TAG_KINDS, type BulkListing, type TagKind } from "./shapes";
import { readTags, TAG_FILES, TagTally } from "./tags";

export interface TagImportOptions extends ImportFlags {
  kind: TagKind;
  db: ImportDb;
  client: HttpClient;
}

export type TagFileOutcome = RunOutcome<TagCounts>;

interface TagFile {
  uri: string;
  updatedAt: Date;
  listing: BulkListing;
}

function tagReader(kind: TagKind, client: HttpClient) {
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
        const tags = readTags(kind, path, tally);
        await stage(
          TAG_STAGING.tags,
          toRows(tags, (tag) => [tag.id, JSON.stringify(tag)]),
        );
      }),
  };
}

function tagSource(kind: TagKind, client: HttpClient): ImportSource<TagFile, TagCounts> {
  const { tally, find, read } = tagReader(kind, client);
  return {
    name: TAG_FILES[kind].source,
    staging: TAG_STAGING,
    find,
    read,
    save: async (tx, _file, { allowMissing }) => {
      const counts = await applyTags(tx, { kind, allowMissing, tally });
      const changed =
        counts.tagsAdded ||
        counts.tagsChanged ||
        counts.tagsRemoved ||
        counts.taggingsAdded ||
        counts.taggingsRemoved;
      return { counts, refresh: changed ? "full" : null };
    },
    readSoFar: () => (tally.lines > 0 ? tally.summary() : {}),
  };
}

export function importTagFile(options: TagImportOptions): Promise<TagFileOutcome> {
  const { kind, db, client, ...flags } = options;
  return runImport(db, tagSource(kind, client), flags);
}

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
  oddRecords: readonly OddRecord[];
}

export type TagCheckReport = Record<TagKind, TagFileReport> & { peakMemoryMb: number };

export async function checkTags(client: HttpClient): Promise<TagCheckReport> {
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
