import { BrakeError, logRun, newestLoadedFileDate } from "@/db/import-run";
import type { Db } from "@/db/query";
import { createStaging, dropStaging, toRows, type RowStager } from "@/db/staging";
import {
  applyTags,
  keepSkippedTags,
  TAG_SOURCES,
  TAG_STAGING,
  tagsStoredAsOtherKind,
  type TagCounts,
} from "@/db/tags";
import { fetchBulkListing } from "./api";
import type { ScryfallClient } from "./client";
import { readTags, TAG_FILES, TAG_KINDS, TagTally, withDownloadedFile, type TagKind } from "./tags";

export interface TagImportOptions {
  // Which file: function tags (Oracle Tags) or art tags (Art Tags).
  kind: TagKind;
  // Must be a single connection: staging uses temporary tables.
  db: Db;
  client: ScryfallClient;
  stageRows: RowStager;
  // Load the file even if it isn't newer than the newest one of its kind loaded.
  force?: boolean;
  // Let a run past the safety brake, after a person has checked the removals.
  allowMissing?: boolean;
}

export type TagImportResult =
  | { status: "succeeded"; fileUri: string; counts: TagCounts }
  | { status: "unchanged"; fileUri: string };

// One tag file's load. A file no newer than the newest of its kind loaded is skipped,
// before downloading it, and logged as unchanged. Otherwise the file streams from disk
// into staging, then is applied in one transaction (decision 35): all of it or nothing,
// the safety brake's stop included. A failed run is still logged in import_run, then
// the error is thrown on (decision 34).
export async function importTagFile(options: TagImportOptions): Promise<TagImportResult> {
  const { kind, db, client } = options;
  const startedAt = new Date();
  const tally = new TagTally();
  let file: { uri: string; updatedAt: Date } | undefined;

  try {
    const listing = await fetchBulkListing(client, TAG_FILES[kind].bulkType);
    const current = { uri: listing.jsonl_download_uri, updatedAt: new Date(listing.updated_at) };
    file = current;

    const newest = await newestLoadedFileDate(db, TAG_SOURCES[kind]);
    if (!options.force && newest && current.updatedAt.getTime() <= newest.getTime()) {
      await logRun(db, {
        source: TAG_SOURCES[kind],
        status: "unchanged",
        startedAt,
        fileUri: current.uri,
        fileUpdatedAt: current.updatedAt,
        counts: {},
      });
      return { status: "unchanged", fileUri: current.uri };
    }

    const counts = await withDownloadedFile(client, listing, async (path) => {
      await createStaging(db, TAG_STAGING);
      await options.stageRows(
        db,
        TAG_STAGING.tags,
        toRows(readTags(kind, path, tally), (tag) => [tag.id, JSON.stringify(tag)]),
      );
      for (const other of await tagsStoredAsOtherKind(db, kind)) {
        tally.skipRead(
          other.id,
          `tag ID stored as ${other.kind === "art" ? "an" : "a"} ${other.kind} tag`,
        );
      }
      await keepSkippedTags(db, kind, tally.oddRecords);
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

// How one file's run ended, when both files run: a failed one carries its message.
export type TagFileOutcome = TagImportResult | { status: "failed"; error: string };

// Both tag files, function tags first. Each is its own run, all or nothing with its own
// run-log entry, so one failing leaves the other's load in place (decision 72).
export async function importTagFiles(
  options: Omit<TagImportOptions, "kind">,
): Promise<Record<TagKind, TagFileOutcome>> {
  const outcomes: Partial<Record<TagKind, TagFileOutcome>> = {};
  for (const kind of TAG_KINDS) {
    try {
      outcomes[kind] = await importTagFile({ ...options, kind });
    } catch (error) {
      outcomes[kind] = {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return outcomes as Record<TagKind, TagFileOutcome>;
}
