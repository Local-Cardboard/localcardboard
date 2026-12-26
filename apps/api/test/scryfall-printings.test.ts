import { mkdtemp, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PrintingTally,
  processPrintingLine,
  readPrintings,
  type SetCodes,
} from "@/lib/scryfall/printings";
import { fastValidatePrinting, printingShape } from "@/lib/scryfall/shapes";
import {
  fixtureLines,
  ids,
  line,
  PAPER_PRINTINGS,
  syntheticId,
  syntheticPrinting,
} from "./scryfall-fixtures";

function kept(id: string) {
  const result = processPrintingLine(line(id), 1);
  if (result.kind !== "printing") throw new Error(`expected ${id} to be kept, got ${result.kind}`);
  return JSON.parse(result.printing.json) as Record<string, unknown>;
}

// Faces for a hand-made card, each with the name every face has.
function faces(...changes: Record<string, unknown>[]) {
  return changes.map((face, index) => ({ name: `Face ${index + 1}`, ...face }));
}

describe("processPrintingLine", () => {
  // The problem the shape check finds in a printing, or "printing" when it keeps it.
  const oddPrinting = (printing: Record<string, unknown>) => {
    const result = processPrintingLine(JSON.stringify(printing), 1);
    return result.kind === "odd" ? result.odd.problem : result.kind;
  };
  // The same for a fixture printing (Lightning Bolt unless named) with fields changed.
  const odd = (changes: Record<string, unknown>, id: string = ids.bolt) =>
    oddPrinting({ ...JSON.parse(line(id)), ...changes });

  it("keeps every awkward paper layout as it is", () => {
    expect(kept(ids.split)).toMatchObject({ name: "Fire // Ice", layout: "split" });
    expect(kept(ids.transform)).toMatchObject({ layout: "transform" });
    expect(kept(ids.transform).card_faces).toHaveLength(2);
    expect(kept(ids.token)).toMatchObject({ layout: "token", set: "tm21" });
    expect(kept(ids.japaneseOnly)).toMatchObject({ lang: "ja", set: "bchr" });
    expect(kept(ids.etched)).toMatchObject({
      finishes: ["nonfoil", "foil", "etched"],
      tcgplayer_id: 235270,
      tcgplayer_etched_id: 235269,
    });
  });

  it("accepts a reversible card without a top-level oracle_id", () => {
    const printing = kept(ids.reversible);
    expect(printing.layout).toBe("reversible_card");
    expect(printing.oracle_id).toBeUndefined();
  });

  it("keeps a paper printing without a TCGplayer product ID, and says so", () => {
    const result = processPrintingLine(line(ids.noTcgplayer), 1);
    expect(result).toMatchObject({ kind: "printing", hasTcgplayerProductId: false });
  });

  it("counts a printing with only an etched TCGplayer product ID as having one", () => {
    const etchedOnly = { ...JSON.parse(line(ids.etched)), tcgplayer_id: undefined };
    expect(processPrintingLine(JSON.stringify(etchedOnly), 1)).toMatchObject({
      kind: "printing",
      hasTcgplayerProductId: true,
    });
  });

  it("skips digital-only printings and printings not available in paper, keeping their keywords and what the print counts read", () => {
    // Kemba's Outfitter yone 2, on Arena alone; Saru, Unthreatened trk 212, a preview
    // no game lists yet.
    expect(processPrintingLine(line(ids.digital), 1)).toEqual({
      kind: "digital",
      keywords: [],
      printing: {
        id: ids.digital,
        oracleId: "cbf8d277-35b7-4047-b17e-677a73c874f2",
        set: "yone",
        setId: "d34ef41f-624e-4bf2-9cec-7a7325e474c5",
        variation: false,
      },
    });
    expect(processPrintingLine(line(ids.notInPaper), 1)).toEqual({
      kind: "digital",
      keywords: ["Flash"],
      printing: {
        id: ids.notInPaper,
        oracleId: "b6a21e53-6f62-4874-b9cc-84ae177a0da6",
        set: "trk",
        setId: "b47039dc-da5a-448c-8feb-e77d458108a6",
        variation: false,
      },
    });
    // A variation says so (Grafted Identity mid 57†, on Arena alone).
    const variation = { ...JSON.parse(line(ids.digital)), variation: true };
    expect(processPrintingLine(JSON.stringify(variation), 1)).toMatchObject({
      printing: { variation: true },
    });
  });

  it("gives a reversible card's printing that no game lists yet the oracle ID its sides share", () => {
    const { card_faces, ...reversible } = JSON.parse(line(ids.reversible)) as {
      card_faces: { oracle_id: string }[];
    };
    const [front, back] = card_faces as [{ oracle_id: string }, { oracle_id: string }];
    const oracleIdOf = (...faces: object[]) => {
      const unlisted = JSON.stringify({ ...reversible, card_faces: faces, games: [] });
      const result = processPrintingLine(unlisted, 1);
      return result.kind === "digital" ? result.printing.oracleId : result.kind;
    };
    expect(oracleIdOf(front, back)).toBe(front.oracle_id);
    const capitals = { ...back, oracle_id: back.oracle_id.toUpperCase() };
    expect(oracleIdOf(front, capitals)).toBe(front.oracle_id);
    expect(oracleIdOf(front, { ...back, oracle_id: syntheticId(1) })).toBeNull();
  });

  it("drops prices and purchase links, and keeps everything else", () => {
    const original = JSON.parse(line(ids.bolt)) as Record<string, unknown>;
    expect(original.prices).toBeDefined();
    expect(original.purchase_uris).toBeDefined();
    const printing = kept(ids.bolt);
    expect(printing.prices).toBeUndefined();
    expect(printing.purchase_uris).toBeUndefined();
    delete original.prices;
    delete original.purchase_uris;
    expect(printing).toEqual(original);
  });

  it("names the field when a printing's shape is wrong", () => {
    const printing = JSON.parse(line(ids.bolt)) as Record<string, unknown>;
    delete printing.collector_number;
    expect(processPrintingLine(JSON.stringify(printing), 7)).toEqual({
      kind: "odd",
      odd: {
        line: 7,
        id: ids.bolt,
        problem: "collector_number: Invalid input: expected string, received undefined",
      },
    });

    const numbered = processPrintingLine(JSON.stringify({ ...printing, collector_number: 149 }), 8);
    expect(numbered).toMatchObject({ kind: "odd", odd: { problem: /^collector_number: / } });

    // The content-warning lookup column reads it as true or false.
    const warned = { ...JSON.parse(line(ids.bolt)), content_warning: "maybe" };
    expect(processPrintingLine(JSON.stringify(warned), 12)).toMatchObject({
      kind: "odd",
      odd: { problem: /^content_warning: / },
    });

    const noOracle = { ...JSON.parse(line(ids.bolt)), oracle_id: undefined };
    expect(processPrintingLine(JSON.stringify(noOracle), 9)).toMatchObject({
      kind: "odd",
      odd: { problem: /^oracle_id: missing/ },
    });

    const reversible = JSON.parse(line(ids.reversible)) as { card_faces: { oracle_id: string }[] };
    reversible.card_faces[0]!.oracle_id = "not an id";
    expect(processPrintingLine(JSON.stringify(reversible), 11)).toMatchObject({
      kind: "odd",
      odd: { id: ids.reversible, problem: /^card_faces\.0\.oracle_id: / },
    });

    expect(processPrintingLine("{not json", 10)).toEqual({
      kind: "odd",
      odd: { line: 10, problem: "not valid JSON" },
    });
  });

  it("turns away colours, mana values, stats, type lines and rules text the lookup columns can't read", () => {
    expect(odd({ colors: ["X"] })).toMatch(/^colors\.0: /);
    expect(odd({ produced_mana: ["X"] })).toMatch(/^produced_mana\.0: /);
    expect(odd({ produced_mana: ["T"] })).toBe("printing");
    expect(odd({ colors: null }, ids.transform)).toMatch(/^colors: /);
    expect(odd({ colors: undefined })).toMatch(/^colors: missing/);
    expect(odd({}, ids.transform)).toBe("printing");
    const transform = JSON.parse(line(ids.transform)) as { card_faces: { colors?: string[] }[] };
    delete transform.card_faces[1]!.colors;
    expect(odd(transform, ids.transform)).toMatch(/^colors: missing/);

    expect(odd({ cmc: undefined })).toMatch(/^cmc: missing/);
    expect(odd({ cmc: null }, ids.reversible)).toMatch(/^cmc: /);
    expect(odd({}, ids.reversible)).toBe("printing");
    const reversible = JSON.parse(line(ids.reversible)) as { card_faces: { cmc?: number }[] };
    delete reversible.card_faces[1]!.cmc;
    expect(odd(reversible, ids.reversible)).toMatch(/^cmc: missing/);
    const fullTransform = JSON.parse(line(ids.transform)) as { card_faces: object[] };
    expect(
      odd({ card_faces: [...fullTransform.card_faces, ...faces({ power: "3" })] }, ids.transform),
    ).toMatch(/^card_faces: only the first two faces may have stats/);

    // The artist count column can't count a null list, and the rules text columns read
    // faces whenever the field is there, so each may be left out but not null. An
    // empty face list would leave no rules text, and is:ff can't read null promo types.
    expect(odd({ artist_ids: null })).toMatch(/^artist_ids: /);
    expect(odd({ artist_ids: undefined })).toBe("printing");
    expect(odd({ card_faces: null })).toMatch(/^card_faces: /);
    expect(odd({ card_faces: [] })).toMatch(/^card_faces: /);
    expect(odd({ promo_types: null })).toMatch(/^promo_types: /);
    expect(odd({ promo_types: undefined })).toBe("printing");

    expect(odd({ mana_cost: "{1}{R} // {1}{U}" })).toBe("printing");
    expect(odd({ mana_cost: "R" })).toMatch(/^mana_cost: /);
    expect(odd({ type_line: undefined })).toMatch(/^type_line: missing/);
    expect(odd({ oracle_text: undefined })).toMatch(/^oracle_text: missing/);
    expect(odd({ oracle_text: "" })).toBe("printing");

    const split = () =>
      JSON.parse(line(ids.split)) as { card_faces: Record<string, unknown>[] } & Record<
        string,
        unknown
      >;
    const sixFaces = split();
    sixFaces.card_faces = [...sixFaces.card_faces, ...sixFaces.card_faces, ...sixFaces.card_faces];
    expect(oddPrinting(sixFaces)).toMatch(/^card_faces: /);

    const repeatedFlavor = split();
    repeatedFlavor.card_faces[1]!.flavor_text = "Brr.";
    expect(oddPrinting({ ...repeatedFlavor, flavor_text: "Brr." })).toBe("printing");
    expect(oddPrinting({ ...repeatedFlavor, flavor_text: "Whoosh." })).toMatch(/^flavor_text: /);

    for (const keyword of ["Fly|ing", 'Say "hi"', "Back\\slash", "First\tstrike", "Fly\x1fing"]) {
      expect(odd({ keywords: [keyword] }), keyword).toMatch(/^keywords\.0: /);
    }
    // The exact names column parts a printing's names with U+001F.
    for (const field of ["name", "flavor_name"]) {
      const problem = `${field}: has U+001F`;
      expect(odd({ [field]: "Unit\x1fSeparator" })).toBe(problem);
      const [front, back] = split().card_faces;
      const card_faces = [{ ...front, [field]: "Unit\x1fSeparator" }, back];
      expect(oddPrinting({ ...split(), card_faces })).toBe(`card_faces.0.${problem}`);
    }
    expect(odd({ preview: { previewed_at: "0000-01-01" } })).toMatch(/^preview\.previewed_at: /);
  });

  it("lets new, unknown fields through", () => {
    const printing = { ...JSON.parse(line(ids.bolt)), brand_new_field: { anything: true } };
    const result = processPrintingLine(JSON.stringify(printing), 1);
    expect(result.kind).toBe("printing");
    if (result.kind === "printing")
      expect(JSON.parse(result.printing.json).brand_new_field).toEqual({ anything: true });
  });

  it("matches printingShape on every fixture printing and rejects every malformed edge case to Zod fallback", () => {
    for (const raw of fixtureLines) {
      const parsed = JSON.parse(raw) as unknown;
      const fast = fastValidatePrinting(parsed);
      const zod = printingShape.safeParse(parsed);
      expect(zod.success).toBe(true);
      expect(fast).toEqual(zod.success ? zod.data : undefined);
    }

    const bolt = () => JSON.parse(line(ids.bolt)) as Record<string, unknown>;
    const transform = () => JSON.parse(line(ids.transform)) as Record<string, unknown>;
    const reversible = () => JSON.parse(line(ids.reversible)) as Record<string, unknown>;

    const cases: Record<string, unknown>[] = [
      // Boundary valid cases
      { ...bolt(), released_at: "2024-02-29" },
      { ...bolt(), released_at: "2000-02-29" },
      { ...bolt(), tcgplayer_id: 2147483647, tcgplayer_etched_id: -2147483648 },
      { ...bolt(), mana_cost: "" },
      { ...bolt(), produced_mana: ["W", "U", "B", "R", "G", "C", "T"] },
      // Valid non-HTTPS URL falls back to Zod and still passes
      {
        ...bolt(),
        image_uris: {
          thumb: "http://cards.scryfall.io/thumb.webp",
          grid: "http://cards.scryfall.io/grid.webp",
          display: "http://cards.scryfall.io/display.webp",
        },
      },
      // Invalid dates & leap years
      { ...bolt(), released_at: "0000-01-01" },
      { ...bolt(), released_at: "2023-02-29" },
      { ...bolt(), released_at: "1900-02-29" },
      { ...bolt(), released_at: "2024-04-31" },
      { ...bolt(), preview: { previewed_at: "2023-02-29" } },
      // int32 and safe integer bounds
      { ...bolt(), tcgplayer_id: 2147483648 },
      { ...bolt(), tcgplayer_etched_id: -2147483649 },
      { ...bolt(), edhrec_rank: 1.5 },
      { ...bolt(), arena_id: Number.MAX_SAFE_INTEGER + 1 },
      { ...bolt(), multiverse_ids: [1.5] },
      // optional() vs nullish()
      { ...bolt(), artist_ids: null },
      { ...bolt(), promo_types: null },
      { ...bolt(), colors: null },
      { ...bolt(), cmc: null },
      { ...bolt(), card_faces: null },
      {
        ...transform(),
        card_faces: (transform().card_faces as Record<string, unknown>[]).map((f, i) =>
          i === 0 ? { ...f, layout: null } : f,
        ),
      },
      // Byte limits and disallowed characters
      { ...bolt(), name: "a".repeat(801) },
      { ...bolt(), name: "€".repeat(267) }, // 801 UTF-8 bytes
      { ...bolt(), set: "a".repeat(101) },
      { ...bolt(), type_line: "a".repeat(1001) },
      { ...bolt(), promo_types: ["a".repeat(800)] },
      { ...bolt(), keywords: ["a".repeat(201)] },
      { ...bolt(), flavor_name: "a\x1fb" },
      // Legalities, URLs, faces, refinements
      { ...bolt(), legalities: { modern: 123 } },
      {
        ...bolt(),
        image_uris: { thumb: "not-a-url", grid: "https://a.b/c", display: "https://a.b/d" },
      },
      { ...reversible(), card_faces: (reversible().card_faces as unknown[]).slice(0, 1) },
      JSON.parse(`{"__proto__":{"polluted":true},${line(ids.bolt).slice(1)}`) as Record<
        string,
        unknown
      >,
    ];

    for (const candidate of cases) {
      const fast = fastValidatePrinting(candidate);
      const zod = printingShape.safeParse(candidate);
      if (fast !== undefined) {
        expect(zod.success).toBe(true);
        expect(fast).toEqual(zod.success ? zod.data : undefined);
      } else if (zod.success) {
        // Fallback accepted a valid edge case (e.g. http:// URL or __proto__); processPrintingLine must still accept it.
        const res = processPrintingLine(JSON.stringify(candidate), 1);
        expect(res.kind).not.toBe("odd");
      }
    }
  });
});

