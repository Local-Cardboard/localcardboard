import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { importRun, tag, tagging } from "@/db/schema";
import { tooManyRemoved } from "@/db/tags";
import { userAgent } from "@/lib/http-client";
import { createScryfallClient } from "@/lib/scryfall/client";
import { importTagFile, importTagFiles, type TagImportOptions } from "@/lib/scryfall/tag-import";
import type { TagKind } from "@/lib/scryfall/shapes";
import { checkTags, readTags, TAG_FILES, TagTally, type TagRead } from "@/lib/scryfall/tags";
import { openTestDatabase, resetTags, testStager, type TestDatabase } from "./db";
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
  const tags: TagRead[] = [];
  for await (const tag of readTags(kind, path, tally)) tags.push(tag);
  return { tags, tally };
}

const read = (kind: TagKind, lines: string[]) => readText(kind, lines.join("\n") + "\n");
const byId = (tags: TagRead[], id: string) => tags.find((tag) => tag.id === id);

// The same time a day later, as Scryfall's bulk-data list writes it.
const dayAfter = (updatedAt: string) =>
  new Date(Date.parse(updatedAt) + 24 * 60 * 60 * 1000).toISOString().replace("Z", "+00:00");

// A made-up tag ID, and a made-up oracle or illustration ID.
const madeUpId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

