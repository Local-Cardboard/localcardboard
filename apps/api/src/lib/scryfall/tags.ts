import { z } from "zod";
import { gzipLineBatches } from "@/lib/gzip-lines";
import { fileName, OddRecordList, type OddRecord } from "@/lib/odd-records";
import { describeProblem, unstorableText } from "@/lib/parse";
import { isScryfallId, nameText, scryfallId, type BulkFileType, type TagKind } from "./shapes";

export interface TagRead {
  id: string;
  kind: TagKind;
  slug: string;
  label: string;
  aliases: string[];
  description: string | null;
  parentIds: string[];
  childIds: string[];
  taggings: string[];
}

// Scryfall's Tags page lets these lists be null, though the files hold [] (research
// note §3.1); either reads as empty.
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
  bulkType: BulkFileType;
  name: string;
  lineType: string;
  tagging: z.ZodType<string>;
  source: string;
  taggedColumn: "oracle_id" | "illustration_id";
  oneTag: string;
}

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
      slug: nameText.min(1),
      label: nameText.min(1),
      type: z.literal(file.lineType),
      description: z.string().nullish(),
      parent_ids: idList,
      child_ids: idList,
      aliases: z.array(nameText).nullish(),
      taggings: z.array(file.tagging),
    })
    .transform((line): TagRead => ({
      id: line.id.toLowerCase(),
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

const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_NAME_BYTES = 800;

function isGuidString(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && GUID_RE.test(value);
}

function isNameText(value: unknown, minLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length >= minLength &&
    (value.length * 3 <= MAX_NAME_BYTES || Buffer.byteLength(value) <= MAX_NAME_BYTES)
  );
}

function parseIdList(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return undefined;
  for (let i = 0; i < value.length; i++) {
    if (!isGuidString(value[i])) return undefined;
  }
  return value as string[];
}

function parseAliases(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return undefined;
  for (let i = 0; i < value.length; i++) {
    if (!isNameText(value[i], 0)) return undefined;
  }
  return value as string[];
}

// Fast-path structural check matching tagLineShape(kind) for the ~800k tagging objects;
// any row failing a check falls back to Zod to preserve exact error paths and messages.
function fastParseTag(kind: TagKind, value: unknown): TagRead | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const file = TAG_FILES[kind];
  if (row.object !== "tag" || row.type !== file.lineType) return undefined;
  if (!isGuidString(row.id)) return undefined;
  if (!isNameText(row.slug, 1) || !isNameText(row.label, 1)) return undefined;
  const description = row.description;
  if (description !== undefined && description !== null && typeof description !== "string") {
    return undefined;
  }
  const parentIds = parseIdList(row.parent_ids);
  if (!parentIds) return undefined;
  const childIds = parseIdList(row.child_ids);
  if (!childIds) return undefined;
  const aliases = parseAliases(row.aliases);
  if (!aliases) return undefined;
  const rawTaggings = row.taggings;
  if (!Array.isArray(rawTaggings)) return undefined;
  const idKey = file.taggedColumn;
  const otherKey = kind === "function" ? "illustration_id" : "oracle_id";
  const taggings = new Array<string>(rawTaggings.length);
  for (let i = 0; i < rawTaggings.length; i++) {
    const entry = rawTaggings[i] as Record<string, unknown> | null;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
    const tid = entry[idKey];
    const other = entry[otherKey];
    if (!isGuidString(tid) || (other !== undefined && other !== null)) return undefined;
    taggings[i] = tid;
  }
  return {
    id: row.id.toLowerCase(),
    kind,
    slug: row.slug,
    label: row.label,
    aliases,
    description: description ?? null,
    parentIds,
    childIds,
    taggings,
  };
}

type TagLineResult = { tag: TagRead } | { odd: Omit<OddRecord, "file"> };

function processTagLine(kind: TagKind, line: string, lineNumber: number): TagLineResult {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { odd: { line: lineNumber, problem: "not valid JSON" } };
  }
  let tag = fastParseTag(kind, value);
  if (!tag) {
    const result = tagLineShapes[kind].safeParse(value);
    if (!result.success) {
      const rawId = (value as { id?: unknown } | null)?.id;
      return {
        odd: {
          line: lineNumber,
          ...(isScryfallId(rawId) ? { id: rawId } : {}),
          problem: describeProblem(result.error),
        },
      };
    }
    tag = result.data;
  }
  const { id, slug, label, aliases, description } = tag;
  const problem = unstorableText({ slug, label, aliases, description });
  return problem ? { odd: { line: lineNumber, id, problem } } : { tag };
}

export class TagTally {
  lines = 0;
  tags = 0;
  taggings = 0;
  readonly odd = new OddRecordList();
  private readonly read = new Map<string, { file: string; line: number; taggings: number }>();
  private readonly skipped = new Set<string>();

  count(tag: TagRead, file: string, line: number): void {
    this.read.set(tag.id, { file, line, taggings: tag.taggings.length });
    if (this.skipped.has(tag.id)) return;
    this.tags += 1;
    this.taggings += tag.taggings.length;
  }

  get oddRecords() {
    return this.odd.records;
  }

  lineOf(id: string): number | undefined {
    return this.read.get(id)?.line;
  }

  get anyRead(): boolean {
    return this.read.size > 0;
  }

  skip(odd: OddRecord): void {
    this.odd.add(odd);
    const id = odd.id?.toLowerCase();
    if (id === undefined || this.skipped.has(id)) return;
    this.skipped.add(id);
    const read = this.read.get(id);
    if (!read) return;
    this.tags -= 1;
    this.taggings -= read.taggings;
  }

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

export async function* readTags(
  kind: TagKind,
  path: string,
  tally: TagTally,
): AsyncGenerator<TagRead> {
  const file = fileName(path);
  const odd = (record: Omit<OddRecord, "file">) => tally.skip({ file, ...record });
  for await (const batch of gzipLineBatches(path)) {
    for (let i = 0; i < batch.length; i++) {
      const line = batch[i]!;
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
  }
  if (!tally.anyRead) {
    throw new Error(`${file} holds no tags, so Scryfall may have changed the format`);
  }
}