describe("readPrintings", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "lcb-printings-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  // `waitMs` holds the reading back before the first printing is asked for, as COPY's
  // start does in the real run (Greptile on #188).
  async function read(lines: string[], waitMs = 0, setCodes?: SetCodes) {
    const path = join(dir, `${Math.random()}.jsonl.gz`);
    await writeFile(path, gzipSync(lines.join("\n") + "\n"));
    const tally = new PrintingTally();
    const printings = [];
    const reading = readPrintings(path, tally, setCodes);
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    for await (const printing of reading) printings.push(printing);
    return { printings, tally };
  }

  it("starts reading the file only once a printing is asked for, so none is lost", async () => {
    const { printings, tally } = await read(fixtureLines, 20);
    expect(printings).toHaveLength(PAPER_PRINTINGS);
    expect(tally.lines).toBe(18);
  });

  it("streams the sample file and counts what it skipped", async () => {
    const { printings, tally } = await read(fixtureLines);
    expect(printings).toHaveLength(PAPER_PRINTINGS);
    expect(tally.summary()).toEqual({
      lines: 18,
      kept: PAPER_PRINTINGS,
      repeated: 0,
      digitalSkipped: 2,
      withoutTcgplayerProductId: 2,
      oddRecords: [],
    });
    // kw: knows a held paper printing's keywords from its line, not its row.
    expect([...tally.paperKeywords].sort()).toEqual(["Flying", "Storm", "Transform", "Vigilance"]);
    expect([...tally.digitalKeywords]).toEqual(["Flash"]);
  });

  const changed = (id: string, changes: Record<string, unknown>) =>
    JSON.stringify({ ...(JSON.parse(line(id)) as object), ...changes });
  // A fixture printing's line with its keys written in the opposite order, its ID in
  // capitals and `changes` made: the same printing, stored the same, as jsonb keeps no
  // key order and Postgres reads a UUID in either case.
  const respelled = (id: string, changes: Record<string, unknown> = {}) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries({ ...JSON.parse(line(id)), id: id.toUpperCase(), ...changes }).reverse(),
      ),
    );
  // As when Scryfall renames a set while it writes the file.
  it("reads a printing listed with its set's old and new code once, with the set list's", async () => {
    const { set_id } = JSON.parse(line(ids.bolt)) as { set_id: string };
    const lines = [changed(ids.bolt, { set: "old" }), changed(ids.bolt, { set: "new" })];
    const { printings, tally } = await read(lines, 0, new Map([[set_id, "new"]]));
    expect(printings.map(({ json }) => (JSON.parse(json) as { set: string }).set)).toEqual(["new"]);
    expect(tally.summary()).toMatchObject({ kept: 1, repeated: 1, oddRecords: [] });
  });

  // What a reading gives the save and --check, line numbers aside: each line counted
  // once, and what an odd printing ID's lines would store left out.
  async function settled(order: string[]) {
    const { printings, tally } = await read(order);
    const { oddRecords, ...counts } = tally.summary();
    const oddIds = new Set(oddRecords.map((odd) => odd.id));
    expect(counts.lines).toBe(
      counts.kept + counts.digitalSkipped + counts.repeated + oddRecords.length,
    );
    return {
      counts,
      oddIds: oddRecords.map((odd) => odd.id ?? "").sort(),
      staged: printings
        .filter((printing) => !oddIds.has(printing.id))
        .map((printing) => ({ id: printing.id, data: JSON.parse(printing.json) as unknown })),
      digitalPrintings: tally.digitalPrintings,
      paperKeywords: [...tally.paperKeywords].sort(),
      digitalKeywords: [...tally.digitalKeywords].sort(),
      setCodes: [...tally.setCodes].sort(),
    };
  }

  function readsAlikeInBothOrders(
    name: string,
    lines: string[],
    expected: Awaited<ReturnType<typeof settled>>,
  ) {
    it(name, async () => {
      expect(await settled(lines)).toEqual(expected);
      expect(await settled([...lines].reverse())).toEqual(expected);
    });
  }

  readsAlikeInBothOrders(
    "reads the lines of a repeated printing ID the same in forward and reverse order",
    [
      line(ids.bolt),
      // Prices aren't stored, so this line stores what the one before does.
      changed(ids.bolt, { prices: { usd: "1.00" } }),
      line(ids.split),
      // The same ID as a digital-only printing.
      changed(ids.split, { digital: true }),
      changed(ids.transform, { collector_number: 1 }),
      line(ids.transform),
    ],
    {
      counts: { lines: 6, kept: 1, repeated: 2, digitalSkipped: 0, withoutTcgplayerProductId: 0 },
      oddIds: [ids.split, ids.transform, ids.transform].sort(),
      staged: [{ id: ids.bolt, data: kept(ids.bolt) }],
      digitalPrintings: [],
      paperKeywords: [],
      digitalKeywords: [],
      setCodes: ["m11"],
    },
  );

  readsAlikeInBothOrders(
    "reads one printing ID in either letter case, with its keys in any order, as one",
    [
      line(ids.bolt),
      respelled(ids.bolt, { prices: { usd: "9.99" } }),
      line(ids.digital),
      respelled(ids.digital, { set_id: "D34EF41F-624E-4BF2-9CEC-7A7325E474C5" }),
      // A digital-only printing and a paper one with an ID never stored.
      syntheticPrinting(1, { digital: true, keywords: ["Unseen"], set: "unlisted" }),
      syntheticPrinting(1, { id: syntheticId(1).toUpperCase() }),
    ],
    {
      counts: { lines: 6, kept: 1, repeated: 3, digitalSkipped: 1, withoutTcgplayerProductId: 0 },
      oddIds: [syntheticId(1)],
      staged: [{ id: ids.bolt, data: kept(ids.bolt) }],
      digitalPrintings: [
        {
          id: ids.digital,
          oracleId: "cbf8d277-35b7-4047-b17e-677a73c874f2",
          set: "yone",
          setId: "d34ef41f-624e-4bf2-9cec-7a7325e474c5",
          variation: false,
        },
      ],
      paperKeywords: [],
      digitalKeywords: [],
      setCodes: ["m11"],
    },
  );

  readsAlikeInBothOrders(
    "counts nothing from the lines of a printing ID that turns odd, however many it has",
    [
      line(ids.transform),
      respelled(ids.transform),
      changed(ids.transform, { keywords: ["Phantom"], set: "unlisted" }),
      line(ids.notInPaper),
      respelled(ids.notInPaper, { variation: true }),
      changed(ids.notInPaper, { keywords: ["Flash", "Phantom"] }),
    ],
    {
      counts: { lines: 6, kept: 0, repeated: 4, digitalSkipped: 0, withoutTcgplayerProductId: 0 },
      oddIds: [ids.notInPaper, ids.transform].sort(),
      staged: [],
      digitalPrintings: [],
      paperKeywords: [],
      digitalKeywords: [],
      setCodes: [],
    },
  );

  // A digital-only printing's keywords are what it stores for kw:, a set of them.
  it("reads a digital-only printing's lines as one when they list its keywords in another order", async () => {
    const keywords = (list: string[]) => changed(ids.notInPaper, { keywords: list });
    const same = await settled([keywords(["Flash", "Ward"]), keywords(["Ward", "Flash", "Ward"])]);
    expect(same).toMatchObject({
      counts: { kept: 0, repeated: 1, digitalSkipped: 1 },
      oddIds: [],
      paperKeywords: [],
      digitalKeywords: ["Flash", "Ward"],
    });
    const other = await settled([keywords(["Flash", "Ward"]), keywords(["Flash"])]);
    expect(other).toMatchObject({ oddIds: [ids.notInPaper], digitalKeywords: [] });
  });

  // The file deleted or cut short once its first reading is done, before the reading again
  // that a repeated printing ID asks for. With no ID repeated it isn't read again.
  it.each([
    ["deleted", (path: string) => rm(path), /^ENOENT: no such file or directory, open /],
    [
      "cut short",
      async (path: string) => truncate(path, Math.floor((await stat(path)).size / 2)),
      /^unexpected end of file$/,
    ],
  ] as const)(
    "fails the reading when the file is %s before it is read again, and reads it once with no repeated ID",
    async (_, damage, error) => {
      async function readDamaged(lines: string[]) {
        const path = join(dir, `${Math.random()}.jsonl.gz`);
        await writeFile(path, gzipSync(lines.join("\n") + "\n"));
        const reading = readPrintings(path, new PrintingTally());
        const last = JSON.parse(lines.at(-1)!).id as string;
        for await (const printing of reading) if (printing.id === last) await damage(path);
      }
      const unique = [syntheticPrinting(1), line(ids.bolt)];
      await expect(readDamaged(unique)).resolves.toBeUndefined();
      const repeated = [syntheticPrinting(1), syntheticPrinting(1), line(ids.bolt)];
      await expect(readDamaged(repeated)).rejects.toThrow(error);
    },
  );

  it("skips and lists up to 10 odd records, and stops at 11", async () => {
    const bad = (n: number) => Array.from({ length: n }, () => '{"id": 1}');
    const ten = await read([...fixtureLines, ...bad(10)]);
    expect(ten.printings).toHaveLength(PAPER_PRINTINGS);
    expect(ten.tally.oddRecords).toHaveLength(10);
    await expect(read([...fixtureLines, ...bad(11)])).rejects.toThrow(
      /more than 10 odd records, so the format may have changed/,
    );
  });
});
