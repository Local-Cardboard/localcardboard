import { BrakeError, logRun } from "@/db/import-run";
import type { Db } from "@/db/query";
import { createStaging, dropStaging, toRows, type RowStager } from "@/db/staging";
import { applyTags, TAG_SOURCES, TAG_STAGING, type TagCounts } from "@/db/tags";
import { fetchBulkListing } from "./api";
import type { ScryfallClient } from "./client";
import { readTags, TAG_FILES, TagTally, withDownloadedFile, type TagKind } from "./tags";

export interface TagImportOptions {
  // Which file: function tags (Oracle Tags) or art tags (Art Tags).
  kind: TagKind;
  // Must be a single connection: staging uses temporary tables.
  db: Db;
  client: ScryfallClient;
  stageRows: RowStager;
  // Let a run past the safety brake, after a person has checked the removals.
  allowMissing?: boolean;
}

export interface TagImportResult {
  status: "succeeded";
  fileUri: string;
  counts: TagCounts;
}

// One tag file's load. The file streams from disk into staging, then is applied in one
// transaction (decision 35): all of it or nothing, the safety brake's stop included. A failed run is still logged in
// import_run, then the error is thrown on (decision 34).
export async function importTagFile(options: TagImportOptions): Promise<TagImportResult> {
  const { kind, db, client } = options;
  const startedAt = new Date();
  const tally = new TagTally();
  let file: { uri: string; updatedAt: Date } | undefined;

  try {
    const listing = await fetchBulkListing(client, TAG_FILES[kind].bulkType);
    const current = { uri: listing.jsonl_download_uri, updatedAt: new Date(listing.updated_at) };
    file = current;
    const counts = await withDownloadedFile(client, listing, async (path) => {
      await createStaging(db, TAG_STAGING);
      await options.stageRows(
        db,
        TAG_STAGING.tags,
        toRows(readTags(kind, path, tally), (tag) => [tag.id, JSON.stringify(tag)]),
      );
      return applyTags(db, {
        kind,
        allowMissing: options.allowMissing ?? false,
        run: {
          startedAt,
          fileUri: current.uri,
          fileUpdatedAt: current.updatedAt,
          reading: tally.summary(),
        },
      });
    });
    return { status: "succeeded", fileUri: current.uri, counts };
  } catch (error) {
    await logRun(db, {
      source: TAG_SOURCES[kind],
      status: "failed",
      startedAt,
      fileUri: file?.uri,
      fileUpdatedAt: file?.updatedAt,
      counts: {
        ...(tally.lines > 0 ? tally.summary() : {}),
        // A run the brake stopped logs the removals it would have made.
        ...(error instanceof BrakeError ? error.counts : {}),
      },
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    await dropStaging(db, TAG_STAGING).catch(() => {});
  }
}
