import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CardTally, processCardLine, readCards } from "@/lib/scryfall/cards";
import { fixtureLines, ids, line, PAPER_CARDS } from "./scryfall-fixtures";

function kept(id: string) {
  const result = processCardLine(line(id), 1);
  if (result.kind !== "card") throw new Error(`expected ${id} to be kept, got ${result.kind}`);
  return JSON.parse(result.card.json) as Record<string, unknown>;
}

describe("processCardLine", () => {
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
    const card = kept(ids.reversible);
    expect(card.layout).toBe("reversible_card");
    expect(card.oracle_id).toBeUndefined();
  });

  it("keeps a paper card without a TCGplayer ID, and says so", () => {
    const result = processCardLine(line(ids.noTcgplayer), 1);
    expect(result).toMatchObject({ kind: "card", hasTcgplayerId: false });
  });

  it("counts a printing with only an etched TCGplayer product ID as having one", () => {
    const etchedOnly = { ...JSON.parse(line(ids.etched)), tcgplayer_id: undefined };
    expect(processCardLine(JSON.stringify(etchedOnly), 1)).toMatchObject({
      kind: "card",
      hasTcgplayerId: true,
    });
  });

  it("skips digital-only cards and cards not available in paper", () => {
    expect(processCardLine(line(ids.digital), 1)).toEqual({ kind: "digital" });
    expect(processCardLine(line(ids.notInPaper), 1)).toEqual({ kind: "digital" });
  });

  it("drops prices and purchase links, and keeps everything else", () => {
    const original = JSON.parse(line(ids.bolt)) as Record<string, unknown>;
    expect(original.prices).toBeDefined();
    expect(original.purchase_uris).toBeDefined();
    const card = kept(ids.bolt);
    expect(card.prices).toBeUndefined();
    expect(card.purchase_uris).toBeUndefined();
    delete original.prices;
    delete original.purchase_uris;
    expect(card).toEqual(original);
  });

  it("names the field when a card's shape is wrong", () => {
    const card = JSON.parse(line(ids.bolt)) as Record<string, unknown>;
    delete card.collector_number;
    expect(processCardLine(JSON.stringify(card), 7)).toEqual({
      kind: "odd",
      odd: {
        line: 7,
        id: ids.bolt,
        problem: "collector_number: Invalid input: expected string, received undefined",
      },
    });

    const numbered = processCardLine(JSON.stringify({ ...card, collector_number: 149 }), 8);
    expect(numbered).toMatchObject({ kind: "odd", odd: { problem: /^collector_number: / } });

    const noOracle = { ...JSON.parse(line(ids.bolt)), oracle_id: undefined };
    expect(processCardLine(JSON.stringify(noOracle), 9)).toMatchObject({
      kind: "odd",
      odd: { problem: /^oracle_id: missing/ },
    });

    const reversible = JSON.parse(line(ids.reversible)) as { card_faces: { oracle_id: string }[] };
    reversible.card_faces[0]!.oracle_id = "not an id";
    expect(processCardLine(JSON.stringify(reversible), 11)).toMatchObject({
      kind: "odd",
      odd: { id: ids.reversible, problem: /^card_faces\.0\.oracle_id: / },
    });

    expect(processCardLine("{not json", 10)).toEqual({
      kind: "odd",
      odd: { line: 10, problem: "not valid JSON" },
    });
  });

  it("lets new, unknown fields through", () => {
    const card = { ...JSON.parse(line(ids.bolt)), brand_new_field: { anything: true } };
    const result = processCardLine(JSON.stringify(card), 1);
    expect(result.kind).toBe("card");
    if (result.kind === "card")
      expect(JSON.parse(result.card.json).brand_new_field).toEqual({ anything: true });
  });
});

describe("readCards", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "lcb-cards-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function read(lines: string[]) {
    const path = join(dir, `${Math.random()}.jsonl.gz`);
    await writeFile(path, gzipSync(lines.join("\n") + "\n"));
    const tally = new CardTally();
    const cards = [];
    for await (const card of readCards(path, tally)) cards.push(card);
    return { cards, tally };
  }

  it("streams the sample file and counts what it skipped", async () => {
    const { cards, tally } = await read(fixtureLines);
    expect(cards).toHaveLength(PAPER_CARDS);
    expect(tally.summary()).toEqual({
      lines: 18,
      kept: PAPER_CARDS,
      digitalSkipped: 2,
      withoutTcgplayerId: 2,
      oddRecords: [],
    });
  });

  it("skips and lists up to 10 odd records, and stops at 11", async () => {
    const bad = (n: number) => Array.from({ length: n }, () => '{"id": 1}');
    const ten = await read([...fixtureLines, ...bad(10)]);
    expect(ten.cards).toHaveLength(PAPER_CARDS);
    expect(ten.tally.oddRecords).toHaveLength(10);
    await expect(read([...fixtureLines, ...bad(11)])).rejects.toThrow(
      /more than 10 odd records, so the format may have changed/,
    );
  });
});
