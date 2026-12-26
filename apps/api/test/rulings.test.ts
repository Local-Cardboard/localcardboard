import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { cardRulings, searchPublication } from "@/db/schema";
import { createHttpClient } from "@/lib/http-client";
import { importRulings } from "@/lib/scryfall/rulings";
import type { CardFound } from "@localcardboard/contracts";
import { inContract } from "./contract-check";
import { resetScryfall } from "./db";
import { dayAfter, withTestDatabase } from "./import-helpers";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { loadPrintings } from "./search-fixtures";

const database = withTestDatabase(resetScryfall);

const FILE = "https://data.scryfall.io/rulings/rulings.jsonl.gz";
const BOLT = "4457ed35-7c10-48c8-9776-456485fdf070";
const PLAIN = syntheticId(900);

// Made-up rulings in the shape of Scryfall's file.
const line = (oracleId: string, published_at: string, comment: string, source = "wotc") =>
  JSON.stringify({ object: "ruling", oracle_id: oracleId, source, published_at, comment });
const others = (count: number) =>
  Array.from({ length: count }, (_, i) => line(syntheticId(1000 + i), "2020-01-01", `Other ${i}.`));

function fakeRulings(lines: string[]) {
  const state = { lines, updatedAt: "2026-10-28T21:00:39.000+00:00" };
  const requests: string[] = [];
  const file = () => gzipSync(state.lines.join("\n") + "\n");
  const fetch = async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    if (url === FILE) return new Response(file());
    if (url !== "https://api.scryfall.com/bulk-data/rulings") {
      return new Response("not found", { status: 404 });
    }
    return Response.json({
      object: "bulk_data",
      type: "rulings",
      updated_at: state.updatedAt,
      jsonl_download_uri: FILE,
      compressed_size: file().length,
    });
  };
  const client = createHttpClient({ fetch, sleep: async () => {} });
  const load = (flags = {}) => importRulings({ db: database.db, client, ...flags });
  const nextDay = (next: string[]) => {
    state.lines = next;
    state.updatedAt = dayAfter(state.updatedAt);
  };
  return { requests, load, nextDay };
}

async function rulingsOf(cardKey: string) {
  const request = new Request(`http://localhost/api/cards/${cardKey}`);
  const { response } = await answerCard(database.db, request, { cardKey });
  const body = inContract("GET /api/cards/{cardKey}", 200, await response.json()) as CardFound;
  return body.rulings;
}

