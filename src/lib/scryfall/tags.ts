import { createReadStream } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { z } from "zod";
import { peakMemoryMb } from "@/db/import-run";
import { withDownloadFolder } from "@/lib/http-client";
import { fileName, OddRecordList, type OddRecord } from "@/lib/odd-records";
import { describeProblem } from "@/lib/parse";
import { fetchBulkListing } from "./api";
import type { ScryfallClient } from "./client";
import {
  isScryfallId,
  scryfallId,
  TAG_KINDS,
  type BulkFileType,
  type BulkListing,
  type TagKind,
} from "./shapes";

// One tag as we read it. Taggings' weights and annotations are read past and not
// kept (decision 72).
export interface TagRead {
  id: string;
  kind: TagKind;
  slug: string;
  label: string;
  aliases: string[];
  description: string | null;
  parentIds: string[];
  childIds: string[];
  // What it is attached to: oracle IDs for a function tag, illustration IDs for an art tag.
  taggings: string[];
}

// Scryfall's Tags page lets these lists be null, though the files hold [] (research
// note §3.1); either reads as empty (decision 72).
const idList = z.array(scryfallId).nullish();

// A tagging carries the ID of its own file's kind only; the other key is left out,
// though the Tags page lets it be null. Weight and annotation pass unchecked.
const otherKind = z.null({ error: "belongs in the other tag file" }).optional();
const functionTagging = z
  .looseObject({ oracle_id: scryfallId, illustration_id: otherKind })
  .transform((tagging) => tagging.oracle_id);
const artTagging = z
  .looseObject({ illustration_id: scryfallId, oracle_id: otherKind })
  .transform((tagging) => tagging.illustration_id);

interface TagFile {
  // Its type in Scryfall's bulk-data list, and its name there.
  bulkType: BulkFileType;
  name: string;
  // The `type` each of its tag lines carries.
  lineType: string;
  // One of its taggings, read as the ID it tags.
  tagging: z.ZodType<string>;
  // Its run log's source: each file has its own, so it is skipped, braked and failed
  // on its own (decision 72).
  source: string;
  // The tagging column its taggings fill.
  taggedColumn: "oracle_id" | "illustration_id";
  // How a message names one tag of this kind.
  oneTag: string;
}

// What differs between Scryfall's two tag files, by the kind of tag each holds: its
// Oracle Tags file holds function tags, tagging oracle IDs; its Art Tags file holds art
// tags, tagging illustration IDs (research note §1, §3).
export const TAG_FILES = {
  function: {
    bulkType: "oracle_tags",
    name: "Oracle Tags",
    lineType: "oracle",
    tagging: functionTagging,
    source: "scryfall-function-tags",
    taggedColumn: "oracle_id",
    oneTag: "a function tag",
  },
  art: {
    bulkType: "art_tags",
    name: "Art Tags",
    lineType: "illustration",
    tagging: artTagging,
    source: "scryfall-art-tags",
    taggedColumn: "illustration_id",
    oneTag: "an art tag",
  },
} as const satisfies Record<TagKind, TagFile>;

function tagLineShape(kind: TagKind) {
  const file = TAG_FILES[kind];
  return z
    .looseObject({
      object: z.literal("tag"),
      id: scryfallId,
      slug: z.string().min(1),
      label: z.string().min(1),
      type: z.literal(file.lineType),
      description: z.string().nullish(),
      parent_ids: idList,
      child_ids: idList,
      aliases: z.array(z.string()).nullish(),
      taggings: z.array(file.tagging),
    })
    .transform((line): TagRead => ({
      id: line.id,
      kind,
      slug: line.slug,
      label: line.label,
      aliases: line.aliases ?? [],
      description: line.description ?? null,
      parentIds: line.parent_ids ?? [],
      childIds: line.child_ids ?? [],
      taggings: line.taggings,
    }));
}

const tagLineShapes = { function: tagLineShape("function"), art: tagLineShape("art") };

export type TagLineResult = { tag: TagRead } | { odd: Omit<OddRecord, "file"> };

// One line of a tag file: one tag, with its taggings, through the shape check. A
// line that fails it is an odd record (decision 39), carrying the tag's ID when it
// shows one.
export function processTagLine(kind: TagKind, line: string, lineNumber: number): TagLineResult {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { odd: { line: lineNumber, problem: "not valid JSON" } };
  }
  const result = tagLineShapes[kind].safeParse(value);
  if (result.success) return { tag: result.data };
  const rawId = (value as { id?: unknown } | null)?.id;
  return {
    odd: {
      line: lineNumber,
      ...(isScryfallId(rawId) ? { id: rawId } : {}),
      problem: describeProblem(result.error),
    },
  };
}

