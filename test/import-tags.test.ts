import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectForImport } from "@/db/client";
import type { Db } from "@/db/query";
import { importRun, tag, tagging } from "@/db/schema";
import type { ImportDb, Stager } from "@/db/staging";
import { userAgent, createHttpClient } from "@/lib/http-client";
import {
  checkTags,
  importTagFile,
  importTagFiles,
  type TagFileOutcome,
  type TagImportOptions,
} from "@/lib/scryfall/tag-import";
import { TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { readTags, TAG_FILES, TagTally, type TagRead } from "@/lib/scryfall/tags";
import { runCommand, runDamagedImport, steadyOutput } from "./command";
import { hasRealPostgres, openTestDatabase, resetTags, type TestDatabase } from "./db";
import {
  ART_TAGGINGS,
  ART_TAGS,
  artTagLines,
  changedTagLine,
  fakeScryfallTags,
  type FakeTagFiles,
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

// U+0000 and each half of 🃏's surrogate pair, alone: text Postgres can't store.
const unstorable = { "U+0000": "\0", "a high surrogate": "\ud83c", "a low surrogate": "\udccf" };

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

  const unstorableKept = Object.entries(unstorable).flatMap(([name, text]) =>
    (
      [
        ["slug", { slug: `sacrifice${text}` }],
        ["label", { label: `sacrifice${text}matters` }],
        ["aliases.1", { aliases: ["sac", `${text}sac`] }],
        ["description", { description: `Cards that${text} sacrifice` }],
      ] as const
    ).map(([path, changes]) => ({ name, path, changes })),
  );

  it.each(unstorableKept)(
    "skips a line with $name in its $path as an odd record, naming the tag and where",
    async ({ path, changes }) => {
      const { tags, tally } = await read("function", [
        tagLine(tagIds.triggerOnceEachTurn),
        changedTagLine(tagIds.sacrificeMatters, changes),
      ]);
      expect(tags.map((tag) => tag.id)).toEqual([tagIds.triggerOnceEachTurn]);
      expect(tally.oddRecords).toEqual([
        {
          file: expect.stringMatching(/\.jsonl$/),
          line: 2,
          id: tagIds.sacrificeMatters,
          problem: `${path}: has U+0000 or half of a surrogate pair, which Postgres can't store`,
        },
      ]);
    },
  );

  it("reads a character written as a surrogate pair, and a backslash before u0000, as they are", async () => {
    // 🃏 as Scryfall could write it, escaped, and as it is.
    const line = changedTagLine(tagIds.sacrificeMatters, {
      label: "JOKER joker",
      aliases: ["\\u0000", "\\\\ud83c", "🃏"],
      description: "\\u0000 is six characters",
    }).replace("JOKER", "\\ud83c\\udccf");
    const { tags, tally } = await read("function", [line]);
    expect(tally.oddRecords).toEqual([]);
    expect(tags[0]).toMatchObject({
      label: "🃏 joker",
      aliases: ["\\u0000", "\\\\ud83c", "🃏"],
      description: "\\u0000 is six characters",
    });
  });

  it("doesn't check text the import doesn't keep: a tagging's weight and annotation, its address, or a field we don't name", async () => {
    const { taggings } = JSON.parse(tagLine(tagIds.triggerOnceEachTurn)) as {
      taggings: { oracle_id: string }[];
    };
    const line = changedTagLine(tagIds.triggerOnceEachTurn, {
      uri: "https://scryfall.com/\0",
      taggings: taggings.map((tagging) => ({ ...tagging, weight: "\ud83c", annotation: "\0" })),
      "note\udccf": "\0",
    });
    const { tags, tally } = await read("function", [line]);
    expect(tally.oddRecords).toEqual([]);
    expect(tags[0]?.taggings).toEqual(taggings.map((tagging) => tagging.oracle_id));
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

  // opponent-sacrifice-matters (19 taggings) on an odd line and a valid one, in either
  // order, beside synergy-sacrifice-self (15 taggings).
  const oddOpponent = changedTagLine(tagIds.opponentSacrificeMatters, { slug: "" });
  const opponent = tagLine(tagIds.opponentSacrificeMatters);
  it.each([
    ["before", [oddOpponent, opponent], 1],
    ["after", [opponent, oddOpponent], 2],
  ])("doesn't count a tag whose ID is on an odd line %s its valid line", async (_, lines, line) => {
    const { tally } = await read("function", [...lines, tagLine(tagIds.synergySacrificeSelf)]);
    expect(tally.summary()).toEqual({
      lines: 3,
      tags: 1,
      taggings: 15,
      oddRecords: [
        {
          file: expect.any(String),
          line,
          id: tagIds.opponentSacrificeMatters,
          problem: expect.stringMatching(/^slug: /),
        },
      ],
    });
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
  return createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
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

  type Fake = ReturnType<typeof fakeScryfallTags>;
  type LoadOptions = Partial<Pick<TagImportOptions, "kind" | "allowMissing" | "force">>;
  const run = (fake: Fake, options: LoadOptions = {}) =>
    importTagFile({
      kind: "function",
      db: database.db,
      client: clientFor(fake),
      ...options,
    });
  const load = async (fake: Fake, options: LoadOptions = {}) => {
    const result = await run(fake, options);
    if (result.status !== "succeeded") throw new Error(`expected a load, got ${result.status}`);
    return result;
  };
  const fail = async (fake: Fake, options: LoadOptions = {}) => {
    const result = await run(fake, options);
    if (result.status !== "failed") throw new Error(`expected a failure, got ${result.status}`);
    return result.error;
  };

  const bulkType = { function: "oracle_tags", art: "art_tags" } as const;
  // Scryfall builds the next file of a kind a day after the last, holding `lines`, as it
  // does each night, so a run loads it without `force`.
  const publish = (fake: Fake, lines: string[], kind: TagKind = "function") => {
    const type = bulkType[kind];
    fake.state[type] = lines;
    const last = fake.state.updatedAtOf?.[type] ?? fake.state.updatedAt;
    fake.state.updatedAtOf = { ...fake.state.updatedAtOf, [type]: dayAfter(last) };
  };
  // The next night's run, on `lines`: loaded, with its counts, or failed, with its message.
  const loadNext = async (fake: Fake, lines: string[], options: LoadOptions = {}) => {
    publish(fake, lines, options.kind);
    return (await load(fake, options)).counts;
  };
  const failNext = (fake: Fake, lines: string[], options: LoadOptions = {}) => {
    publish(fake, lines, options.kind);
    return fail(fake, options);
  };
  // The name odd records give the function file the fake serves now.
  const functionFile = (fake: Fake) => basename(fake.fileUri("oracle_tags"), ".gz");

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
  // Every tag and tagging stored, to show a failed run changed nothing.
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

    // Every tagging, by oracle ID, though no printing is loaded (decision 57).
    expect(await taggingCount()).toBe(FUNCTION_TAGGINGS);
    expect(await taggingsOf(tagIds.triggerOnceEachTurn)).toEqual([
      "322f44f0-e6da-4ee0-b474-e7d5e9a461c5",
    ]);
    expect(await taggingsOf(tagIds.synergySacrificeSelf)).toHaveLength(15);
    expect(await taggingsOf(tagIds.sacrificeMatters)).toEqual([]);
    // A tagging is its tag and what it tags; no weight or annotation (decision 57).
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

  const withLines = (lines: string[], id: string, replacement: string[]) =>
    lines.flatMap((line) => (line.includes(`"id":"${id}"`) ? replacement : [line]));
  const withLine = (lines: string[], id: string, line: string) => withLines(lines, id, [line]);
  const without = (lines: string[], ...ids: string[]) =>
    lines.filter((line) => !ids.some((id) => line.includes(`"id":"${id}"`)));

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
    const counts = await loadNext(
      fake,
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
      peakMemoryMb: expect.any(Number),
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
    const fake = fakeScryfallTags();
    let lines = functionTagLines;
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
      lines = withLine(lines, id, changedTagLine(id, change));
      expect(await loadNext(fake, lines), JSON.stringify(change)).toMatchObject({
        tagsAdded: 0,
        tagsChanged: 1,
        taggingsAdded: 0,
      });
    }
    expect(await storedTag(tagIds.sacrificeMatters)).toMatchObject({
      childIds: [tagIds.opponentSacrificeMatters, tagIds.yourSacrificeMatters],
    });

    // Back to the first file, with every list in the opposite order.
    await loadNext(fake, functionTagLines);
    const reordered = (line: string) => {
      const value = JSON.parse(line) as Record<string, unknown[]>;
      for (const key of ["aliases", "parent_ids", "child_ids", "taggings"]) value[key]!.reverse();
      return JSON.stringify(value);
    };
    expect(await loadNext(fake, functionTagLines.map(reordered))).toMatchObject({
      tagsAdded: 0,
      tagsChanged: 0,
      taggingsAdded: 0,
    });
  });

  it("adds a new tag with its taggings", async () => {
    const fake = fakeScryfallTags();
    expect(
      await loadNext(fake, without(functionTagLines, tagIds.triggerOnceEachTurn)),
    ).toMatchObject({
      tags: FUNCTION_TAGS - 1,
      tagsAdded: FUNCTION_TAGS - 1,
      taggingsAdded: FUNCTION_TAGGINGS - 1,
    });
    expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();

    expect(await loadNext(fake, functionTagLines)).toMatchObject({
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
  const withoutTaggings = (id: string, n: number) => {
    const line = JSON.parse(tagLine(id)) as { taggings: unknown[] };
    return changedTagLine(id, { taggings: line.taggings.slice(n) });
  };

  it("deletes the tags and taggings no longer in the file, and counts how many went", async () => {
    const fake = fakeScryfallTags();
    const padding = madeUpTags(20);
    await loadNext(fake, [...functionTagLines, ...padding]);
    const stored = FUNCTION_TAGS + 20;

    const counts = await loadNext(fake, [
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

    it("skips an odd line, lists it in the counts, and keeps its tag and taggings as stored, so the brake doesn't count them as going", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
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
      const counts = await loadNext(fake, lines);

      expect(counts).toEqual({
        lines: FUNCTION_TAGS,
        tags: FUNCTION_TAGS - 1,
        taggings: FUNCTION_TAGGINGS - 15,
        oddRecords: [
          {
            file: functionFile(fake),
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
        peakMemoryMb: expect.any(Number),
      });
      expect(await storedTag(tagIds.synergySacrificeSelf)).toEqual(tagBefore);
      expect(await taggingsOfEach()).toEqual(taggingsBefore);
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toMatchObject({
        aliases: ["once per turn"],
      });
    });

    it("keeps a tag whose ID is on two lines as stored, applying neither line", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      const tagBefore = await storedTag(tagIds.triggerOnceEachTurn);

      const counts = await loadNext(
        fake,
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

    // opponent-sacrifice-matters on an odd line and on a valid one that would change its
    // aliases and all 19 taggings.
    const opponent = tagIds.opponentSacrificeMatters;
    const oddOpponent = changedTagLine(opponent, { slug: "" });
    const upperOddOpponent = changedTagLine(opponent, { id: opponent.toUpperCase(), slug: "" });
    const changedOpponent = changedTagLine(opponent, {
      aliases: ["opponent sacrifices"],
      taggings: Array.from({ length: 19 }, (_, n) => ({ oracle_id: madeUpId(2000 + n) })),
    });
    it.each([
      ["before", [oddOpponent, changedOpponent], 1, opponent],
      ["before (uppercase ID)", [upperOddOpponent, changedOpponent], 1, opponent.toUpperCase()],
      ["after", [changedOpponent, oddOpponent], 2, opponent],
      ["after (uppercase ID)", [changedOpponent, upperOddOpponent], 2, opponent.toUpperCase()],
    ])(
      "keeps a tag as stored when a line showing its ID is odd %s its valid line, and counts only the tags applied",
      async (_, opponentLines, line, reportedId) => {
        const fake = fakeScryfallTags();
        await loadNext(fake, [tagLine(opponent)]);
        const stored = async () => ({
          tag: await storedTag(opponent),
          taggings: await taggingsOf(opponent),
        });
        const before = await stored();
        expect(before.taggings).toHaveLength(19);

        const counts = await loadNext(fake, [
          ...opponentLines,
          tagLine(tagIds.synergySacrificeSelf),
        ]);

        // Only synergy-sacrifice-self, new with 15 taggings, is read and applied.
        expect(counts).toEqual({
          lines: 3,
          tags: 1,
          taggings: 15,
          oddRecords: [
            {
              file: functionFile(fake),
              line,
              id: reportedId,
              problem: expect.stringMatching(/^slug: /),
            },
          ],
          tagsAdded: 1,
          tagsChanged: 0,
          tagsRemoved: 0,
          taggingsAdded: 15,
          taggingsRemoved: 0,
          peakMemoryMb: expect.any(Number),
        });
        expect(await stored()).toEqual(before);
      },
    );

    // elwing, an art tag with one tagging, as the art tag file stores it.
    const storedElwing = async () => ({
      tag: await storedTag(tagIds.elwing),
      taggings: await database.db.select().from(tagging).where(eq(tagging.tagId, tagIds.elwing)),
    });
    // A function tag line under elwing's ID, with one tagging.
    const elwingAsFunction = changedTagLine(tagIds.triggerOnceEachTurn, {
      id: tagIds.elwing,
      slug: "elwing-function",
    });

    it("skips a line whose tag ID is stored as the other kind as an odd record on that line, keeping that tag and its taggings as stored", async () => {
      const fake = fakeScryfallTags();
      await load(fake, { kind: "art" });
      const before = await storedElwing();
      expect(before.taggings).toHaveLength(1);

      const counts = await loadNext(fake, [...functionTagLines, elwingAsFunction]);

      expect(counts).toEqual({
        lines: FUNCTION_TAGS + 1,
        tags: FUNCTION_TAGS,
        taggings: FUNCTION_TAGGINGS,
        oddRecords: [
          {
            file: functionFile(fake),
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
        peakMemoryMb: expect.any(Number),
      });
      expect(await storedElwing()).toEqual(before);
    });

    it("counts a line whose tag ID is stored as the other kind toward the 10 odd lines a run allows: the 11th fails the run, which changes nothing and logs what it read", async () => {
      const fake = fakeScryfallTags();
      await load(fake, { kind: "art" });
      const before = await everything();

      const broken = Array.from({ length: 10 }, () => "{not json");
      const tooMany = /^more than 10 odd records, .* First problems: \S+ line 6: not valid JSON/;
      expect(await failNext(fake, [...functionTagLines, ...broken, elwingAsFunction])).toMatch(
        tooMany,
      );

      expect(await everything()).toEqual(before);
      expect(await storedTags()).toHaveLength(ART_TAGS);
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
      const fake = fakeScryfallTags();
      const fewer = without(functionTagLines, tagIds.triggerOnceEachTurn);
      await loadNext(fake, fewer);
      const counts = await loadNext(fake, [
        ...fewer,
        changedTagLine(tagIds.triggerOnceEachTurn, { label: "" }),
      ]);
      expect(counts).toMatchObject({ tagsAdded: 0, taggingsAdded: 0 });
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();
    });

    const cantStore = "has U+0000 or half of a surrogate pair, which Postgres can't store";

    it("skips a line holding text Postgres can't store, keeping a stored tag as it is and adding none for a new ID, applies the other lines, and logs the odd lines", async () => {
      const fake = fakeScryfallTags();
      const fewer = without(functionTagLines, tagIds.triggerOnceEachTurn);
      await loadNext(fake, fewer);
      const tagBefore = await storedTag(tagIds.synergySacrificeSelf);
      const taggingsBefore = await taggingsOfEach();

      // Applied, synergy-sacrifice-self's line would drop all 15 of its taggings.
      const badReplacement = changedTagLine(tagIds.synergySacrificeSelf, {
        label: "synergy\0sacrifice-self",
        taggings: [],
      });
      const badNewTag = changedTagLine(tagIds.triggerOnceEachTurn, { description: "\udccf" });
      const goodChange = changedTagLine(tagIds.sacrificeMatters, {
        label: "JOKER sacrifice matters",
        aliases: ["\\u0000"],
      }).replace("JOKER", "\\ud83c\\udccf");
      const lines = [
        ...withLine(
          withLine(fewer, tagIds.synergySacrificeSelf, badReplacement),
          tagIds.sacrificeMatters,
          goodChange,
        ),
        badNewTag,
      ];
      const counts = await loadNext(fake, lines);

      const oddRecords = [
        {
          file: functionFile(fake),
          line: lines.indexOf(badReplacement) + 1,
          id: tagIds.synergySacrificeSelf,
          problem: `label: ${cantStore}`,
        },
        {
          file: functionFile(fake),
          line: lines.indexOf(badNewTag) + 1,
          id: tagIds.triggerOnceEachTurn,
          problem: `description: ${cantStore}`,
        },
      ];
      expect(counts).toMatchObject({
        oddRecords,
        tagsAdded: 0,
        tagsChanged: 1,
        tagsRemoved: 0,
        taggingsAdded: 0,
        taggingsRemoved: 0,
      });
      expect(await storedTag(tagIds.synergySacrificeSelf)).toEqual(tagBefore);
      expect(await taggingsOfEach()).toEqual(taggingsBefore);
      expect(await storedTag(tagIds.triggerOnceEachTurn)).toBeUndefined();
      expect(await storedTag(tagIds.sacrificeMatters)).toMatchObject({
        label: "🃏 sacrifice matters",
        aliases: ["\\u0000"],
      });
      expect((await runs()).at(-1)).toMatchObject({
        status: "succeeded",
        counts: { oddRecords },
      });
    });

    it("skips 10 lines holding text Postgres can't store, and fails the run at an 11th, changing nothing and logging what it read", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      const bad = Object.values(unstorable).flatMap((text, k) =>
        Array.from({ length: 4 }, (_, n) =>
          changedTagLine(tagIds.triggerOnceEachTurn, { id: madeUpId(4 * k + n), label: text }),
        ),
      );
      const changed = (aliases: string[]) =>
        withLine(
          functionTagLines,
          tagIds.sacrificeMatters,
          changedTagLine(tagIds.sacrificeMatters, { aliases }),
        );

      const ten = await loadNext(fake, [...changed(["sac"]), ...bad.slice(0, 10)]);
      expect(ten).toMatchObject({ tagsAdded: 0, tagsChanged: 1 });
      expect(ten.oddRecords).toHaveLength(10);
      expect(await storedTag(tagIds.sacrificeMatters)).toMatchObject({ aliases: ["sac"] });
      const before = await everything();

      const tooMany =
        /^more than 10 odd records, .* First problems: \S+ line 6 \(00000000-0000-4000-8000-000000000000\): label: has U\+0000 or half of a surrogate pair/;
      expect(await failNext(fake, [...changed(["sacrifice"]), ...bad.slice(0, 11)])).toMatch(
        tooMany,
      );
      expect(await everything()).toEqual(before);
      const failed = (await runs()).at(-1);
      expect(failed).toMatchObject({ status: "failed", counts: { lines: FUNCTION_TAGS + 11 } });
      expect((failed?.counts as { oddRecords: unknown[] }).oddRecords).toHaveLength(11);
      expect(failed?.error).toMatch(tooMany);
    });

    it("can't match a line too broken to show its tag ID, so that tag is gone for the night", async () => {
      const fake = fakeScryfallTags();
      const lines = [...functionTagLines, ...madeUpTags(20)];
      await loadNext(fake, lines);

      const counts = await loadNext(
        fake,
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
    it("stops a run that would remove more than 5% of the stored tags, changing nothing; rerun with --allow-missing, it goes through", async () => {
      const fake = fakeScryfallTags();
      const padding = madeUpTags(20);
      await loadNext(fake, [...functionTagLines, ...padding]);
      const before = await everything();

      // sacrifice-matters has no taggings of its own: only the tag count trips.
      const lines = [
        ...without(functionTagLines, tagIds.triggerOnceEachTurn, tagIds.sacrificeMatters),
        ...padding,
      ];
      expect(await failNext(fake, lines)).toBe(
        "safety brake: 2 of 25 function tags (8.0%) would go, so nothing was changed. " +
          "If the drop is real, rerun with --allow-missing.",
      );
      expect(await everything()).toEqual(before);

      const { counts } = await load(fake, { allowMissing: true });
      expect(counts).toMatchObject({
        tagsRemoved: 2,
        taggingsRemoved: 1,
        brakeOverridden: [{ what: "function tags", wouldGo: 2, outOf: 25 }],
      });
      expect(await storedTag(tagIds.sacrificeMatters)).toBeUndefined();
    });

    it("stops a run that would remove more than 5% of the stored taggings, even when as many are added", async () => {
      const fake = fakeScryfallTags();
      await load(fake);

      // 7 of 156 (4.5%) go.
      const fewer = withLine(
        functionTagLines,
        tagIds.yourSacrificeMatters,
        withoutTaggings(tagIds.yourSacrificeMatters, 7),
      );
      expect(await loadNext(fake, fewer)).toMatchObject({ tagsRemoved: 0, taggingsRemoved: 7 });
      await loadNext(fake, functionTagLines);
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
      expect(await failNext(fake, swapped)).toMatch(
        /^safety brake: 8 of 156 function taggings \(5\.1%\) would go/,
      );
      expect(await everything()).toEqual(before);

      const { counts } = await load(fake, { allowMissing: true });
      expect(counts).toMatchObject({
        taggingsAdded: 8,
        taggingsRemoved: 8,
        brakeOverridden: [{ what: "function taggings", wouldGo: 8, outOf: 156 }],
      });
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS);
    });

    it("names both when tags and taggings would go", async () => {
      const fake = fakeScryfallTags();
      await load(fake);
      expect(await failNext(fake, without(functionTagLines, tagIds.synergySacrificeSelf))).toMatch(
        "safety brake: 1 of 5 function tags (20.0%) and 15 of 156 function taggings (9.6%) " +
          "would go",
      );
    });

    it("counts only the file's own kind: a first function load beside stored art tags removes nothing", async () => {
      const fake = fakeScryfallTags();
      await load(fake, { kind: "art" });
      expect((await load(fake)).counts).toMatchObject({
        tagsAdded: FUNCTION_TAGS,
        tagsRemoved: 0,
        taggingsAdded: FUNCTION_TAGGINGS,
        taggingsRemoved: 0,
      });
      expect(await storedTag(tagIds.elwing)).toMatchObject({ kind: "art" });
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS + ART_TAGGINGS);

      // And the function file, loaded again without a tag, leaves the art tags alone.
      const again = await loadNext(fake, without(functionTagLines, tagIds.triggerOnceEachTurn), {
        allowMissing: true,
      });
      expect(again).toMatchObject({ tagsRemoved: 1, taggingsRemoved: 1 });
      expect((await storedTags()).filter((stored) => stored.kind === "art")).toHaveLength(ART_TAGS);
      expect(await taggingCount()).toBe(FUNCTION_TAGGINGS - 1 + ART_TAGGINGS);
    });
  });
  // The function tag file deleted or cut short after it was downloaded, before it is
  // read, in a process of its own: a stream error nothing listens for stops the process,
  // where the run must fail and be logged (test/damaged-download.ts).
  describe.runIf(hasRealPostgres)("that can't be read", { timeout: 30_000 }, () => {
    const relabelled = changedTagLine(tagIds.sacrificeMatters, { label: "sacrifice payoffs" });
    const next = {
      oracle_tags: functionTagLines.map((line) =>
        line === tagLine(tagIds.sacrificeMatters) ? relabelled : line,
      ),
      updatedAtOf: { oracle_tags: dayAfter(fakeScryfallTags().state.updatedAt) },
    };

    it.each([
      ["deleted", "missing", /^ENOENT: no such file or directory, open '.*\.jsonl\.gz'$/],
      ["cut short", "truncated", /^unexpected end of file$/],
    ] as const)(
      "%s, fails the run and logs it, changing nothing and leaving no download behind; a retry loads it",
      async (_, damage, error) => {
        await load(fakeScryfallTags());
        const before = await everything();

        const failed = await runDamagedImport("function tags", damage, { tags: next });
        expect(failed.outcome).toMatchObject({
          status: "failed",
          error: expect.stringMatching(error),
        });
        expect(failed.leftovers).toEqual([]);
        expect(await everything()).toEqual(before);
        expect((await runs()).map((run) => run.status)).toEqual(["succeeded", "failed"]);

        const retried = await runDamagedImport("function tags", undefined, { tags: next });
        expect(retried.outcome.status).toBe("succeeded");
        expect(await storedTag(tagIds.sacrificeMatters)).toMatchObject({
          label: "sacrifice payoffs",
        });
      },
    );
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

  it("a second 429 on the function file stops the art file too, before it sends a request (decision 139)", async () => {
    const fake = fakeScryfallTags();
    // Scryfall answers every download of the function file with a 429.
    const limited = async (input: string | URL | Request, init?: RequestInit) => {
      const response = await fake.fetch(input, init);
      return String(input) === fake.fileUri("oracle_tags")
        ? new Response("Too Many Requests", { status: 429 })
        : response;
    };
    const waits: number[] = [];
    const client = createHttpClient({
      fetch: limited,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    const results = await importTagFiles({ db: database.db, client });

    expect(results.function).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/HTTP 429 again/),
    });
    expect(results.art).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/HTTP 429/),
    });
    // The function file's one wait through the lockout; nothing for Scryfall about the
    // art file at all.
    expect(waits).toEqual([30_000]);
    expect(fake.requests.filter((request) => /art[-_]tags/.test(request.url))).toEqual([]);
    expect(await stored()).toMatchObject({ art_tags: 0, art_taggings: 0 });
    expect(await statuses("art")).toEqual(["failed"]);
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

// The command itself, its downloads answered by the fake Scryfall tag files
// (test/fake-downloads.ts) and its two runs on the worker's database: what it prints and
// its exit code.
// Each command takes 1 to 3 seconds to start and run, more on a loaded machine.
describe.runIf(hasRealPostgres)("npm run import:tags", { timeout: 30_000 }, () => {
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

  const importTagsCommand = async (args: string[], tags: Partial<FakeTagFiles> = {}) => {
    const ran = await runCommand("src/imports/tags.ts", args, { downloads: { tags } });
    return { ...ran, stdout: steadyOutput(ran.stdout) };
  };
  const fake = fakeScryfallTags();
  const functionFile = fake.fileUri("oracle_tags");
  const artFile = fake.fileUri("art_tags");
  const tags = () => database.db.select({ kind: tag.kind }).from(tag);

  it("with --check, reports what it read in each file and writes nothing", async () => {
    expect(await importTagsCommand(["--check"])).toEqual({
      status: 0,
      stdout: [
        "import:tags --check (nothing written)",
        "  Oracle Tags",
        `    file      ${functionFile} (${fake.file("oracle_tags").length} bytes)`,
        `    tags      ${FUNCTION_TAGS}`,
        `    taggings  ${FUNCTION_TAGGINGS}`,
        "    odd       0",
        "  Art Tags",
        `    file      ${artFile} (${fake.file("art_tags").length} bytes)`,
        `    tags      ${ART_TAGS}`,
        `    taggings  ${ART_TAGGINGS}`,
        "    odd       0",
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: "",
    });
    expect(await tags()).toEqual([]);
  });

  it("prints each file's run with every value in one column, peak memory's included, each odd line as a warning, then two files no newer", async () => {
    // Elwing, with its one tagging, read as an odd line.
    const oddAt = artTagLines.findIndex((line) => line.includes(tagIds.elwing));
    const artTags = artTagLines.with(oddAt, changedTagLine(tagIds.elwing, { slug: "" }));
    expect(await importTagsCommand([], { art_tags: artTags })).toEqual({
      status: 0,
      stdout: [
        `import:tags: Oracle Tags succeeded, ${functionFile}`,
        `  tags        ${FUNCTION_TAGS} read, ${FUNCTION_TAGS} added, 0 changed, 0 removed`,
        `  taggings    ${FUNCTION_TAGGINGS} read, ${FUNCTION_TAGGINGS} added, 0 removed`,
        "  odd         0 lines skipped",
        `import:tags: Art Tags succeeded, ${artFile}`,
        `  tags        ${ART_TAGS - 1} read, ${ART_TAGS - 1} added, 0 changed, 0 removed`,
        `  taggings    ${ART_TAGGINGS - 1} read, ${ART_TAGGINGS - 1} added, 0 removed`,
        "  odd         1 lines skipped",
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: `  warning: ${basename(artFile, ".gz")} line ${oddAt + 1} (${tagIds.elwing}): slug: Too small: expected string to have >=1 characters\n`,
    });
    expect(await importTagsCommand([])).toEqual({
      status: 0,
      stdout: [
        `import:tags: Oracle Tags unchanged, ${functionFile}`,
        `import:tags: Art Tags unchanged, ${artFile}`,
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("prints the file that loaded, then exits with 1 naming the one that failed", async () => {
    expect(await importTagsCommand([], { text: { art_tags: "not a tag file" } })).toEqual({
      status: 1,
      stdout: [
        `import:tags: Oracle Tags succeeded, ${functionFile}`,
        `  tags        ${FUNCTION_TAGS} read, ${FUNCTION_TAGS} added, 0 changed, 0 removed`,
        `  taggings    ${FUNCTION_TAGGINGS} read, ${FUNCTION_TAGGINGS} added, 0 removed`,
        "  odd         0 lines skipped",
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: [
        `import:tags: Art Tags failed: ${basename(artFile, ".gz")} holds no tags, so Scryfall may have changed the format`,
        "import:tags: Art Tags failed; see above",
        "",
      ].join("\n"),
    });
    expect(new Set((await tags()).map(({ kind }) => kind))).toEqual(new Set(["function"]));
  });
});

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Both tag files loading at once, each its own run on its own physical session, as two
// `npm run import:tags` overlapping would. Postgres only: PGlite has one session.
describe.runIf(hasRealPostgres)("both tag files saved at once", () => {
  let observer: TestDatabase;

  beforeAll(async () => {
    observer = await openTestDatabase();
  });
  beforeEach(async () => {
    await resetTags(observer);
  });
  afterAll(async () => {
    await observer.close();
  });

  // A tag ID neither kind has stored, on a line of each file: a function tag tagging
  // one card, and an art tag tagging one artwork.
  const sharedId = madeUpId(0x5eed);
  const fake = fakeScryfallTags({
    oracle_tags: [
      ...functionTagLines,
      changedTagLine(tagIds.triggerOnceEachTurn, { id: sharedId, slug: "shared-function" }),
    ],
    art_tags: [...artTagLines, changedTagLine(tagIds.elwing, { id: sharedId, slug: "shared-art" })],
  });
  const client = clientFor(fake);
  const importKind = (kind: TagKind, db: ImportDb = connectForImport()) =>
    importTagFile({ kind, db, client });

  // What a run reports, and what the two runs leave stored, without the timestamps and
  // peak memory that differ between runs.
  const reported = ({ counts: { peakMemoryMb, ...counts }, ...outcome }: TagFileOutcome) => {
    expect(peakMemoryMb).toEqual(expect.any(Number));
    return { ...outcome, counts };
  };
  const loaded = async (outcomes: Record<TagKind, TagFileOutcome>) => {
    const tags = await observer.rows<{ id: string }>(sql`
      SELECT id, kind, slug, label, aliases, description, parent_ids, child_ids
      FROM tag ORDER BY id`);
    const taggings = await observer.rows<{ tag_id: string }>(sql`
      SELECT tag_id, oracle_id, illustration_id FROM tagging
      ORDER BY tag_id, oracle_id, illustration_id`);
    return {
      runs: { function: reported(outcomes.function), art: reported(outcomes.art) },
      shared: {
        tag: tags.filter(({ id }) => id === sharedId),
        taggings: taggings.filter(({ tag_id }) => tag_id === sharedId),
      },
      others: {
        tags: tags.filter(({ id }) => id !== sharedId),
        taggings: taggings.filter(({ tag_id }) => tag_id !== sharedId),
      },
    };
  };
  // The two files loaded one after the other.
  const oneThenOther = async (first: TagKind, second: TagKind) => {
    await resetTags(observer);
    const outcomes = { [first]: await importKind(first), [second]: await importKind(second) };
    return loaded(outcomes as Record<TagKind, TagFileOutcome>);
  };

  // A handle whose save transaction stops after its `after`th statement until resumed.
  function stopsInSave(after: number) {
    const connection = connectForImport();
    const stopped = signal();
    const resume = signal();
    let statements = 0;
    const counted = (tx: Db) =>
      new Proxy(tx, {
        get(target, key) {
          if (key !== "execute") return Reflect.get(target, key);
          return async (...args: Parameters<Db["execute"]>) => {
            const result = await target.execute(...args);
            if (++statements === after) {
              stopped.resolve();
              await resume.promise;
            }
            return result;
          };
        },
      });
    const handle: ImportDb = {
      withSession: (work) =>
        connection.withSession((db, stage) =>
          work(
            new Proxy(db, {
              get(target, key) {
                if (key !== "transaction") return Reflect.get(target, key);
                return (save: (tx: Db) => Promise<unknown>, config?: unknown) =>
                  target.transaction((tx) => save(counted(tx)), config as never);
              },
            }),
            stage,
          ),
        ),
    };
    return { handle, stopped: stopped.promise, resume: resume.resolve };
  }

  // Any session of this test's database waiting for a lock.
  const lockWaits = async () =>
    (
      await observer.rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM pg_locks JOIN pg_stat_activity USING (pid)
        WHERE NOT granted AND datname = current_database()`)
    )[0]!.n;

  it.each([
    ["art", "function"],
    ["function", "art"],
  ] as const)(
    "with the %s file's save stopped after any one of its statements, the %s file loads as if one loaded after the other: the shared ID is one kind's tag, with that kind's taggings only",
    async (first, second) => {
      const serial = [await oneThenOther(first, second), await oneThenOther(second, first)];
      // In each order the shared ID is the first file's tag, with only that file's
      // tagging, and the second file skips its line; every other tag of both kinds stays.
      for (const [order, winner] of [
        [serial[0]!, first],
        [serial[1]!, second],
      ] as const) {
        expect(order.runs).toMatchObject({
          function: { status: "succeeded" },
          art: { status: "succeeded" },
        });
        expect(order.shared.tag).toMatchObject([{ kind: winner, slug: `shared-${winner}` }]);
        expect(order.shared.taggings).toHaveLength(1);
        expect(order.others.tags).toHaveLength(FUNCTION_TAGS + ART_TAGS);
      }
      expect(serial[0]!.others).toEqual(serial[1]!.others);
      const legal = serial.map(({ runs, shared }) => ({ runs, shared }));

      let stops = 0;
      for (let after = 1; ; after++) {
        await resetTags(observer);
        const save = stopsInSave(after);
        const firstRun = importKind(first, save.handle);
        const stopped = await Promise.race([
          save.stopped.then(() => true),
          firstRun.then(() => false),
        ]);
        if (!stopped) break;
        stops += 1;
        // Reading the tag table, as search does, doesn't wait for the stopped save.
        await observer.rows(sql`SELECT count(*) FROM tag`);
        // The other file loads while this save is stopped. Once it has finished or waits
        // for a lock, the stopped save goes on: neither waits on the other.
        let secondDone = false;
        const secondRun = importKind(second).finally(() => {
          secondDone = true;
        });
        try {
          await expect.poll(async () => secondDone || (await lockWaits()) > 0).toBe(true);
        } finally {
          save.resume();
        }
        const outcomes = { [first]: await firstRun, [second]: await secondRun };
        const { others, ...result } = await loaded(outcomes as Record<TagKind, TagFileOutcome>);
        expect(legal, `stopped after statement ${after}`).toContainEqual(result);
        expect(others).toEqual(serial[0]!.others);
      }
      expect(stops).toBeGreaterThan(5);
    },
    60_000,
  );

  // The run's outcome, or a failure once the poll's timeout passes, so a run that waits
  // on a stopped one fails the test instead of hanging it.
  async function finished(run: Promise<TagFileOutcome>) {
    let done = false;
    void run.then(() => {
      done = true;
    });
    await expect.poll(() => done, { timeout: 10_000 }).toBe(true);
    return reported(await run);
  }

  // A handle whose staging stops after its first row until resumed.
  function stopsInStaging() {
    const connection = connectForImport();
    const stopped = signal();
    const resume = signal();
    async function* firstRowThenStop(rows: Parameters<Stager>[1]) {
      for await (const row of rows) {
        yield row;
        stopped.resolve();
        await resume.promise;
      }
    }
    const handle: ImportDb = {
      withSession: (work) =>
        connection.withSession((db, stage) =>
          work(db, (table, rows) => stage(table, firstRowThenStop(rows))),
        ),
    };
    return { handle, stopped: stopped.promise, resume: resume.resolve };
  }

  it.each([
    ["art", "function"],
    ["function", "art"],
  ] as const)(
    "the %s file stopped in its download or its staging holds up none of the %s file's run",
    async (held, other) => {
      // Stopped while its file downloads.
      const downloading = signal();
      const finishDownload = signal();
      const heldFile = fake.fileUri(held === "art" ? "art_tags" : "oracle_tags");
      const slowFile = clientFor({
        ...fake,
        fetch: async (input, init) => {
          if (String(input) === heldFile) {
            downloading.resolve();
            await finishDownload.promise;
          }
          return fake.fetch(input, init);
        },
      });
      const heldRun = importTagFile({ kind: held, db: connectForImport(), client: slowFile });
      await downloading.promise;
      try {
        expect(await finished(importKind(other))).toMatchObject({ status: "succeeded" });
      } finally {
        finishDownload.resolve();
      }
      expect(await finished(heldRun)).toMatchObject({ status: "succeeded" });

      // Stopped while staging its file, loading both again from nothing stored.
      await resetTags(observer);
      const staging = stopsInStaging();
      const stagedRun = importKind(held, staging.handle);
      await staging.stopped;
      try {
        expect(await finished(importKind(other))).toMatchObject({ status: "succeeded" });
      } finally {
        staging.resume();
      }
      expect(await finished(stagedRun)).toMatchObject({ status: "succeeded" });
    },
    30_000,
  );
});