describe("readTags", () => {
  it("reads each function tag line as one tag, with its oracle IDs and none of the weights or annotations", async () => {
    const { tags, tally } = await read("function", functionTagLines);
    expect(tally.summary()).toEqual({
      lines: FUNCTION_TAGS,
      tags: FUNCTION_TAGS,
      taggings: FUNCTION_TAGGINGS,
      oddRecords: [],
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
    expect(tally.summary()).toEqual({
      lines: ART_TAGS,
      tags: ART_TAGS,
      taggings: ART_TAGGINGS,
      oddRecords: [],
    });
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

  it("skips a tagging of the other file's kind as an odd record, naming the file, line and tag", async () => {
    const illustrationInOracleTags = changedTagLine(tagIds.triggerOnceEachTurn, {
      taggings: [{ illustration_id: madeUpId(1), weight: "median" }],
    });
    const { tags, tally } = await read("function", [
      tagLine(tagIds.sacrificeMatters),
      illustrationInOracleTags,
    ]);
    expect(tags.map((tag) => tag.id)).toEqual([tagIds.sacrificeMatters]);
    expect(tally.oddRecords).toEqual([
      {
        file: expect.stringMatching(/\.jsonl$/),
        line: 2,
        id: tagIds.triggerOnceEachTurn,
        problem: expect.stringMatching(/^taggings\.0\.oracle_id/),
      },
    ]);

    const oracleInArtTags = changedTagLine(tagIds.elwing, {
      taggings: [{ oracle_id: madeUpId(1), weight: "median" }],
    });
    const art = await read("art", [tagLine(tagIds.zircon), oracleInArtTags]);
    expect(art.tally.oddRecords[0]?.problem).toMatch(/taggings\.0\.illustration_id/);
  });

  it("skips a tagging carrying both kinds of ID as an odd record", async () => {
    const both = changedTagLine(tagIds.elwing, {
      taggings: [{ illustration_id: madeUpId(1), oracle_id: madeUpId(2), weight: "median" }],
    });
    const { tally } = await read("art", [tagLine(tagIds.zircon), both]);
    expect(tally.oddRecords[0]?.problem).toMatch(/taggings\.0\.oracle_id/);
  });

  it("skips a tag of the other kind as an odd record", async () => {
    const { tally } = await read("function", [
      tagLine(tagIds.sacrificeMatters),
      tagLine(tagIds.elwing),
    ]);
    expect(tally.oddRecords).toMatchObject([
      { line: 2, id: tagIds.elwing, problem: expect.stringMatching(/^type: /) },
    ]);
  });

  it("skips up to 10 odd lines, listing each, with the tag ID when the line shows one, and reads the rest", async () => {
    const odd = [
      "{not json",
      '{"id": 1}',
      changedTagLine(tagIds.zircon, { slug: "" }),
      ...Array.from({ length: 7 }, (_, n) =>
        changedTagLine(tagIds.elwing, { id: madeUpId(n), object: "card" }),
      ),
    ];
    const { tags, tally } = await read("art", [
      ...artTagLines.filter((line) => !line.includes(tagIds.zircon)),
      ...odd,
    ]);
    expect(tags).toHaveLength(ART_TAGS - 1);
    expect(tally.summary()).toMatchObject({ lines: ART_TAGS - 1 + 10, tags: ART_TAGS - 1 });
    expect(tally.oddRecords).toHaveLength(10);
    expect(tally.oddRecords.slice(0, 4)).toEqual([
      { file: expect.any(String), line: 7, problem: "not valid JSON" },
      { file: expect.any(String), line: 8, problem: expect.stringMatching(/^object: /) },
      {
        file: expect.any(String),
        line: 9,
        id: tagIds.zircon,
        problem: expect.stringMatching(/^slug: /),
      },
      {
        file: expect.any(String),
        line: 10,
        id: madeUpId(0),
        problem: expect.stringMatching(/^object: /),
      },
    ]);
    expect(tally.summary().oddRecords).toBe(tally.oddRecords);
  });

  it("fails the run on an 11th odd line: the format may have changed", async () => {
    const odd = Array.from({ length: 11 }, () => "{not json");
    await expect(read("art", [...artTagLines, ...odd])).rejects.toThrow(
      /^more than 10 odd records, so the format may have changed; nothing was changed\. First problems: \S+\.jsonl line 8: not valid JSON/,
    );
  });

  it("skips a second line with a tag ID already read as an odd record, naming the first line", async () => {
    const again = changedTagLine(tagIds.zircon, { aliases: ["zircons"] });
    const { tags, tally } = await read("art", [...artTagLines, again]);
    expect(tags).toHaveLength(ART_TAGS);
    // Neither line is applied, so neither is counted as read.
    expect(tally.summary()).toMatchObject({ lines: ART_TAGS + 1, tags: ART_TAGS - 1 });
    expect(tally.oddRecords).toEqual([
      {
        file: expect.any(String),
        line: 8,
        id: tagIds.zircon,
        problem: `tag ID also on line ${artTagLines.findIndex((line) => line.includes(tagIds.zircon)) + 1}`,
      },
    ]);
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
      oddRecords: [],
    });
    expect(report.art).toEqual({
      fileUri: "https://data.scryfall.io/art-tags/art-tags-20261028210039.jsonl.gz",
      fileUpdatedAt: "2026-10-28T21:00:39.000+00:00",
      compressedBytes: fake.file("art_tags").length,
      tags: ART_TAGS,
      taggings: ART_TAGGINGS,
      oddRecords: [],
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

  it("lists the odd records it finds in each file", async () => {
    const odd = changedTagLine(tagIds.elwing, { slug: "" });
    const fake = fakeScryfallTags({
      art_tags: [...artTagLines.filter((line) => !line.includes(tagIds.elwing)), odd],
    });
    const report = await checkTags(clientFor(fake));
    expect(report.function.oddRecords).toEqual([]);
    expect(report.art).toMatchObject({ tags: ART_TAGS - 1, taggings: ART_TAGGINGS - 1 });
    expect(report.art.oddRecords).toEqual([
      {
        file: "art-tags-20261028210039.jsonl",
        line: ART_TAGS,
        id: tagIds.elwing,
        problem: expect.stringMatching(/^slug: /),
      },
    ]);
  });

  it("fails, naming the file, when either file has changed format", async () => {
    const fake = fakeScryfallTags({ text: { art_tags: `[${artTagLines.join(",")}]` } });
    await expect(checkTags(clientFor(fake))).rejects.toThrow(
      /^art-tags-20261028210039\.jsonl is a JSON array/,
    );
  });
});

describe("importTagFile (a plain run of the function tag file)", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });
  beforeEach(async () => {
    await resetTags(database);
  });
  afterAll(async () => {
    await database.close();
  });

  type LoadOptions = Partial<Pick<TagImportOptions, "kind" | "allowMissing" | "force">>;
  const run = (fake: ReturnType<typeof fakeScryfallTags>, options: LoadOptions = {}) =>
    importTagFile({
      kind: "function",
      db: database.db,
      client: clientFor(fake),
      stageRows: testStager(database),
      ...options,
    });
  // A run that loads its file rather than skipping it, with its counts.
  const load = async (fake: ReturnType<typeof fakeScryfallTags>, options: LoadOptions = {}) => {
    const result = await run(fake, options);
    if (result.status !== "succeeded") throw new Error(`expected a load, got ${result.status}`);
    return result;
  };

  const storedTags = () => database.db.select().from(tag).orderBy(asc(tag.slug));
  const storedTag = async (id: string) =>
    (await database.db.select().from(tag).where(eq(tag.id, id)))[0];
  const taggingsOf = async (id: string) =>
    (
      await database.db
        .select({ oracleId: tagging.oracleId })
        .from(tagging)
        .where(eq(tagging.tagId, id))
        .orderBy(asc(tagging.oracleId))
    ).map((row) => row.oracleId);
  const taggingCount = async () =>
    Number((await database.rows<{ n: string }>(sql`SELECT count(*) AS n FROM tagging`))[0]!.n);
  const runs = () =>
    database.db
      .select()
      .from(importRun)
      .where(eq(importRun.source, TAG_FILES.function.source))
      .orderBy(asc(importRun.id));

  it("stores every function tag and every tagging, though we hold none of their cards, and logs the run with its counts", async () => {
    const fake = fakeScryfallTags();
    const result = await load(fake);

    const counts = {
      lines: FUNCTION_TAGS,
      tags: FUNCTION_TAGS,
      taggings: FUNCTION_TAGGINGS,
      oddRecords: [],
      tagsAdded: FUNCTION_TAGS,
      tagsChanged: 0,
      tagsRemoved: 0,
      taggingsAdded: FUNCTION_TAGGINGS,
      taggingsRemoved: 0,
    };
    expect(result).toEqual({ status: "succeeded", fileUri: fake.fileUri("oracle_tags"), counts });

    expect((await storedTags()).map((stored) => stored.slug)).toEqual([
      "opponent-sacrifice-matters",
      "sacrifice-matters",
      "synergy-sacrifice-self",
      "trigger-once-each-turn",
      "your-sacrifice-matters",
    ]);
    // Lists are stored sorted: Scryfall's order changes from one build to the next
    // (research note §3.3 has these two aliases the other way round).
    expect(await storedTag(tagIds.sacrificeMatters)).toMatchObject({
      id: tagIds.sacrificeMatters,
      kind: "function",
      slug: "sacrifice-matters",
      label: "sacrifice matters",
      aliases: ["synergy-sacrifice", "thank you for your sacrifice"],
      description:
        "Cards that give you some kind of benefit for sacrificing stuff, or for making your opponent sacrifice stuff.",
      parentIds: [],
      childIds: [
        tagIds.opponentSacrificeMatters,
        tagIds.yourSacrificeMatters,
        tagIds.synergySacrificeSelf,
      ],
    });
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toMatchObject({
      description: null,
      aliases: [],
      parentIds: [],
      childIds: [],
    });
    expect(await storedTag(tagIds.synergySacrificeSelf)).toMatchObject({
      aliases: ["wants to be sacrificed"],
      parentIds: [tagIds.sacrificeMatters],
    });

    // Every tagging, by oracle ID, though no printing is loaded (decision 72).
    expect(await taggingCount()).toBe(FUNCTION_TAGGINGS);
    expect(await taggingsOf(tagIds.triggerOnceEachTurn)).toEqual([
      "322f44f0-e6da-4ee0-b474-e7d5e9a461c5",
    ]);
    expect(await taggingsOf(tagIds.synergySacrificeSelf)).toHaveLength(15);
    expect(await taggingsOf(tagIds.sacrificeMatters)).toEqual([]);
    // A tagging is its tag and what it tags; no weight or annotation (decision 72).
    const [one] = await database.db.select().from(tagging).limit(1);
    expect(Object.keys(one!).sort()).toEqual(["illustrationId", "oracleId", "tagId"]);
    expect(one!.illustrationId).toBeNull();

    expect(await runs()).toMatchObject([
      {
        status: "succeeded",
        fileUri: fake.fileUri("oracle_tags"),
        fileUpdatedAt: new Date("2026-10-28T21:00:39Z"),
        counts,
        error: null,
      },
    ]);
  });

  // The fake's file with one more tag line changed, built a day later.
  function nextDay(fake: ReturnType<typeof fakeScryfallTags>, id: string, line: string) {
    fake.state.oracle_tags = fake.state.oracle_tags.map((old) =>
      old.includes(`"id":"${id}"`) ? line : old,
    );
    fake.state.updatedAt = dayAfter(fake.state.updatedAt);
  }

  const updatedAts = async () =>
    Object.fromEntries((await storedTags()).map((stored) => [stored.id, stored.updatedAt]));

  it("loaded again with an alias and a tagging added to one tag, updates only that", async () => {
    const fake = fakeScryfallTags();
    await load(fake);
    const before = await updatedAts();

    const once = JSON.parse(tagLine(tagIds.triggerOnceEachTurn)) as {
      taggings: { oracle_id: string; weight: string }[];
    };
    const addedOracleId = "00000000-0000-4000-8000-000000000001";
    nextDay(
      fake,
      tagIds.triggerOnceEachTurn,
      changedTagLine(tagIds.triggerOnceEachTurn, {
        aliases: ["once per turn"],
        taggings: [...once.taggings, { oracle_id: addedOracleId, weight: "median" }],
      }),
    );
    const result = await load(fake);

    expect(result.counts).toEqual({
      lines: FUNCTION_TAGS,
      tags: FUNCTION_TAGS,
      taggings: FUNCTION_TAGGINGS + 1,
      oddRecords: [],
      tagsAdded: 0,
      tagsChanged: 1,
      tagsRemoved: 0,
      taggingsAdded: 1,
      taggingsRemoved: 0,
    });
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toMatchObject({
      aliases: ["once per turn"],
    });
    expect(await taggingsOf(tagIds.triggerOnceEachTurn)).toEqual([
      addedOracleId,
      "322f44f0-e6da-4ee0-b474-e7d5e9a461c5",
    ]);
    expect(await taggingCount()).toBe(FUNCTION_TAGGINGS + 1);

    const after = await updatedAts();
    for (const id of Object.keys(before)) {
      if (id === tagIds.triggerOnceEachTurn) expect(after[id]).not.toEqual(before[id]);
      else expect(after[id], id).toEqual(before[id]);
    }
    expect((await runs()).map((run) => run.status)).toEqual(["succeeded", "succeeded"]);
  });

  it("counts a change to a slug, label, description, parents or children, but not lists in a new order", async () => {
    const fake = fakeScryfallTags();
    await load(fake);
    const changes: [string, Record<string, unknown>][] = [
      [tagIds.triggerOnceEachTurn, { slug: "trigger-once-per-turn" }],
      [tagIds.opponentSacrificeMatters, { label: "their sacrifice matters" }],
      [tagIds.yourSacrificeMatters, { description: null }],
      [tagIds.synergySacrificeSelf, { parent_ids: [] }],
      [
        tagIds.sacrificeMatters,
        {
          child_ids: [tagIds.yourSacrificeMatters, tagIds.opponentSacrificeMatters],
        },
      ],
    ];
    for (const [id, change] of changes) {
      nextDay(fake, id, changedTagLine(id, change));
      const result = await load(fake);
      expect(result.counts, JSON.stringify(change)).toMatchObject({
        tagsAdded: 0,
        tagsChanged: 1,
        taggingsAdded: 0,
      });
    }
    expect(await storedTag(tagIds.sacrificeMatters)).toMatchObject({
      childIds: [tagIds.opponentSacrificeMatters, tagIds.yourSacrificeMatters],
    });

    // Back to the first file, with every list in the opposite order.
    await load(fakeScryfallTags(), { force: true });
    const reordered = (line: string) => {
      const value = JSON.parse(line) as Record<string, unknown[]>;
      for (const key of ["aliases", "parent_ids", "child_ids", "taggings"]) value[key]!.reverse();
      return JSON.stringify(value);
    };
    const result = await load(fakeScryfallTags({ oracle_tags: functionTagLines.map(reordered) }), {
      force: true,
    });
    expect(result.counts).toMatchObject({ tagsAdded: 0, tagsChanged: 0, taggingsAdded: 0 });
  });

  it("adds a new tag with its taggings", async () => {
    const fake = fakeScryfallTags({
      oracle_tags: functionTagLines.filter((line) => !line.includes(tagIds.triggerOnceEachTurn)),
    });
    expect((await load(fake)).counts).toMatchObject({
      tags: FUNCTION_TAGS - 1,
      tagsAdded: FUNCTION_TAGS - 1,
      taggingsAdded: FUNCTION_TAGGINGS - 1,
    });
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();

    const result = await load(fakeScryfallTags({ updatedAt: "2026-10-29T21:00:41.000+00:00" }));
    expect(result.counts).toMatchObject({ tagsAdded: 1, tagsChanged: 0, taggingsAdded: 1 });
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toMatchObject({
      slug: "trigger-once-each-turn",
    });
    expect(await taggingsOf(tagIds.triggerOnceEachTurn)).toHaveLength(1);
  });

  it("skips a file no newer than the newest loaded and logs it as unchanged, without downloading it; --force loads it anyway", async () => {
    const fake = fakeScryfallTags();
    await load(fake);
    const before = await updatedAts();
    const downloads = () =>
      fake.requests.filter((request) => request.url.startsWith("https://data.scryfall.io/"));

    // The same file again, then an older one with a change.
    expect(await run(fake)).toEqual({ status: "unchanged", fileUri: fake.fileUri("oracle_tags") });
    fake.state.oracle_tags = fake.state.oracle_tags.map((line) =>
      line.includes(`"id":"${tagIds.triggerOnceEachTurn}"`)
        ? changedTagLine(tagIds.triggerOnceEachTurn, { aliases: ["once per turn"] })
        : line,
    );
    fake.state.updatedAt = "2026-10-27T21:00:41.000+00:00";
    expect(await run(fake)).toMatchObject({ status: "unchanged" });
    expect(downloads()).toHaveLength(1);
    expect(await updatedAts()).toEqual(before);
    expect(await runs()).toMatchObject([
      { status: "succeeded" },
      {
        status: "unchanged",
        fileUri: "https://data.scryfall.io/oracle-tags/oracle-tags-20261028210039.jsonl.gz",
        fileUpdatedAt: new Date("2026-10-28T21:00:39Z"),
        counts: {},
        error: null,
      },
      {
        status: "unchanged",
        fileUri: fake.fileUri("oracle_tags"),
        fileUpdatedAt: new Date("2026-10-27T21:00:41Z"),
        counts: {},
      },
    ]);

    // --force loads the older file.
    const forced = await load(fake, { force: true });
    expect(forced).toMatchObject({ status: "succeeded", counts: { tagsChanged: 1 } });
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toMatchObject({
      aliases: ["once per turn"],
    });

    // And the newest file loaded stays the bar: the Oct 28 one is still skipped.
    expect(await run(fakeScryfallTags())).toMatchObject({ status: "unchanged" });
  });

  // `n` made-up function tags with no taggings, so one real tag is under 5% of those stored.
  const madeUpTags = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      changedTagLine(tagIds.triggerOnceEachTurn, {
        id: madeUpId(1000 + i),
        slug: `made-up-${i}`,
        label: `made up ${i}`,
        taggings: [],
      }),
    );
  // A tag's line with its first `n` taggings dropped.
  const withoutTaggings = (id: string, n: number) => {
    const line = JSON.parse(tagLine(id)) as { taggings: unknown[] };
    return changedTagLine(id, { taggings: line.taggings.slice(n) });
  };

  it("deletes the tags and taggings no longer in the file, and logs how many went", async () => {
    const padding = madeUpTags(20);
    const fake = fakeScryfallTags({ oracle_tags: [...functionTagLines, ...padding] });
    await load(fake);
    const stored = FUNCTION_TAGS + 20;

    fake.state.oracle_tags = [
      ...functionTagLines.filter((line) => !line.includes(tagIds.triggerOnceEachTurn)),
      ...padding,
    ];
    nextDay(fake, tagIds.synergySacrificeSelf, withoutTaggings(tagIds.synergySacrificeSelf, 1));
    const result = await load(fake);

    // trigger-once-each-turn and its one tagging, and one of synergy-sacrifice-self's.
    expect(result.counts).toMatchObject({
      tags: stored - 1,
      tagsAdded: 0,
      tagsRemoved: 1,
      taggingsAdded: 0,
      taggingsRemoved: 2,
    });
    expect(result.counts).not.toHaveProperty("brakeOverridden");
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();
    expect(await taggingsOf(tagIds.triggerOnceEachTurn)).toEqual([]);
    expect(await taggingsOf(tagIds.synergySacrificeSelf)).toHaveLength(14);
    expect(await taggingCount()).toBe(FUNCTION_TAGGINGS - 2);
    expect((await runs())[1]).toMatchObject({
      status: "succeeded",
      counts: { tagsRemoved: 1, taggingsRemoved: 2 },
    });
  });

  describe("odd lines", () => {
    // The fake's file with the lines of tag `id` replaced by `lines`, built a day later.
    const replaced = (fake: ReturnType<typeof fakeScryfallTags>, id: string, lines: string[]) => {
      fake.state.oracle_tags = fake.state.oracle_tags.flatMap((line) =>
        line.includes(`"id":"${id}"`) ? lines : [line],
      );
      fake.state.updatedAt = dayAfter(fake.state.updatedAt);
    };
    const taggingsOfEach = async () =>
      Object.fromEntries(
        await Promise.all(
          Object.values(tagIds).map(async (id) => [id, await taggingsOf(id)] as const),
        ),
      );

    it("skips an odd line, lists it in the run log, and keeps its tag and taggings as stored, not counted as removed", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      const tagBefore = await storedTag(tagIds.synergySacrificeSelf);
      const taggingsBefore = await taggingsOfEach();

      // Missing from the file, synergy-sacrifice-self (1 of 5 tags, 15 of 156 taggings)
      // would trip the brake.
      const odd = changedTagLine(tagIds.synergySacrificeSelf, { slug: "", taggings: [] });
      replaced(fake, tagIds.synergySacrificeSelf, [odd]);
      nextDay(
        fake,
        tagIds.triggerOnceEachTurn,
        changedTagLine(tagIds.triggerOnceEachTurn, { aliases: ["once per turn"] }),
      );
      const result = await load(fake);

      const oddRecords = [
        {
          file: "oracle-tags-20261030210039.jsonl",
          line: 4,
          id: tagIds.synergySacrificeSelf,
          problem: expect.stringMatching(/^slug: /),
        },
      ];
      expect(result.counts).toEqual({
        lines: FUNCTION_TAGS,
        tags: FUNCTION_TAGS - 1,
        taggings: FUNCTION_TAGGINGS - 15,
        oddRecords,
        tagsAdded: 0,
        tagsChanged: 1,
        tagsRemoved: 0,
        taggingsAdded: 0,
        taggingsRemoved: 0,
      });
      expect(await storedTag(tagIds.synergySacrificeSelf)).toEqual(tagBefore);
      expect(await taggingsOfEach()).toEqual(taggingsBefore);
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toMatchObject({
        aliases: ["once per turn"],
      });
      expect((await runs())[1]).toMatchObject({ status: "succeeded", counts: { oddRecords } });
    });

    it("keeps a tag whose ID is on two lines as stored, applying neither line", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      const tagBefore = await storedTag(tagIds.triggerOnceEachTurn);

      replaced(fake, tagIds.triggerOnceEachTurn, [
        changedTagLine(tagIds.triggerOnceEachTurn, { aliases: ["once per turn"] }),
        changedTagLine(tagIds.triggerOnceEachTurn, { aliases: ["once a turn"], taggings: [] }),
      ]);
      const result = await load(fake);

      // Neither line is counted as read: trigger-once-each-turn's one tagging is on the first.
      expect(result.counts).toMatchObject({
        lines: FUNCTION_TAGS + 1,
        tags: FUNCTION_TAGS - 1,
        taggings: FUNCTION_TAGGINGS - 1,
        oddRecords: [{ line: 6, id: tagIds.triggerOnceEachTurn, problem: "tag ID also on line 5" }],
        tagsChanged: 0,
        tagsRemoved: 0,
        taggingsRemoved: 0,
      });
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toEqual(tagBefore);
      expect(await taggingsOf(tagIds.triggerOnceEachTurn)).toHaveLength(1);
    });

    // elwing, an art tag with one tagging, as the art tag file stores it.
    const storedElwing = async () => ({
      tag: await storedTag(tagIds.elwing),
      taggings: await database.db.select().from(tagging).where(eq(tagging.tagId, tagIds.elwing)),
    });
    const loadArt = async (fake: ReturnType<typeof fakeScryfallTags>) => {
      await load(fake, { kind: "art" });
      const elwing = await storedElwing();
      expect(elwing.taggings).toHaveLength(1);
      return elwing;
    };
    // A function tag line under elwing's ID, with one tagging.
    const elwingAsFunction = changedTagLine(tagIds.triggerOnceEachTurn, {
      id: tagIds.elwing,
      slug: "elwing-function",
    });

    it("skips a line whose tag ID is stored as the other kind as an odd record, keeping that tag and its taggings as stored", async () => {
      const fake = fakeScryfallTags();
      const before = await loadArt(fake);

      fake.state.oracle_tags = [...functionTagLines, elwingAsFunction];
      const result = await load(fake);

      const oddRecords = [
        {
          file: "oracle-tags-20261028210039.jsonl",
          line: FUNCTION_TAGS + 1,
          id: tagIds.elwing,
          problem: "tag ID stored as an art tag",
        },
      ];
      expect(result.counts).toEqual({
        lines: FUNCTION_TAGS + 1,
        tags: FUNCTION_TAGS,
        taggings: FUNCTION_TAGGINGS,
        oddRecords,
        tagsAdded: FUNCTION_TAGS,
        tagsChanged: 0,
        tagsRemoved: 0,
        taggingsAdded: FUNCTION_TAGGINGS,
        taggingsRemoved: 0,
      });
      expect(await storedElwing()).toEqual(before);
      expect((await runs())[0]).toMatchObject({ status: "succeeded", counts: { oddRecords } });
    });

    it("counts a line whose tag ID is stored as the other kind toward the 10 odd lines a run allows", async () => {
      const fake = fakeScryfallTags();
      const before = await loadArt(fake);

      const broken = Array.from({ length: 10 }, () => "{not json");
      fake.state.oracle_tags = [...functionTagLines, ...broken, elwingAsFunction];
      await expect(load(fake)).rejects.toThrow(/^more than 10 odd records/);

      expect(await storedElwing()).toEqual(before);
      expect(await storedTags()).toHaveLength(ART_TAGS);
      const [failed] = await runs();
      expect(failed).toMatchObject({ status: "failed" });
      expect((failed?.counts as { oddRecords: unknown[] }).oddRecords).toHaveLength(11);
    });

    it("adds nothing for a new tag whose line is odd", async () => {
      const fake = fakeScryfallTags({
        oracle_tags: functionTagLines.filter((line) => !line.includes(tagIds.triggerOnceEachTurn)),
      });
      await load(fake);
      fake.state.oracle_tags = [
        ...fake.state.oracle_tags,
        changedTagLine(tagIds.triggerOnceEachTurn, { label: "" }),
      ];
      fake.state.updatedAt = dayAfter(fake.state.updatedAt);
      const result = await load(fake);
      expect(result.counts).toMatchObject({ tagsAdded: 0, taggingsAdded: 0 });
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();
    });

    it("can't match a line too broken to show its tag ID, so that tag is gone for the night", async () => {
      const padding = madeUpTags(20);
      const fake = fakeScryfallTags({ oracle_tags: [...functionTagLines, ...padding] });
      await load(fake);

      replaced(fake, tagIds.triggerOnceEachTurn, ['{"object":"tag","id":']);
      const result = await load(fake);
      expect(result.counts).toMatchObject({
        oddRecords: [{ line: 5, problem: "not valid JSON" }],
        tagsRemoved: 1,
        taggingsRemoved: 1,
      });
      expect(result.counts.oddRecords[0]).not.toHaveProperty("id");
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();
    });
  });

  describe("the safety brake", () => {
    it("trips when more than 5% of what is stored would go, and never with nothing stored", () => {
      expect(tooManyRemoved(5, 100)).toBe(false);
      expect(tooManyRemoved(6, 100)).toBe(true);
      expect(tooManyRemoved(1, 25)).toBe(false);
      expect(tooManyRemoved(2, 25)).toBe(true);
      expect(tooManyRemoved(0, 0)).toBe(false);
    });

    const snapshot = async () => ({
      tags: await storedTags(),
      taggings: await database.db
        .select()
        .from(tagging)
        .orderBy(asc(tagging.tagId), asc(tagging.oracleId)),
    });

    it("stops a run that would remove more than 5% of the stored tags, changing nothing and logging what it would have removed; --allow-missing lets it through", async () => {
      const padding = madeUpTags(20);
      const fake = fakeScryfallTags({ oracle_tags: [...functionTagLines, ...padding] });
      await load(fake);
      const before = await snapshot();

      // sacrifice-matters has no taggings of its own: only the tag count trips.
      const gone = [tagIds.triggerOnceEachTurn, tagIds.sacrificeMatters];
      fake.state.oracle_tags = [
        ...functionTagLines.filter((line) => !gone.some((id) => line.includes(`"id":"${id}"`))),
        ...padding,
      ];
      fake.state.updatedAt = "2026-10-29T21:00:41.000+00:00";
      const message =
        "safety brake: 2 of 25 function tags (8.0%) would be removed, so nothing was changed. " +
        "If Scryfall really removed them, rerun with --allow-missing.";
      await expect(load(fake)).rejects.toThrow(message);

      expect(await snapshot()).toEqual(before);
      expect((await runs())[1]).toMatchObject({
        status: "failed",
        fileUri: fake.fileUri("oracle_tags"),
        counts: { tags: 23, tagsRemoved: 2, taggingsRemoved: 1 },
        error: message,
      });

      const allowed = await load(fake, { allowMissing: true });
      expect(allowed.counts).toMatchObject({
        tagsRemoved: 2,
        taggingsRemoved: 1,
        brakeOverridden: [{ table: "tag", removed: 2, stored: 25 }],
      });
      expect(await storedTag(tagIds.sacrificeMatters)).toBeUndefined();
      expect((await runs())[2]).toMatchObject({
        status: "succeeded",
        counts: { brakeOverridden: [{ table: "tag", removed: 2, stored: 25 }] },
      });
    });

    it("stops a run that would remove more than 5% of the stored taggings, even when as many are added", async () => {
      const fake = fakeScryfallTags();
      await load(fake);

      // 7 of 156 (4.5%) go.
      nextDay(fake, tagIds.yourSacrificeMatters, withoutTaggings(tagIds.yourSacrificeMatters, 7));
      expect((await load(fake)).counts).toMatchObject({ tagsRemoved: 0, taggingsRemoved: 7 });
      await load(fakeScryfallTags({ updatedAt: "2026-10-30T21:00:41.000+00:00" }));
      const before = await snapshot();

      // 8 of 156 (5.1%) go and 8 new ones come: no net change, but the brake trips.
      const kept = JSON.parse(withoutTaggings(tagIds.yourSacrificeMatters, 8)) as {
        taggings: unknown[];
      };
      const added = Array.from({ length: 8 }, (_, n) => ({
        oracle_id: madeUpId(n),
        weight: "median",
      }));
      fake.state.oracle_tags = functionTagLines.map((line) =>
        line.includes(`"id":"${tagIds.yourSacrificeMatters}"`)
          ? changedTagLine(tagIds.yourSacrificeMatters, { taggings: [...kept.taggings, ...added] })
          : line,
      );
      fake.state.updatedAt = "2026-10-31T21:00:41.000+00:00";
      await expect(load(fake)).rejects.toThrow(
        /^safety brake: 8 of 156 function taggings \(5\.1%\) would be removed/,
      );
      expect(await snapshot()).toEqual(before);
      expect((await runs()).at(-1)).toMatchObject({
        status: "failed",
        counts: { taggings: FUNCTION_TAGGINGS, tagsRemoved: 0, taggingsRemoved: 8 },
      });

      const allowed = await load(fake, { allowMissing: true });
      expect(allowed.counts).toMatchObject({
        taggingsAdded: 8,
        taggingsRemoved: 8,
        brakeOverridden: [{ table: "tagging", removed: 8, stored: 156 }],
      });
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS);
    });

    it("names both when tags and taggings would go", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      fake.state.oracle_tags = functionTagLines.filter(
        (line) => !line.includes(`"id":"${tagIds.synergySacrificeSelf}"`),
      );
      fake.state.updatedAt = "2026-10-29T21:00:41.000+00:00";
      await expect(load(fake)).rejects.toThrow(
        "safety brake: 1 of 5 function tags (20.0%) and 15 of 156 function taggings (9.6%) " +
          "would be removed",
      );
    });

    it("counts only the file's own kind: a first function run beside stored art tags removes nothing", async () => {
      await load(fakeScryfallTags(), { kind: "art" });
      const result = await load(fakeScryfallTags());
      expect(result.counts).toMatchObject({
        tagsAdded: FUNCTION_TAGS,
        tagsRemoved: 0,
        taggingsAdded: FUNCTION_TAGGINGS,
        taggingsRemoved: 0,
      });
      expect(await storedTag(tagIds.elwing)).toMatchObject({ kind: "art" });
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS + ART_TAGGINGS);

      // And the function file, loaded again without a tag, leaves the art tags alone.
      const fewer = functionTagLines.filter((line) => !line.includes(tagIds.triggerOnceEachTurn));
      const again = await load(
        fakeScryfallTags({ oracle_tags: fewer, updatedAt: "2026-10-29T21:00:41.000+00:00" }),
        { allowMissing: true },
      );
      expect(again.counts).toMatchObject({ tagsRemoved: 1, taggingsRemoved: 1 });
      expect((await storedTags()).filter((stored) => stored.kind === "art")).toHaveLength(ART_TAGS);
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS - 1 + ART_TAGGINGS);
    });
  });

  describe("a run that fails part way changes nothing and is logged", () => {
    const snapshot = async () => ({
      tags: await storedTags(),
      taggings: await database.db
        .select()
        .from(tagging)
        .orderBy(asc(tagging.tagId), asc(tagging.oracleId)),
    });
    const changedFile = (fake: ReturnType<typeof fakeScryfallTags>) =>
      nextDay(
        fake,
        tagIds.sacrificeMatters,
        changedTagLine(tagIds.sacrificeMatters, {
          aliases: ["sac matters"],
          taggings: [{ oracle_id: "00000000-0000-4000-8000-000000000001", weight: "median" }],
        }),
      );

    it("while reading the file, at its 11th odd line", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      const before = await snapshot();

      changedFile(fake);
      const odd = Array.from({ length: 11 }, () => "{not json");
      fake.state.oracle_tags = [...fake.state.oracle_tags, ...odd];
      const tooMany = /^more than 10 odd records, .* First problems: \S+ line 6: not valid JSON/;
      await expect(load(fake)).rejects.toThrow(tooMany);

      expect(await snapshot()).toEqual(before);
      const failed = (await runs())[1];
      expect(failed).toMatchObject({
        status: "failed",
        fileUri: fake.fileUri("oracle_tags"),
        fileUpdatedAt: new Date("2026-10-29T21:00:39Z"),
        counts: { lines: 16, tags: FUNCTION_TAGS, taggings: FUNCTION_TAGGINGS + 1 },
      });
      expect((failed?.counts as { oddRecords: unknown[] }).oddRecords).toHaveLength(11);
      expect(failed?.error).toMatch(tooMany);
    });

    it("while reading a file that has become one JSON array", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      const before = await snapshot();

      changedFile(fake);
      fake.state.text = { oracle_tags: `[${fake.state.oracle_tags.join(",")}]` };
      await expect(load(fake)).rejects.toThrow(/is a JSON array/);
      expect(await snapshot()).toEqual(before);
      expect((await runs())[1]).toMatchObject({ status: "failed" });
    });

    it("while applying, after a changed tag is written", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      const before = await snapshot();

      // Makes the new tagging fail to insert, after the tag update before it.
      await database.rows(sql`ALTER TABLE tagging ADD CONSTRAINT test_refuse
        CHECK (oracle_id <> '00000000-0000-4000-8000-000000000001')`);
      try {
        changedFile(fake);
        await expect(load(fake)).rejects.toThrow(/INSERT INTO tagging/);
      } finally {
        await database.rows(sql`ALTER TABLE tagging DROP CONSTRAINT test_refuse`);
      }

      expect(await snapshot()).toEqual(before);
      expect((await runs()).map((run) => run.status)).toEqual(["succeeded", "failed"]);
    });

    it("when the bulk-data list can't be read, before any file", async () => {
      const fake = fakeScryfallTags();
      const failing = {
        ...fake,
        fetch: async () => new Response("gone", { status: 404 }),
      };
      await expect(load(failing)).rejects.toThrow(/404/);
      expect(await runs()).toMatchObject([{ status: "failed", fileUri: null, counts: {} }]);
    });
  });

  it("stores text as Scryfall wrote it, through COPY on real Postgres", async () => {
    const description = 'A "quoted" back\\slash,\ta tab,\na newline and \\N, plus 絶対領域';
    const fake = fakeScryfallTags({
      oracle_tags: [
        changedTagLine(tagIds.triggerOnceEachTurn, {
          label: "zettai ryōiki",
          aliases: ["絶対領域", "d&d item", "modal-1/3"],
          description,
        }),
      ],
    });
    await load(fake);
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toMatchObject({
      label: "zettai ryōiki",
      aliases: ["d&d item", "modal-1/3", "絶対領域"],
      description,
    });
  });
});

