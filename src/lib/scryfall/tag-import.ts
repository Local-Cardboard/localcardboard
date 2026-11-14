import { runImport, type ImportFlags, type ImportSource, type RunOutcome } from "@/db/import-run";
import { toRows, type ImportDb } from "@/db/staging";
import { applyTags, TAG_STAGING, type TagCounts } from "@/db/tags";
import { fetchBulkListing } from "./api";
import type { ScryfallClient } from "./client";
import { TAG_KINDS, type BulkListing, type TagKind } from "./shapes";
import { downloadTagFile, readTags, TAG_FILES, TagTally } from "./tags";

export interface TagImportOptions extends ImportFlags {
  // Which file: function tags (Oracle Tags) or art tags (Art Tags).
  kind: TagKind;
  db: ImportDb;
  client: ScryfallClient;
}

// How one tag file's run ended.
export type TagFileOutcome = RunOutcome<TagCounts>;

interface TagFile {
  uri: string;
  updatedAt: Date;
  listing: BulkListing;
}

// One tag file as a source of the import run. Its file is found in Scryfall's bulk-data
// list, so a file no newer than the newest of its kind loaded is skipped before it is
// downloaded. Reading streams it from disk into staging; saving applies it, skipping
// first the tags stored as the other kind.
function tagSource(kind: TagKind, client: ScryfallClient): ImportSource<TagFile, TagCounts> {
  const tally = new TagTally();
  return {
    name: TAG_FILES[kind].source,
    staging: TAG_STAGING,
    find: async () => {
      const listing = await fetchBulkListing(client, TAG_FILES[kind].bulkType);
      return { uri: listing.jsonl_download_uri, updatedAt: new Date(listing.updated_at), listing };
    },
    read: (db, file) =>
      downloadTagFile(client, file.listing, (path) => stageTagFile(db, kind, path, tally)),
    save: (tx, _file, { allowMissing }) => applyTags(tx, { kind, allowMissing, tally }),
    readSoFar: () => (tally.lines > 0 ? tally.summary() : {}),
  };
}

// Streams a downloaded tag file into staging through the tally. It asks the database
// nothing: the save finds the tags stored as the other kind.
export async function stageTagFile(
  db: ImportDb,
  kind: TagKind,
  path: string,
  tally: TagTally,
): Promise<void> {
  await db.stageRows(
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
