import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userAgent } from "@/lib/http-client";
import { createScryfallClient } from "@/lib/scryfall/client";
import { checkTags, readTags, TagTally, type ScryfallTag, type TagKind } from "@/lib/scryfall/tags";
import {
  ART_TAGGINGS,
  ART_TAGS,
  artTagLines,
  changedTagLine,
  fakeScryfallTags,
  FUNCTION_TAGGINGS,
  FUNCTION_TAGS,
  functionTagLines,
  tagIds,
  tagLine,
} from "./tag-fixtures";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lcb-tags-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

// Reads `text` as a gzipped tag file of this kind.
async function readText(kind: TagKind, text: string) {
  const path = join(dir, `${Math.random()}.jsonl.gz`);
  await writeFile(path, gzipSync(text));
  const tally = new TagTally();
  const tags: ScryfallTag[] = [];
  for await (const tag of readTags(kind, path, tally)) tags.push(tag);
  return { tags, tally };
}

const read = (kind: TagKind, lines: string[]) => readText(kind, lines.join("\n") + "\n");
const byId = (tags: ScryfallTag[], id: string) => tags.find((tag) => tag.id === id);

// A made-up tag ID, and a made-up oracle or illustration ID.
const madeUpId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

describe("readTags", () => {
  it("reads each function tag line as one tag, with its oracle IDs and none of the weights or annotations", async () => {
    const { tags, tally } = await read("function", functionTagLines);
    expect(tally.summary()).toEqual({
      lines: FUNCTION_TAGS,
      tags: FUNCTION_TAGS,
      taggings: FUNCTION_TAGGINGS,
    });
    expect(byId(tags, tagIds.sacrificeMatters)).toEqual({
      id: tagIds.sacrificeMatters,
      kind: "function",
      slug: "sacrifice-matters",
      label: "sacrifice matters",
      aliases: ["thank you for your sacrifice", "synergy-sacrifice"],
      description:
        "Cards that give you some kind of benefit for sacrificing stuff, or for making your opponent sacrifice stuff.",
      parentIds: [],
      childIds: [
        tagIds.synergySacrificeSelf,
        tagIds.opponentSacrificeMatters,
        tagIds.yourSacrificeMatters,
      ],
      taggings: [],
    });
    const once = byId(tags, tagIds.triggerOnceEachTurn);
    expect(once).toMatchObject({ slug: "trigger-once-each-turn", description: null });
    expect(once?.taggings).toEqual(["322f44f0-e6da-4ee0-b474-e7d5e9a461c5"]);
    const self = byId(tags, tagIds.synergySacrificeSelf);
    expect(self?.parentIds).toEqual([tagIds.sacrificeMatters]);
    expect(self?.taggings).toHaveLength(15);
    expect(self?.taggings).toContain("034c2b40-6bcc-4bb5-be94-4602496ddcc6");
  });

  it("reads each art tag line as one tag, with its illustration IDs", async () => {
    const { tags, tally } = await read("art", artTagLines);
    expect(tally.summary()).toEqual({ lines: ART_TAGS, tags: ART_TAGS, taggings: ART_TAGGINGS });
    expect(byId(tags, tagIds.elwing)).toEqual({
      id: tagIds.elwing,
      kind: "art",
      slug: "elwing",
      label: "elwing",
      aliases: [],
      description: null,
      parentIds: [],
      childIds: [],
      taggings: ["12a185a7-280d-46ac-8d21-6e82aaa85b53"],
    });
    expect(byId(tags, tagIds.zircon)).toMatchObject({ taggings: [], childIds: [], parentIds: [] });
    // The three-level chain.
    expect(byId(tags, tagIds.echoverse)?.childIds).toEqual([tagIds.echoverseArcavios]);
    expect(byId(tags, tagIds.echoverseArcavios)).toMatchObject({
      parentIds: [tagIds.echoverse],
      childIds: [tagIds.hexhavenLocation],
    });
    expect(byId(tags, tagIds.hexhavenLocation)).toMatchObject({
      label: "hexhaven (location)",
      aliases: ["hexhaven"],
      parentIds: [tagIds.echoverseArcavios],
      childIds: [],
    });
  });

  it("reads a line of over 1 MB", async () => {
    const taggings = Array.from({ length: 25_000 }, (_, n) => ({
      illustration_id: madeUpId(n),
      weight: "median",
    }));
    const long = changedTagLine(tagIds.zircon, { taggings });
    expect(long.length).toBeGreaterThan(1_000_000);
    const { tags } = await read("art", [tagLine(tagIds.elwing), long]);
    expect(byId(tags, tagIds.zircon)?.taggings).toHaveLength(25_000);
  });
});