// What a run read from one tag file. Its tags and taggings are those the run applies:
// a tag skipped as an odd record after it was read isn't counted.
export class TagTally {
  lines = 0;
  tags = 0;
  taggings = 0;
  readonly odd = new OddRecordList();
  // Each tag ID read, with where and how many taggings: a few thousand IDs.
  private readonly read = new Map<
    string,
    { file: string; line: number; taggings: number; skipped: boolean }
  >();

  // Counts a tag read from a line.
  count(tag: TagRead, file: string, line: number): void {
    this.read.set(tag.id, { file, line, taggings: tag.taggings.length, skipped: false });
    this.tags += 1;
    this.taggings += tag.taggings.length;
  }

  get oddRecords() {
    return this.odd.records;
  }

  // The line a tag ID was first read on.
  lineOf(id: string): number | undefined {
    return this.read.get(id)?.line;
  }

  // Whether any line held a tag, skipped or not.
  get anyRead(): boolean {
    return this.read.size > 0;
  }

  // Lists an odd record; more than 10 fail the run (decision 39). A tag already read
  // under its ID is skipped with it, so it no longer counts as read.
  skip(odd: OddRecord): void {
    this.odd.add(odd);
    const read = odd.id === undefined ? undefined : this.read.get(odd.id);
    if (!read || read.skipped) return;
    read.skipped = true;
    this.tags -= 1;
    this.taggings -= read.taggings;
  }

  // Skips a tag already read, as an odd record on the line it was read from.
  skipRead(id: string, problem: string): void {
    const read = this.read.get(id);
    if (!read) throw new Error(`tag ${id} wasn't read`);
    this.skip({ file: read.file, line: read.line, id, problem });
  }

  summary() {
    return {
      lines: this.lines,
      tags: this.tags,
      taggings: this.taggings,
      oddRecords: this.oddRecords,
    };
  }
}

// Streams a tag file (.jsonl.gz) one tag at a time from disk, so a line of over
// 1 MB is fine and memory stays flat however big the file is (decision 35). A file
// that isn't one tag per line, or holds no tags, has changed format and fails the
// run. A line failing the shape check is an odd record, skipped and listed; more than
// 10 fail the run (decisions 39, 72). So is a second line with a tag ID already read:
// it isn't known which line is right, so the run keeps that tag as stored, and the
// tally stops counting the first line.
export async function* readTags(
  kind: TagKind,
  path: string,
  tally: TagTally,
): AsyncGenerator<TagRead> {
  const file = fileName(path);
  const odd = (record: Omit<OddRecord, "file">) => tally.skip({ file, ...record });
  const lines = createInterface({
    input: createReadStream(path).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (line.trim() === "") continue;
    tally.lines += 1;
    // Scryfall's Tags page says "a JSON array of tag objects"; the files are JSON
    // Lines, as its bulk-data page says (research note §2).
    if (tally.lines === 1 && line.trimStart().startsWith("[")) {
      throw new Error(
        `${file} is a JSON array, not one tag per line: Scryfall has changed the format`,
      );
    }
    const result = processTagLine(kind, line, tally.lines);
    if ("odd" in result) {
      odd(result.odd);
      continue;
    }
    const first = tally.lineOf(result.tag.id);
    if (first !== undefined) {
      odd({ line: tally.lines, id: result.tag.id, problem: `tag ID also on line ${first}` });
      continue;
    }
    tally.count(result.tag, file, tally.lines);
    yield result.tag;
  }
  if (!tally.anyRead) {
    throw new Error(`${file} holds no tags, so Scryfall may have changed the format`);
  }
}

export interface TagFileReport {
  fileUri: string;
  fileUpdatedAt: string;
  compressedBytes: number;
  tags: number;
  taggings: number;
  // The lines skipped as odd records (decision 39).
  oddRecords: readonly OddRecord[];
}

export type TagCheckReport = Record<TagKind, TagFileReport> & { peakMemoryMb: number };

// `--check`: finds, downloads and reads both tag files, touching no database.
export async function checkTags(client: ScryfallClient): Promise<TagCheckReport> {
  const files: Partial<Record<TagKind, TagFileReport>> = {};
  for (const kind of TAG_KINDS) {
    const listing = await fetchBulkListing(client, TAG_FILES[kind].bulkType);
    const tally = new TagTally();
    await downloadTagFile(client, listing, async (path) => {
      for await (const tag of readTags(kind, path, tally)) void tag;
    });
    files[kind] = {
      fileUri: listing.jsonl_download_uri,
      fileUpdatedAt: listing.updated_at,
      compressedBytes: listing.compressed_size,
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

// Downloads a listed tag file under its own name and hands its path to `read`; the
// file is removed after.
export function downloadTagFile<T>(
  client: ScryfallClient,
  listing: BulkListing,
  read: (path: string) => Promise<T>,
): Promise<T> {
  return withDownloadFolder("tags", async (folder) => {
    const path = join(folder, basename(new URL(listing.jsonl_download_uri).pathname));
    await client.download(listing.jsonl_download_uri, path, { bytes: listing.compressed_size });
    return read(path);
  });
}
