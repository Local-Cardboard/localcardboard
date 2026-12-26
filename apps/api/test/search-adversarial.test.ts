import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { Db } from "@/db/query";
import { readsBefore } from "@/db/query";
import { tag, tagging } from "@/db/schema";
import { prepareSqlSearch, search } from "@/db/search/engine";
import { cardNames, database, find, names, searchData } from "./search-data";
import {
  loadPrintings,
  rulesTypeLines,
  searchLines,
  statManaRuleLines,
  textLines,
  typeCatalogLines,
  typeWordLines,
} from "./search-fixtures";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";

const dialect = new PgDialect();

searchData({
  printings: [
    ...searchLines,
    ...textLines,
    ...typeWordLines,
    ...typeCatalogLines,
    ...rulesTypeLines,
  ],
  control: "Sprouting Thrinax",
});

describe("collapsed OR-groups of positive known t: types", () => {
  it("matches 50-OR known types with zero diffs against single-type union, including urza, snow, time lord, and rules-text types", async () => {
    const snowGolem = statManaRuleLines.find((line) => line.includes('"name": "Icehide Golem"'))!;
    const timeLord = syntheticPrinting(950, {
      name: "The Tenth Doctor",
      oracle_id: syntheticId(951),
      type_line: "Legendary Creature — Time Lord Doctor",
    });
    await loadPrintings(database, [snowGolem, timeLord]);
    await database.rows(
      sql`INSERT INTO card_type (catalog, type) VALUES ('creature-types', 'Time Lord') ON CONFLICT DO NOTHING`,
    );

    const fiftyTypes = [
      "goblin",
      "elf",
      "zombie",
      "human",
      "wizard",
      "warrior",
      "soldier",
      "knight",
      "cleric",
      "rogue",
      "dragon",
      "angel",
      "demon",
      "vampire",
      "spirit",
      "elemental",
      "beast",
      "bird",
      "cat",
      "dog",
      "merfolk",
      "sliver",
      "phyrexian",
      "eldrazi",
      "shaman",
      "druid",
      "monk",
      "assassin",
      "pirate",
      "dwarf",
      "giant",
      "troll",
      "ooze",
      "insect",
      "lizard",
      "bat",
      "mount",
      "urza",
      "snow",
      '"time lord"',
      "power-plant",
      "bolas",
      "plant",
      "stone",
      "town",
      "trap",
      "siege",
      "artifact",
      "LEGENDARY",
      "instant",
    ];
    expect(fiftyTypes).toHaveLength(50);
    for (const raw of fiftyTypes) {
      const clean = raw.replaceAll('"', "").toLowerCase();
      await database.rows(
        sql`INSERT INTO card_type (catalog, type) VALUES ('test-types', ${clean}) ON CONFLICT DO NOTHING`,
      );
    }

    const expected = new Set<string>();
    for (const type of fiftyTypes) {
      for (const name of await names(`t:${type} include:extras`)) expected.add(name);
    }
    const typeOrTerms = fiftyTypes.map((type) => `t:${type}`).join(" or ");
    const query = `${typeOrTerms} include:extras`;
    const collapsed = await names(query);
    expect(collapsed.toSorted()).toEqual([...expected].toSorted());
    // Spot-check tricky types inside the 50-OR group:
    expect(collapsed).toContain("Urza's Mine"); // urza alias
    expect(collapsed).toContain("Urza's Power Plant"); // urza + power-plant
    expect(collapsed).toContain("Icehide Golem"); // snow supertype
    expect(collapsed).toContain("The Tenth Doctor"); // multi-word Time Lord
    expect(collapsed).toContain("Tajuru Paragon"); // rules-text given type (rogue/cleric/warrior/wizard)
    expect(collapsed).toContain("Burakos, Party Leader"); // rules-text given type
    expect(collapsed).not.toContain("Pools of Becoming"); // t:bolas must not match Bolas's
    // Punctuated type lines must not match whole-type alternations.
    expect(await names("t:human or t:bolas or t:plant include:extras")).not.toContain(
      "The Good Time Sleuth",
    );

    // Negated OR group preserves exact complement semantics.
    const negatedExpected = new Set(await names("-zzzzq include:extras"));
    for (const name of expected) negatedExpected.delete(name);
    const negated = await names(`-(${typeOrTerms}) include:extras`);
    expect(negated.toSorted()).toEqual([...negatedExpected].toSorted());

    // Mixed OR group: known types + unknown substring + regex + negated type.
    const mixed = await names("t:lizard or t:ephil or t:/^instant$/ or -t:creature include:extras");
    const mixedExpected = new Set<string>();
    for (const part of ["t:lizard", "t:ephil", "t:/^instant$/", "-t:creature"]) {
      for (const name of await names(`${part} include:extras`)) mixedExpected.add(name);
    }
    expect(mixed.toSorted()).toEqual([...mixedExpected].toSorted());

    // Verify collapsed SQL emits a single type_line regex instead of 50.
    const read = readsBefore(database.db, performance.now() + 10_000);
    const prepared = await prepareSqlSearch(read, query, { hiddenTags: [] });
    if (!prepared.ok) throw new Error(prepared.message);
    const rendered = dialect.sqlToQuery(prepared.printing).sql;
    expect(rendered.match(/type_line" ~\* /g)).toHaveLength(1);
    expect(rendered).not.toContain("card_type");
  });
});

describe("deduplicated checks and predicates", () => {
  it("runs each distinct check once in markIgnoredTerms and emits every warning span", async () => {
    const signet = JSON.parse(
      searchLines.find((line) => line.includes('"name": "Azorius Signet"'))!,
    ) as { oracle_id: string };
    const bolt = searchLines
      .map((line) => JSON.parse(line) as { name: string; illustration_id: string })
      .find((card) => card.name === "Lightning Bolt")!;
    const rampId = syntheticId(960);
    const swordId = syntheticId(961);
    await database.db.insert(tag).values([
      {
        id: rampId,
        kind: "function",
        slug: "ramp",
        label: "ramp",
        aliases: [],
        parentIds: [],
        childIds: [],
      },
      {
        id: swordId,
        kind: "art",
        slug: "sword",
        label: "sword",
        aliases: [],
        parentIds: [],
        childIds: [],
      },
    ]);
    await database.db.insert(tagging).values([
      { tagId: rampId, oracleId: signet.oracle_id, illustrationId: null },
      { tagId: swordId, oracleId: null, illustrationId: bolt.illustration_id },
    ]);

    const countQueries = async (text: string) => {
      let checks = 0;
      const counting = (target: Db): Db =>
        new Proxy(target, {
          get(from, key) {
            const value: unknown = Reflect.get(from, key, from);
            if (key === "execute") {
              return (statement: SQL) => {
                const queryText = dialect.sqlToQuery(statement).sql;
                if (!queryText.includes("set_config")) checks++;
                return from.execute(statement);
              };
            }
            if (key === "transaction") {
              return (work: (tx: Db) => Promise<unknown>, config?: never) =>
                from.transaction((tx) => work(counting(tx as unknown as Db)), config);
            }
            return typeof value === "function" ? value.bind(from) : value;
          },
        });
      const read = readsBefore(counting(database.db), performance.now() + 10_000);
      const prepared = await prepareSqlSearch(read, text, { hiddenTags: [] });
      return { checks, prepared };
    };

    // 25 identical known function tags: 1 DB check and 1 SQL subquery in the compiled predicate.
    const repeatedOtag = Array(25).fill("otag:ramp").join(" ");
    const otagRun = await countQueries(repeatedOtag);
    expect(otagRun.checks).toBe(1);
    if (!otagRun.prepared.ok) throw new Error(otagRun.prepared.message);
    const otagSql = dialect.sqlToQuery(otagRun.prepared.printing).sql;
    expect(otagSql.match(/WITH RECURSIVE searched_tag/g)).toHaveLength(1);
    expect(cardNames(await find(repeatedOtag))).toEqual(["Azorius Signet"]);

    // 25 identical known art tags: 1 DB check and 1 SQL subquery.
    const repeatedAtag = Array(25).fill("atag:sword").join(" ");
    const atagRun = await countQueries(repeatedAtag);
    expect(atagRun.checks).toBe(1);
    if (!atagRun.prepared.ok) throw new Error(atagRun.prepared.message);
    const atagSql = dialect.sqlToQuery(atagRun.prepared.printing).sql;
    expect(atagSql.match(/WITH RECURSIVE searched_tag/g)).toHaveLength(1);
    expect(cardNames(await find(repeatedAtag))).toEqual(["Lightning Bolt"]);

    // 10 identical unknown keywords: 1 DB check, but all 10 warnings keep their own spans.
    const unknownKeywords = Array(10).fill("kw:notakeyword").join(" ");
    const repeatedUnknown = `${unknownKeywords} t:lizard`;
    const unknownRun = await countQueries(repeatedUnknown);
    expect(unknownRun.checks).toBe(1);
    const res = await search(database.db, { text: repeatedUnknown, includeUnstocked: true });
    if (!res.ok) throw new Error(res.message);
    expect(res.warnings).toHaveLength(10);
    expect(new Set(res.warnings.map((w) => w.span.start)).size).toBe(10);
    expect(res.cards.map((c) => c.name)).toEqual(["Sprouting Thrinax"]);

    // 10 identical invalid regexes: 1 DB regex check, all 10 warnings preserved.
    const badRegexes = Array(10).fill("t:/(/").join(" ");
    const repeatedBadRegex = `${badRegexes} t:lizard`;
    const regexRun = await countQueries(repeatedBadRegex);
    expect(regexRun.checks).toBe(1);
    const regexRes = await search(database.db, { text: repeatedBadRegex, includeUnstocked: true });
    if (!regexRes.ok) throw new Error(regexRes.message);
    expect(regexRes.warnings).toHaveLength(10);
    expect(regexRes.cards.map((c) => c.name)).toEqual(["Sprouting Thrinax"]);
  });
});