describe("the tag files' shape check", () => {
  it("reads a null list of parents, children or aliases, which Scryfall's Tags page allows, as empty", async () => {
    const nulls = changedTagLine(tagIds.sacrificeMatters, {
      parent_ids: null,
      child_ids: null,
      aliases: null,
    });
    const { tags } = await read("function", [nulls]);
    expect(tags[0]).toMatchObject({ parentIds: [], childIds: [], aliases: [] });
  });

  it("reads a tag with its description left out as having none", async () => {
    const line = JSON.parse(tagLine(tagIds.sacrificeMatters)) as Record<string, unknown>;
    delete line.description;
    const { tags } = await read("function", [JSON.stringify(line)]);
    expect(tags[0]?.description).toBeNull();
  });

  it("fails the run on a tagging of the other file's kind, naming the file, line and tag", async () => {
    const illustrationInOracleTags = changedTagLine(tagIds.triggerOnceEachTurn, {
      taggings: [{ illustration_id: madeUpId(1), weight: "median" }],
    });
    await expect(
      read("function", [tagLine(tagIds.sacrificeMatters), illustrationInOracleTags]),
    ).rejects.toThrow(
      new RegExp(
        `^\\S+\\.jsonl line 2 \\(${tagIds.triggerOnceEachTurn}\\): taggings\\.0\\.oracle_id`,
      ),
    );

    const oracleInArtTags = changedTagLine(tagIds.elwing, {
      taggings: [{ oracle_id: madeUpId(1), weight: "median" }],
    });
    await expect(read("art", [oracleInArtTags])).rejects.toThrow(/taggings\.0\.illustration_id/);
  });

  it("fails the run on a tagging carrying both kinds of ID", async () => {
    const both = changedTagLine(tagIds.elwing, {
      taggings: [{ illustration_id: madeUpId(1), oracle_id: madeUpId(2), weight: "median" }],
    });
    await expect(read("art", [both])).rejects.toThrow(/taggings\.0\.oracle_id/);
  });

  it("fails the run on a tag of the other kind", async () => {
    await expect(read("function", [tagLine(tagIds.elwing)])).rejects.toThrow(/type: /);
    await expect(read("art", [tagLine(tagIds.sacrificeMatters)])).rejects.toThrow(/type: /);
  });

  it("fails the run on any line failing the check, until odd lines come in #115", async () => {
    await expect(read("art", [...artTagLines, "{not json"])).rejects.toThrow(
      /line 6: not valid JSON/,
    );
    await expect(read("art", [...artTagLines, '{"id": 1}'])).rejects.toThrow(/line 6: /);
  });

  it("fails loudly on a file that is one JSON array, as the Tags page describes, not one tag per line", async () => {
    const formatChanged = /JSON array, not one tag per line: Scryfall has changed the format/;
    await expect(readText("function", `[${functionTagLines.join(",")}]`)).rejects.toThrow(
      formatChanged,
    );
    await expect(readText("function", `[\n${functionTagLines.join(",\n")}\n]\n`)).rejects.toThrow(
      formatChanged,
    );
  });

  it("fails loudly on a file holding no tags", async () => {
    await expect(readText("art", "")).rejects.toThrow(/holds no tags/);
    await expect(readText("art", "\n\n")).rejects.toThrow(/holds no tags/);
  });
});

function clientFor(fake: ReturnType<typeof fakeScryfallTags>) {
  return createScryfallClient({ fetch: fake.fetch, sleep: async () => {}, minApiIntervalMs: 0 });
}

describe("checkTags (--check)", () => {
  it("finds both tag files by type, downloads them through our client and counts what they hold", async () => {
    const fake = fakeScryfallTags();
    const report = await checkTags(clientFor(fake));

    expect(report.function).toEqual({
      fileUri: "https://data.scryfall.io/oracle-tags/oracle-tags-20261028210039.jsonl.gz",
      fileUpdatedAt: "2026-10-28T21:00:39.000+00:00",
      compressedBytes: fake.file("oracle_tags").length,
      tags: FUNCTION_TAGS,
      taggings: FUNCTION_TAGGINGS,
    });
    expect(report.art).toEqual({
      fileUri: "https://data.scryfall.io/art-tags/art-tags-20261028210039.jsonl.gz",
      fileUpdatedAt: "2026-10-28T21:00:39.000+00:00",
      compressedBytes: fake.file("art_tags").length,
      tags: ART_TAGS,
      taggings: ART_TAGGINGS,
    });
    expect(report.peakMemoryMb).toBeGreaterThan(0);

    expect(fake.requests.map((request) => request.url)).toEqual([
      "https://api.scryfall.com/bulk-data/oracle_tags",
      "https://data.scryfall.io/oracle-tags/oracle-tags-20261028210039.jsonl.gz",
      "https://api.scryfall.com/bulk-data/art_tags",
      "https://data.scryfall.io/art-tags/art-tags-20261028210039.jsonl.gz",
    ]);
    expect(fake.requests.every((request) => request.userAgent === userAgent)).toBe(true);
    expect(fake.requests.map((request) => request.accept)).toEqual([
      "application/json",
      "*/*",
      "application/json",
      "*/*",
    ]);
  });

  it("fails, naming the file, when either file has changed format", async () => {
    const fake = fakeScryfallTags({ text: { art_tags: `[${artTagLines.join(",")}]` } });
    await expect(checkTags(clientFor(fake))).rejects.toThrow(
      /^art-tags-20261028210039\.jsonl is a JSON array/,
    );
  });
});