describe("rulings", () => {
  it("shows a card's rulings oldest first, and follows the next file", async () => {
    await loadPrintings(database, [
      syntheticPrinting(1),
      syntheticPrinting(2, { name: "Plain Card", oracle_id: PLAIN }),
    ]);
    expect(await rulingsOf(BOLT)).toEqual([]);

    const lines = [
      line(BOLT, "2024-02-02", "Newest, first of two."),
      line(BOLT, "2024-02-02", "Newest, second of two.", "scryfall"),
      line(BOLT, "2004-10-04", "Oldest, with {R}, a\ttab and 絶対."),
      ...others(60),
    ];
    const { requests, load, nextDay } = fakeRulings(lines);
    expect(await load()).toMatchObject({
      status: "succeeded",
      counts: { rulings: 63, cards: 61, cardsAdded: 61, cardsRemoved: 0, oddRecords: [] },
    });
    expect(await rulingsOf(BOLT)).toEqual([
      { publishedAt: "2004-10-04", source: "wotc", text: "Oldest, with {R}, a\ttab and 絶対." },
      { publishedAt: "2024-02-02", source: "wotc", text: "Newest, first of two." },
      { publishedAt: "2024-02-02", source: "scryfall", text: "Newest, second of two." },
    ]);
    expect(await rulingsOf(PLAIN)).toEqual([]);

    requests.length = 0;
    expect((await load()).status).toBe("unchanged");
    expect(requests).toHaveLength(1);

    nextDay([line(BOLT, "2025-01-01", "Reworded."), ...lines.slice(3, -1), lines[0]!]);
    expect(await load()).toMatchObject({
      counts: { cardsAdded: 0, cardsChanged: 1, cardsRemoved: 1 },
    });
    expect((await rulingsOf(BOLT)).map((ruling) => ruling.text)).toEqual([
      "Newest, first of two.",
      "Reworded.",
    ]);
    expect(await database.db.select().from(searchPublication)).toEqual([]);
  });

  it("lists a ruling once when the file repeats its line", async () => {
    await loadPrintings(database, [syntheticPrinting(1)]);
    const [first, second] = ["2024-01-01", "2024-01-02"].map((day) =>
      line(BOLT, day, `On ${day}.`),
    );
    const { load } = fakeRulings([first!, second!, first!, ...others(3)]);
    expect(await load()).toMatchObject({ status: "succeeded", counts: { cards: 4 } });
    expect((await rulingsOf(BOLT)).map(({ text }) => text)).toEqual([
      "On 2024-01-01.",
      "On 2024-01-02.",
    ]);
  });

  it("doesn't count a repeated line as the ruling a file lost", async () => {
    const both = others(20).flatMap((one) => [one, one.replace("Other", "Another")]);
    const { load, nextDay } = fakeRulings(both);
    await load();
    nextDay(others(20).flatMap((one) => [one, one]));
    expect(await load()).toMatchObject({
      status: "failed",
      error: expect.stringContaining("20 of 40 rulings (50.0%) would go"),
    });
  });

  it("loads a file over rulings an older import stored twice", async () => {
    const { load, nextDay } = fakeRulings(others(20));
    await load();
    await database.rows(sql`UPDATE card_rulings SET rulings = rulings || rulings`);
    nextDay(others(20));
    expect(await load()).toMatchObject({ status: "succeeded", counts: { cardsChanged: 20 } });
  });

  it("counts staged rulings accurately when legacy duplicates meet an odd line", async () => {
    const { load, nextDay } = fakeRulings([line(BOLT, "2024-01-01", "Bolt."), ...others(20)]);
    await load();
    await database.rows(sql`UPDATE card_rulings SET rulings = rulings || rulings`);
    // BOLT has an odd line so it keeps its stored (duplicated) row in scryfall_ruling_staged,
    // while the other 20 cards come deduplicated from the file.
    nextDay([line(BOLT, "someday", "Bad date."), ...others(20)]);
    expect(await load()).toMatchObject({
      status: "succeeded",
      counts: { cards: 21, cardsChanged: 20, oddRecords: [{ id: BOLT }] },
    });
  });

  it("reads a ruling that holds a line or paragraph separator as it is", async () => {
    await loadPrintings(database, [syntheticPrinting(1)]);
    const text = "One.\u2028Two.\u2029Three.";
    const { load } = fakeRulings([line(BOLT, "2024-01-01", text), ...others(3)]);
    expect(await load()).toMatchObject({ counts: { rulings: 4, oddRecords: [] } });
    expect((await rulingsOf(BOLT)).map((ruling) => ruling.text)).toEqual([text]);
  });

  it("keeps what it has when a file loses too many rulings, unless told to go on", async () => {
    const both = others(20).flatMap((one) => [one, one.replace("Other", "Another")]);
    const { load, nextDay } = fakeRulings(both);
    await load();
    // Every card keeps one of its two rulings, so only the count of rulings gives it away.
    nextDay(others(20));
    expect(await load()).toMatchObject({
      status: "failed",
      error: expect.stringContaining("20 of 40 rulings (50.0%) would go"),
    });
    const stored = () => database.db.select({ rulings: cardRulings.rulings }).from(cardRulings);
    expect((await stored()).every(({ rulings }) => rulings.length === 2)).toBe(true);
    expect(await load({ allowMissing: true })).toMatchObject({ status: "succeeded" });
    expect((await stored()).every(({ rulings }) => rulings.length === 1)).toBe(true);
  });

  it("keeps a card's whole list when one of its lines is odd, and follows the file for the rest", async () => {
    const [half, orphan] = [syntheticId(901), syntheticId(902)];
    const stored = async () => {
      const cards = await database.db.select().from(cardRulings);
      const texts = cards.map(({ oracleId, rulings }) => [
        oracleId,
        rulings.map(({ text }) => text),
      ]);
      return Object.fromEntries(texts) as Record<string, string[]>;
    };
    const { load, nextDay } = fakeRulings([
      ...[line(BOLT, "2024-01-01", "One."), line(BOLT, "2024-01-02", "Two.")],
      ...[line(PLAIN, "2024-01-01", "Plain one."), line(PLAIN, "2024-01-02", "Plain two.")],
      line(orphan, "2024-01-01", "Orphan."),
      ...others(60),
    ]);
    await load();
    const before = await stored();

    // Half has no rulings yet, and Orphan's one line no longer says whose it is.
    const orphans = line(orphan, "2024-01-01", "Orphan.").replace(orphan, "?");
    nextDay([
      ...[line(BOLT, "2024-01-01", "One.", "judge"), line(BOLT, "2024-01-03", "Three.")],
      line(PLAIN, "2024-01-02", "Plain two."),
      ...[line(half, "someday", "Half one."), line(half, "2024-01-02", "Half two.")],
      orphans,
      ...others(60),
    ]);
    expect(await load()).toMatchObject({
      status: "succeeded",
      counts: {
        oddRecords: [{ id: BOLT }, { id: half }, { problem: expect.stringContaining("oracle_id") }],
        ...{ cardsAdded: 0, cardsChanged: 1, cardsRemoved: 1 },
      },
    });
    const { [orphan]: _, ...rest } = before;
    expect(await stored()).toEqual({ ...rest, [PLAIN]: ["Plain two."] });

    nextDay([
      line(BOLT, "2024-01-03", "Three."),
      line(PLAIN, "2024-01-02", "Plain two."),
      ...[line(half, "2024-01-01", "Half one."), line(half, "2024-01-02", "Half two.")],
      ...others(60),
    ]);
    expect(await load()).toMatchObject({ counts: { cardsAdded: 1, cardsChanged: 1 } });
    expect(await stored()).toMatchObject({
      [BOLT]: ["Three."],
      [half]: ["Half one.", "Half two."],
    });
  });

  it("skips and reports odd lines, and refuses a file in another format", async () => {
    const odd = [
      line(BOLT, "someday", "No date."),
      line(BOLT, "2024-01-01", "From elsewhere.", "judge"),
      line(BOLT, "2024-01-01", "Half a pair \ud83c."),
      "{",
      line(BOLT, "2023-02-29", "Not a leap year."),
      line(BOLT, "1900-02-29", "Century non-leap year."),
      line(BOLT, "2024-04-31", "April has 30 days."),
      line(BOLT, "2024-01-01", "Contains a \0 NUL byte."),
    ];
    const valid = [
      line(PLAIN, "2024-02-29", 'Quotes "here", slash \\ and newline\nplus \u{1d7d9}.'),
      line(PLAIN, "2000-02-29", "Century leap year."),
    ];
    const { load, nextDay } = fakeRulings([...odd, ...valid]);
    const { status, counts } = await load();
    expect(status).toBe("succeeded");
    expect(counts).toMatchObject({
      rulings: 2,
      oddRecords: [
        { line: 1, id: BOLT, problem: expect.stringContaining("published_at") },
        { line: 2, id: BOLT, problem: expect.stringContaining("source") },
        { line: 3, id: BOLT, problem: expect.stringContaining("can't store") },
        { line: 4, problem: "not valid JSON" },
        { line: 5, id: BOLT, problem: expect.stringContaining("published_at") },
        { line: 6, id: BOLT, problem: expect.stringContaining("published_at") },
        { line: 7, id: BOLT, problem: expect.stringContaining("published_at") },
        { line: 8, id: BOLT, problem: expect.stringContaining("can't store") },
      ],
    });
    await loadPrintings(database, [syntheticPrinting(2, { name: "Plain Card", oracle_id: PLAIN })]);
    expect(await rulingsOf(PLAIN)).toEqual([
      { publishedAt: "2000-02-29", source: "wotc", text: "Century leap year." },
      {
        publishedAt: "2024-02-29",
        source: "wotc",
        text: 'Quotes "here", slash \\ and newline\nplus \u{1d7d9}.',
      },
    ]);
    nextDay([`[${line(BOLT, "2024-01-01", "Fine.")}]`]);
    expect(await load()).toMatchObject({
      status: "failed",
      error: expect.stringContaining("is a JSON array"),
    });
    nextDay([""]);
    expect(await load()).toMatchObject({
      status: "failed",
      error: expect.stringContaining("holds no rulings"),
    });
  });
});