describe("importTagFiles (npm run import:tags: both files, each its own run)", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });
  beforeEach(async () => {
    await resetTags(database);
  });
  afterAll(async () => {
    await database.close();
  });

  const loadBoth = (
    fake: ReturnType<typeof fakeScryfallTags>,
    options: Partial<Pick<TagImportOptions, "allowMissing" | "force">> = {},
  ) =>
    importTagFiles({
      db: database.db,
      client: clientFor(fake),
      stageRows: testStager(database),
      ...options,
    });

  const statuses = async (kind: TagKind) =>
    (
      await database.db
        .select({ status: importRun.status })
        .from(importRun)
        .where(eq(importRun.source, TAG_FILES[kind].source))
        .orderBy(asc(importRun.id))
    ).map((run) => run.status);
  // How many tags and taggings of each kind are stored.
  const stored = async () => {
    const [counts] = await database.rows<Record<string, string>>(sql`
      SELECT (SELECT count(*) FROM tag WHERE kind = 'function') AS function_tags,
             (SELECT count(*) FROM tagging WHERE oracle_id IS NOT NULL) AS function_taggings,
             (SELECT count(*) FROM tag WHERE kind = 'art') AS art_tags,
             (SELECT count(*) FROM tagging WHERE illustration_id IS NOT NULL) AS art_taggings`);
    return Object.fromEntries(Object.entries(counts!).map(([key, n]) => [key, Number(n)]));
  };
  const storedTag = async (id: string) =>
    (await database.db.select().from(tag).where(eq(tag.id, id)))[0];
  const nextArtDay = (fake: ReturnType<typeof fakeScryfallTags>) => {
    const art = fake.state.updatedAtOf?.art_tags ?? fake.state.updatedAt;
    fake.state.updatedAtOf = { ...fake.state.updatedAtOf, art_tags: dayAfter(art) };
  };

  it("loads each file as its own run with its own run-log entry, art names that aren't plain ASCII unchanged", async () => {
    const fake = fakeScryfallTags();
    const results = await loadBoth(fake);

    expect(results.function).toMatchObject({
      status: "succeeded",
      fileUri: fake.fileUri("oracle_tags"),
      counts: { tagsAdded: FUNCTION_TAGS, taggingsAdded: FUNCTION_TAGGINGS },
    });
    expect(results.art).toMatchObject({
      status: "succeeded",
      fileUri: fake.fileUri("art_tags"),
      counts: { lines: ART_TAGS, tagsAdded: ART_TAGS, taggingsAdded: ART_TAGGINGS },
    });
    expect(await stored()).toEqual({
      function_tags: FUNCTION_TAGS,
      function_taggings: FUNCTION_TAGGINGS,
      art_tags: ART_TAGS,
      art_taggings: ART_TAGGINGS,
    });
    expect(await statuses("function")).toEqual(["succeeded"]);
    expect(await statuses("art")).toEqual(["succeeded"]);

    expect(await storedTag(tagIds.doppelganger)).toMatchObject({
      kind: "art",
      slug: "doppelganger",
      label: "doppelgänger",
      aliases: ["clone"],
    });
    expect(await storedTag(tagIds.zettaiRyoiki)).toMatchObject({
      kind: "art",
      slug: "zettai-ryoiki",
      label: "zettai ryōiki",
      aliases: ["absolute territory", "絶対領域"],
      description:
        'Zettai ryōiki (絶対領域, lit. "absolute territory") refers to the area of bare skin ' +
        "in the gap between overknee socks and a short skirt, shorts, or bikini.",
    });
  });

  it("skips each file on its own when it is no newer than the newest of its kind loaded; --force loads both", async () => {
    const fake = fakeScryfallTags();
    await loadBoth(fake);

    // Only the art file is rebuilt, with a changed tag.
    fake.state.art_tags = artTagLines.map((line) =>
      line.includes(`"id":"${tagIds.zircon}"`)
        ? changedTagLine(tagIds.zircon, { aliases: ["zircons"] })
        : line,
    );
    nextArtDay(fake);
    const results = await loadBoth(fake);
    expect(results).toEqual({
      function: { status: "unchanged", fileUri: fake.fileUri("oracle_tags") },
      art: expect.objectContaining({ status: "succeeded", counts: expect.anything() }),
    });
    expect(results.art).toMatchObject({ counts: { tagsChanged: 1, tagsAdded: 0 } });
    expect(await storedTag(tagIds.zircon)).toMatchObject({ aliases: ["zircons"] });
    expect(await statuses("function")).toEqual(["succeeded", "unchanged"]);
    expect(await statuses("art")).toEqual(["succeeded", "succeeded"]);

    const forced = await loadBoth(fake, { force: true });
    expect(forced.function).toMatchObject({ status: "succeeded", counts: { tagsChanged: 0 } });
    expect(forced.art).toMatchObject({ status: "succeeded", counts: { tagsChanged: 0 } });
  });

  it("a failing art file leaves the function file's load in place, and the other way round", async () => {
    // Eleven odd lines are more than a run skips.
    const tooManyOdd = Array.from({ length: 11 }, () => "{not json");
    const fake = fakeScryfallTags({ art_tags: [...artTagLines, ...tooManyOdd] });
    const first = await loadBoth(fake);
    expect(first.function).toMatchObject({ status: "succeeded" });
    expect(first.art).toEqual({
      status: "failed",
      error: expect.stringMatching(/line 8: not valid JSON/),
    });
    expect(await stored()).toEqual({
      function_tags: FUNCTION_TAGS,
      function_taggings: FUNCTION_TAGGINGS,
      art_tags: 0,
      art_taggings: 0,
    });

    // A day later the art file is whole and the function file is broken; the function
    // file runs first, and its failure doesn't stop the art file.
    fake.state.art_tags = artTagLines;
    fake.state.oracle_tags = [...functionTagLines.slice(1), ...tooManyOdd];
    fake.state.updatedAt = dayAfter(fake.state.updatedAt);
    const second = await loadBoth(fake);
    expect(second.function).toEqual({
      status: "failed",
      error: expect.stringMatching(/line 5: not valid JSON/),
    });
    expect(second.art).toMatchObject({ status: "succeeded", counts: { tagsAdded: ART_TAGS } });
    expect(await stored()).toEqual({
      function_tags: FUNCTION_TAGS,
      function_taggings: FUNCTION_TAGGINGS,
      art_tags: ART_TAGS,
      art_taggings: ART_TAGGINGS,
    });
    expect(await statuses("function")).toEqual(["succeeded", "failed"]);
    expect(await statuses("art")).toEqual(["failed", "succeeded"]);
  });

  it("an art file's brake compares with the stored art tags and taggings only, and a removed art tag deletes only art data", async () => {
    const fake = fakeScryfallTags();
    await loadBoth(fake);
    const before = await stored();

    // elwing and its one tagging go: 1 of 7 art tags, though 12 tags are stored.
    fake.state.art_tags = artTagLines.filter((line) => !line.includes(`"id":"${tagIds.elwing}"`));
    nextArtDay(fake);
    const braked = await loadBoth(fake);
    expect(braked.function).toMatchObject({ status: "unchanged" });
    expect(braked.art).toEqual({
      status: "failed",
      error:
        "safety brake: 1 of 7 art tags (14.3%) would be removed, so nothing was changed. " +
        "If Scryfall really removed them, rerun with --allow-missing.",
    });
    expect(await stored()).toEqual(before);

    const allowed = await loadBoth(fake, { allowMissing: true });
    expect(allowed.function).toMatchObject({ status: "unchanged" });
    expect(allowed.art).toMatchObject({
      status: "succeeded",
      counts: {
        tagsRemoved: 1,
        taggingsRemoved: 1,
        brakeOverridden: [{ table: "tag", removed: 1, stored: ART_TAGS }],
      },
    });
    expect(await storedTag(tagIds.elwing)).toBeUndefined();
    expect(await stored()).toEqual({
      function_tags: FUNCTION_TAGS,
      function_taggings: FUNCTION_TAGGINGS,
      art_tags: ART_TAGS - 1,
      art_taggings: ART_TAGGINGS - 1,
    });
  });
});
