import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { importRun, tag, tagging } from "@/db/schema";
import { createStaging, dropStaging } from "@/db/staging";
import { applyTags, TAG_STAGING } from "@/db/tags";
import { userAgent } from "@/lib/http-client";
import { createScryfallClient } from "@/lib/scryfall/client";
import {
  checkTags,
  importTagFile,
  importTagFiles,
  stageTagFile,
  type TagImportOptions,
} from "@/lib/scryfall/tag-import";
import { TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { readTags, TAG_FILES, TagTally, type TagRead } from "@/lib/scryfall/tags";
import { openTestDatabase, resetTags, type TestDatabase } from "./db";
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

describe("one tag file", () => {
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
      ...options,
    });
  // A run that loads its file rather than skipping it, with its counts.
  const load = async (fake: ReturnType<typeof fakeScryfallTags>, options: LoadOptions = {}) => {
    const result = await run(fake, options);
    if (result.status !== "succeeded") throw new Error(`expected a load, got ${result.status}`);
    return result;
  };
  // A run that fails, with its message.
  const fail = async (fake: ReturnType<typeof fakeScryfallTags>, options: LoadOptions = {}) => {
    const result = await run(fake, options);
    if (result.status !== "failed") throw new Error(`expected a failure, got ${result.status}`);
    return result.error;
  };

  // Hands the save a tag file directly, as a run does once it has downloaded it, with no
  // freshness check and no run row: `lines`, written as `<kind>-tags.jsonl`, staged
  // through the tally, then applied, which skips the tags stored as the other kind.
  const save = async (
    lines: string[],
    { kind = "function", allowMissing = false }: { kind?: TagKind; allowMissing?: boolean } = {},
  ) => {
    const path = join(dir, `${kind}-tags.jsonl.gz`);
    await writeFile(path, gzipSync(lines.join("\n") + "\n"));
    const tally = new TagTally();
    const db = database.db;
    await createStaging(db, TAG_STAGING);
    try {
      await stageTagFile(db.stageRows, kind, path, tally);
      return await db.transaction((tx) => applyTags(tx, { kind, allowMissing, tally }));
    } finally {
      await dropStaging(db, TAG_STAGING);
    }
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
  // Every tag and tagging stored, to show a failed save changed nothing.
  const everything = async () => ({
    tags: await storedTags(),
    taggings: await database.db
      .select()
      .from(tagging)
      .orderBy(asc(tagging.tagId), asc(tagging.oracleId)),
  });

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
    expect(result).toEqual({
      status: "succeeded",
      fileUri: fake.fileUri("oracle_tags"),
      counts: { ...counts, peakMemoryMb: expect.any(Number) },
    });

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

  it("logs what a run read when it fails while reading, at the file's 11th odd line", async () => {
    const fake = fakeScryfallTags();
    await load(fake);
    const before = await everything();

    fake.state.oracle_tags = [
      ...functionTagLines.map((line) =>
        line.includes(`"id":"${tagIds.sacrificeMatters}"`)
          ? changedTagLine(tagIds.sacrificeMatters, {
              aliases: ["sac matters"],
              taggings: [{ oracle_id: "00000000-0000-4000-8000-000000000001", weight: "median" }],
            })
          : line,
      ),
      ...Array.from({ length: 11 }, () => "{not json"),
    ];
    fake.state.updatedAt = dayAfter(fake.state.updatedAt);
    const tooMany = /^more than 10 odd records, .* First problems: \S+ line 6: not valid JSON/;
    expect(await fail(fake)).toMatch(tooMany);

    expect(await everything()).toEqual(before);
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

  // `lines` with tag `id`'s line replaced by `replacement`.
  const withLines = (lines: string[], id: string, replacement: string[]) =>
    lines.flatMap((line) => (line.includes(`"id":"${id}"`) ? replacement : [line]));
  const withLine = (lines: string[], id: string, line: string) => withLines(lines, id, [line]);
  const without = (lines: string[], ...ids: string[]) =>
    lines.filter((line) => !ids.some((id) => line.includes(`"id":"${id}"`)));

  const updatedAts = async () =>
    Object.fromEntries((await storedTags()).map((stored) => [stored.id, stored.updatedAt]));

  it("saved again with an alias and a tagging added to one tag, updates only that", async () => {
    await save(functionTagLines);
    const before = await updatedAts();

    const once = JSON.parse(tagLine(tagIds.triggerOnceEachTurn)) as {
      taggings: { oracle_id: string; weight: string }[];
    };
    const addedOracleId = "00000000-0000-4000-8000-000000000001";
    const counts = await save(
      withLine(
        functionTagLines,
        tagIds.triggerOnceEachTurn,
        changedTagLine(tagIds.triggerOnceEachTurn, {
          aliases: ["once per turn"],
          taggings: [...once.taggings, { oracle_id: addedOracleId, weight: "median" }],
        }),
      ),
    );

    expect(counts).toEqual({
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
  });

  it("counts a change to a slug, label, description, parents or children, but not lists in a new order", async () => {
    let lines = functionTagLines;
    await save(lines);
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
      lines = withLine(lines, id, changedTagLine(id, change));
      expect(await save(lines), JSON.stringify(change)).toMatchObject({
        tagsAdded: 0,
        tagsChanged: 1,
        taggingsAdded: 0,
      });
    }
    expect(await storedTag(tagIds.sacrificeMatters)).toMatchObject({
      childIds: [tagIds.opponentSacrificeMatters, tagIds.yourSacrificeMatters],
    });

    // Back to the first file, with every list in the opposite order.
    await save(functionTagLines);
    const reordered = (line: string) => {
      const value = JSON.parse(line) as Record<string, unknown[]>;
      for (const key of ["aliases", "parent_ids", "child_ids", "taggings"]) value[key]!.reverse();
      return JSON.stringify(value);
    };
    expect(await save(functionTagLines.map(reordered))).toMatchObject({
      tagsAdded: 0,
      tagsChanged: 0,
      taggingsAdded: 0,
    });
  });

  it("adds a new tag with its taggings", async () => {
    expect(await save(without(functionTagLines, tagIds.triggerOnceEachTurn))).toMatchObject({
      tags: FUNCTION_TAGS - 1,
      tagsAdded: FUNCTION_TAGS - 1,
      taggingsAdded: FUNCTION_TAGGINGS - 1,
    });
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();

    expect(await save(functionTagLines)).toMatchObject({
      tagsAdded: 1,
      tagsChanged: 0,
      taggingsAdded: 1,
    });
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toMatchObject({
      slug: "trigger-once-each-turn",
    });
    expect(await taggingsOf(tagIds.triggerOnceEachTurn)).toHaveLength(1);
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

  it("deletes the tags and taggings no longer in the file, and counts how many went", async () => {
    const padding = madeUpTags(20);
    await save([...functionTagLines, ...padding]);
    const stored = FUNCTION_TAGS + 20;

    const counts = await save([
      ...withLine(
        without(functionTagLines, tagIds.triggerOnceEachTurn),
        tagIds.synergySacrificeSelf,
        withoutTaggings(tagIds.synergySacrificeSelf, 1),
      ),
      ...padding,
    ]);

    // trigger-once-each-turn and its one tagging, and one of synergy-sacrifice-self's.
    expect(counts).toMatchObject({
      tags: stored - 1,
      tagsAdded: 0,
      tagsRemoved: 1,
      taggingsAdded: 0,
      taggingsRemoved: 2,
    });
    expect(counts).not.toHaveProperty("brakeOverridden");
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();
    expect(await taggingsOf(tagIds.triggerOnceEachTurn)).toEqual([]);
    expect(await taggingsOf(tagIds.synergySacrificeSelf)).toHaveLength(14);
    expect(await taggingCount()).toBe(FUNCTION_TAGGINGS - 2);
  });

  describe("odd lines", () => {
    const taggingsOfEach = async () =>
      Object.fromEntries(
        await Promise.all(
          Object.values(tagIds).map(async (id) => [id, await taggingsOf(id)] as const),
        ),
      );

    it("skips an odd line, lists it in the counts, and keeps its tag and taggings as stored, not counted as removed", async () => {
      await save(functionTagLines);
      const tagBefore = await storedTag(tagIds.synergySacrificeSelf);
      const taggingsBefore = await taggingsOfEach();

      // Missing from the file, synergy-sacrifice-self (1 of 5 tags, 15 of 156 taggings)
      // would trip the brake.
      const odd = changedTagLine(tagIds.synergySacrificeSelf, { slug: "", taggings: [] });
      const lines = withLine(
        withLine(functionTagLines, tagIds.synergySacrificeSelf, odd),
        tagIds.triggerOnceEachTurn,
        changedTagLine(tagIds.triggerOnceEachTurn, { aliases: ["once per turn"] }),
      );
      const counts = await save(lines);

      expect(counts).toEqual({
        lines: FUNCTION_TAGS,
        tags: FUNCTION_TAGS - 1,
        taggings: FUNCTION_TAGGINGS - 15,
        oddRecords: [
          {
            file: "function-tags.jsonl",
            line: 4,
            id: tagIds.synergySacrificeSelf,
            problem: expect.stringMatching(/^slug: /),
          },
        ],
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
    });

    it("keeps a tag whose ID is on two lines as stored, applying neither line", async () => {
      await save(functionTagLines);
      const tagBefore = await storedTag(tagIds.triggerOnceEachTurn);

      const counts = await save(
        withLines(functionTagLines, tagIds.triggerOnceEachTurn, [
          changedTagLine(tagIds.triggerOnceEachTurn, { aliases: ["once per turn"] }),
          changedTagLine(tagIds.triggerOnceEachTurn, { aliases: ["once a turn"], taggings: [] }),
        ]),
      );

      // Neither line is counted as read: trigger-once-each-turn's one tagging is on the first.
      expect(counts).toMatchObject({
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
    const saveArt = async () => {
      await save(artTagLines, { kind: "art" });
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
      const before = await saveArt();

      const counts = await save([...functionTagLines, elwingAsFunction]);

      expect(counts).toEqual({
        lines: FUNCTION_TAGS + 1,
        tags: FUNCTION_TAGS,
        taggings: FUNCTION_TAGGINGS,
        oddRecords: [
          {
            file: "function-tags.jsonl",
            line: FUNCTION_TAGS + 1,
            id: tagIds.elwing,
            problem: "tag ID stored as an art tag",
          },
        ],
        tagsAdded: FUNCTION_TAGS,
        tagsChanged: 0,
        tagsRemoved: 0,
        taggingsAdded: FUNCTION_TAGGINGS,
        taggingsRemoved: 0,
      });
      expect(await storedElwing()).toEqual(before);
    });

    it("counts a line whose tag ID is stored as the other kind toward the 10 odd lines a run allows", async () => {
      const before = await saveArt();

      const broken = Array.from({ length: 10 }, () => "{not json");
      await expect(save([...functionTagLines, ...broken, elwingAsFunction])).rejects.toThrow(
        /^more than 10 odd records/,
      );

      expect(await storedElwing()).toEqual(before);
      expect(await storedTags()).toHaveLength(ART_TAGS);
    });

    // The same three through a whole run, which finds the tags stored as the other kind
    // in its save, inside the run's transaction.
    it("a run skips a line whose tag ID is stored as the other kind as an odd record on that line, keeping that tag and its taggings", async () => {
      await load(fakeScryfallTags(), { kind: "art" });
      const before = await storedElwing();

      const fake = fakeScryfallTags({ oracle_tags: [...functionTagLines, elwingAsFunction] });
      const { counts } = await load(fake);

      expect(counts).toMatchObject({
        lines: FUNCTION_TAGS + 1,
        tags: FUNCTION_TAGS,
        taggings: FUNCTION_TAGGINGS,
        oddRecords: [
          {
            file: "oracle-tags-20261028210039.jsonl",
            line: FUNCTION_TAGS + 1,
            id: tagIds.elwing,
            problem: "tag ID stored as an art tag",
          },
        ],
        tagsAdded: FUNCTION_TAGS,
        taggingsAdded: FUNCTION_TAGGINGS,
      });
      expect(await storedElwing()).toEqual(before);
    });

    it("a run keeps a skipped tag's stored rows, so the brake doesn't count them as going", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      const tagBefore = await storedTag(tagIds.synergySacrificeSelf);
      const taggingsBefore = await taggingsOf(tagIds.synergySacrificeSelf);

      // 1 of 5 function tags and 15 of 156 taggings would trip the brake if they went.
      fake.state.oracle_tags = withLine(
        functionTagLines,
        tagIds.synergySacrificeSelf,
        changedTagLine(tagIds.synergySacrificeSelf, { slug: "" }),
      );
      fake.state.updatedAt = dayAfter(fake.state.updatedAt);
      const { counts } = await load(fake);

      expect(counts).toMatchObject({
        tags: FUNCTION_TAGS - 1,
        oddRecords: [{ line: 4, id: tagIds.synergySacrificeSelf }],
        tagsRemoved: 0,
        taggingsRemoved: 0,
      });
      expect(await storedTag(tagIds.synergySacrificeSelf)).toEqual(tagBefore);
      expect(await taggingsOf(tagIds.synergySacrificeSelf)).toEqual(taggingsBefore);
    });

    it("a run whose 11th odd record is a tag stored as the other kind fails, changes nothing and logs what it read", async () => {
      await load(fakeScryfallTags(), { kind: "art" });
      const before = await everything();

      const broken = Array.from({ length: 10 }, () => "{not json");
      const fake = fakeScryfallTags({
        oracle_tags: [...functionTagLines, ...broken, elwingAsFunction],
      });
      const tooMany = /^more than 10 odd records, .* First problems: \S+ line 6: not valid JSON/;
      expect(await fail(fake)).toMatch(tooMany);

      expect(await everything()).toEqual(before);
      const [failed] = await runs();
      expect(failed).toMatchObject({
        status: "failed",
        fileUri: fake.fileUri("oracle_tags"),
        counts: { lines: FUNCTION_TAGS + 11 },
      });
      const oddRecords = (failed?.counts as { oddRecords: { line: number; problem: string }[] })
        .oddRecords;
      expect(oddRecords).toHaveLength(11);
      expect(oddRecords[10]).toMatchObject({
        line: FUNCTION_TAGS + 11,
        id: tagIds.elwing,
        problem: "tag ID stored as an art tag",
      });
      expect(failed?.error).toMatch(tooMany);
    });

    it("adds nothing for a new tag whose line is odd", async () => {
      const fewer = without(functionTagLines, tagIds.triggerOnceEachTurn);
      await save(fewer);
      const counts = await save([
        ...fewer,
        changedTagLine(tagIds.triggerOnceEachTurn, { label: "" }),
      ]);
      expect(counts).toMatchObject({ tagsAdded: 0, taggingsAdded: 0 });
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();
    });

    it("can't match a line too broken to show its tag ID, so that tag is gone for the night", async () => {
      const lines = [...functionTagLines, ...madeUpTags(20)];
      await save(lines);

      const counts = await save(
        withLine(lines, tagIds.triggerOnceEachTurn, '{"object":"tag","id":'),
      );
      expect(counts).toMatchObject({
        oddRecords: [{ line: 5, problem: "not valid JSON" }],
        tagsRemoved: 1,
        taggingsRemoved: 1,
      });
      expect(counts.oddRecords[0]).not.toHaveProperty("id");
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();
    });
  });

  // The limit itself is in safety-brake.test.ts's table; a stopped run's row in
  // import-run.test.ts.
  describe("the safety brake", () => {
    it("stops a save that would remove more than 5% of the stored tags, changing nothing; --allow-missing lets it through", async () => {
      const padding = madeUpTags(20);
      await save([...functionTagLines, ...padding]);
      const before = await everything();

      // sacrifice-matters has no taggings of its own: only the tag count trips.
      const lines = [
        ...without(functionTagLines, tagIds.triggerOnceEachTurn, tagIds.sacrificeMatters),
        ...padding,
      ];
      await expect(save(lines)).rejects.toThrow(
        "safety brake: 2 of 25 function tags (8.0%) would go, so nothing was changed. " +
          "If the drop is real, rerun with --allow-missing.",
      );
      expect(await everything()).toEqual(before);

      expect(await save(lines, { allowMissing: true })).toMatchObject({
        tagsRemoved: 2,
        taggingsRemoved: 1,
        brakeOverridden: [{ what: "function tags", wouldGo: 2, outOf: 25 }],
      });
      expect(await storedTag(tagIds.sacrificeMatters)).toBeUndefined();
    });

    it("stops a save that would remove more than 5% of the stored taggings, even when as many are added", async () => {
      await save(functionTagLines);

      // 7 of 156 (4.5%) go.
      const fewer = withLine(
        functionTagLines,
        tagIds.yourSacrificeMatters,
        withoutTaggings(tagIds.yourSacrificeMatters, 7),
      );
      expect(await save(fewer)).toMatchObject({ tagsRemoved: 0, taggingsRemoved: 7 });
      await save(functionTagLines);
      const before = await everything();

      // 8 of 156 (5.1%) go and 8 new ones come: no net change, but the brake trips.
      const kept = JSON.parse(withoutTaggings(tagIds.yourSacrificeMatters, 8)) as {
        taggings: unknown[];
      };
      const added = Array.from({ length: 8 }, (_, n) => ({
        oracle_id: madeUpId(n),
        weight: "median",
      }));
      const swapped = withLine(
        functionTagLines,
        tagIds.yourSacrificeMatters,
        changedTagLine(tagIds.yourSacrificeMatters, { taggings: [...kept.taggings, ...added] }),
      );
      await expect(save(swapped)).rejects.toThrow(
        /^safety brake: 8 of 156 function taggings \(5\.1%\) would go/,
      );
      expect(await everything()).toEqual(before);

      expect(await save(swapped, { allowMissing: true })).toMatchObject({
        taggingsAdded: 8,
        taggingsRemoved: 8,
        brakeOverridden: [{ what: "function taggings", wouldGo: 8, outOf: 156 }],
      });
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS);
    });

    it("names both when tags and taggings would go", async () => {
      await save(functionTagLines);
      await expect(save(without(functionTagLines, tagIds.synergySacrificeSelf))).rejects.toThrow(
        "safety brake: 1 of 5 function tags (20.0%) and 15 of 156 function taggings (9.6%) " +
          "would go",
      );
    });

    it("counts only the file's own kind: a first function save beside stored art tags removes nothing", async () => {
      await save(artTagLines, { kind: "art" });
      expect(await save(functionTagLines)).toMatchObject({
        tagsAdded: FUNCTION_TAGS,
        tagsRemoved: 0,
        taggingsAdded: FUNCTION_TAGGINGS,
        taggingsRemoved: 0,
      });
      expect(await storedTag(tagIds.elwing)).toMatchObject({ kind: "art" });
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS + ART_TAGGINGS);

      // And the function file, saved again without a tag, leaves the art tags alone.
      const again = await save(without(functionTagLines, tagIds.triggerOnceEachTurn), {
        allowMissing: true,
      });
      expect(again).toMatchObject({ tagsRemoved: 1, taggingsRemoved: 1 });
      expect((await storedTags()).filter((stored) => stored.kind === "art")).toHaveLength(ART_TAGS);
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS - 1 + ART_TAGGINGS);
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

  it("reads both files as --check does, to the same counts and odd records", async () => {
    const odd = changedTagLine(tagIds.elwing, { slug: "" });
    const fake = fakeScryfallTags({
      art_tags: [...artTagLines.filter((line) => !line.includes(tagIds.elwing)), odd],
    });
    const outcomes = await loadBoth(fake);
    const report = await checkTags(clientFor(fake));

    for (const kind of TAG_KINDS) {
      const outcome = outcomes[kind];
      if (outcome.status !== "succeeded") throw new Error(`${kind}: ${outcome.status}`);
      const { tags, taggings, oddRecords } = outcome.counts;
      const { fileUri } = outcome;
      expect(report[kind]).toMatchObject({ fileUri, tags, taggings, oddRecords });
    }
    expect(report.function).toMatchObject({ tags: FUNCTION_TAGS, taggings: FUNCTION_TAGGINGS });
    expect(report.art).toMatchObject({ tags: ART_TAGS - 1, taggings: ART_TAGGINGS - 1 });
    expect(report.art.oddRecords).toHaveLength(1);
  });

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
      function: expect.objectContaining({
        status: "unchanged",
        fileUri: fake.fileUri("oracle_tags"),
      }),
      art: expect.objectContaining({ status: "succeeded", counts: expect.anything() }),
    });
    expect(results.art).toMatchObject({ counts: { tagsChanged: 1, tagsAdded: 0 } });
    expect(await storedTag(tagIds.zircon)).toMatchObject({ aliases: ["zircons"] });
    expect(await statuses("function")).toEqual(["succeeded", "unchanged"]);
    expect(await statuses("art")).toEqual(["succeeded", "succeeded"]);
    // The skipped file was found in the bulk-data list but never downloaded.
    const downloads = fake.requests.filter(
      (request) => request.url === fake.fileUri("oracle_tags"),
    );
    expect(downloads).toHaveLength(1);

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
    expect(first.art).toMatchObject({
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
    expect(second.function).toMatchObject({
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
    expect(braked.art).toMatchObject({
      status: "failed",
      error:
        "safety brake: 1 of 7 art tags (14.3%) would go, so nothing was changed. " +
        "If the drop is real, rerun with --allow-missing.",
    });
    expect(await stored()).toEqual(before);

    const allowed = await loadBoth(fake, { allowMissing: true });
    expect(allowed.function).toMatchObject({ status: "unchanged" });
    expect(allowed.art).toMatchObject({
      status: "succeeded",
      counts: {
        tagsRemoved: 1,
        taggingsRemoved: 1,
        brakeOverridden: [{ what: "art tags", wouldGo: 1, outOf: ART_TAGS }],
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
