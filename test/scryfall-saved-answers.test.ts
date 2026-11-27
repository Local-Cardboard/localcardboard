import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import { savedScryfallAnswers, savingSearch } from "@/lib/scryfall/saved-answers";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const card = {
  id: "e6d1e4c3-b0a4-4ab5-a76d-7cd2a1a2e5bf",
  name: "Llanowar Elves",
  set: "lea",
  collector_number: "210",
  released_at: "1993-08-05",
  lang: "en",
};

// A made-up Scryfall that answers each query from `answers` and records every request.
function madeUpScryfall(answers: Record<string, () => Response>) {
  const sent: URL[] = [];
  const fetch = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    sent.push(url);
    return answers[url.searchParams.get("q")!]!();
  };
  return { client: createHttpClient({ fetch, sleep: async () => {} }), sent };
}

const found = (total: number) => () =>
  json({ object: "list", total_cards: total, has_more: false, data: [card] });

describe("savingSearch", () => {
  let dir: string;
  let clock: Date;
  const now = () => clock;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "scryfall-answers-"));
    clock = new Date("2026-11-27T15:00:00Z");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("answers a search asked again in the same half day from its saved answer, sending nothing", async () => {
    const { client, sent } = madeUpScryfall({ "t:pest": found(8) });
    const search = savingSearch(client, { dir, now });

    const first = await search("t:pest");
    clock = new Date("2026-11-27T21:59:00Z");
    const again = await savingSearch(client, { dir, now })("t:pest");

    expect(first).toEqual({
      answer: { total: 8, warnings: [], cards: [expect.objectContaining({ name: card.name })] },
    });
    expect(again).toEqual({ ...first, savedAt: new Date("2026-11-27T15:00:00Z") });
    expect(sent).toHaveLength(1);
  });

  it("sends a search again with other options, another page, or as another query", async () => {
    const { client, sent } = madeUpScryfall({ "t:pest": found(8), "t:pest ": found(8) });
    const search = savingSearch(client, { dir, now });

    for (const options of [
      {},
      { unique: "prints" as const },
      { includeExtras: true },
      { page: 2 },
    ]) {
      await search("t:pest", options);
      await search("t:pest", options);
    }
    await search("t:pest ");

    expect(sent.map((url) => url.search)).toEqual([
      "?q=t%3Apest",
      "?q=t%3Apest&unique=prints",
      "?q=t%3Apest&include_extras=true",
      "?q=t%3Apest&page=2",
      "?q=t%3Apest+",
    ]);
  });

  it.each([
    ["at 22:00 UTC", "2026-11-27T21:59:59Z", "2026-11-27T22:00:00Z"],
    ["at 10:00 UTC the next day", "2026-11-28T09:59:59Z", "2026-11-28T10:00:00Z"],
  ])("sends a search again once Scryfall's next card file is out, %s", async (_, before, at) => {
    const { client, sent } = madeUpScryfall({ "t:pest": found(8) });
    clock = new Date(before);
    await savingSearch(client, { dir, now })("t:pest");
    clock = new Date(at);

    expect(await savingSearch(client, { dir, now })("t:pest")).not.toHaveProperty("savedAt");
    expect(sent).toHaveLength(2);
  });

  it("with askAgain, sends a saved search and saves its new answer", async () => {
    const answers = { "t:pest": found(8) };
    const { client, sent } = madeUpScryfall(answers);
    await savingSearch(client, { dir, now })("t:pest");
    answers["t:pest"] = found(9);

    const asked = await savingSearch(client, { dir, now, askAgain: true })("t:pest");
    const saved = await savingSearch(client, { dir, now })("t:pest");

    expect(asked.answer.total).toBe(9);
    expect(saved).toEqual({ ...asked, savedAt: clock });
    expect(sent).toHaveLength(2);
  });

  it("saves a search Scryfall refused or found nothing for, and nothing for a failed request", async () => {
    const error = (status: number) => () =>
      json({ object: "error", status, details: `HTTP ${status}`, warnings: ["?"] }, status);
    const { client, sent } = madeUpScryfall({
      "foo:bar": error(400),
      "t:nothing": error(404),
      "t:broken": error(422),
    });
    const search = savingSearch(client, { dir, now });

    for (const query of ["foo:bar", "t:nothing"]) {
      const first = await search(query);
      expect(await search(query)).toEqual({ ...first, savedAt: clock });
    }
    await expect(search("t:broken")).rejects.toThrow("HTTP 422");
    await expect(search("t:broken")).rejects.toThrow("HTTP 422");

    expect(sent.map((url) => url.searchParams.get("q"))).toEqual([
      "foo:bar",
      "t:nothing",
      "t:broken",
      "t:broken",
    ]);
  });

  it("sends a search whose saved answer doesn't read back as one, and saves over it", async () => {
    const { client, sent } = madeUpScryfall({ "t:pest": found(8) });
    const search = savingSearch(client, { dir, now });
    await search("t:pest");
    const [folder] = await readdir(dir);
    const [file] = await readdir(join(dir, folder!));
    await writeFile(join(dir, folder!, file!), JSON.stringify({ savedAt: "then", answer: 8 }));

    expect(await search("t:pest")).not.toHaveProperty("savedAt");
    expect(await search("t:pest")).toHaveProperty("savedAt");
    expect(sent).toHaveLength(2);
  });

  it("removes the folders of half days before the last one when it saves, and keeps what isn't one", async () => {
    for (const name of ["2026-11-26T10Z", "2026-11-26T22Z", "2026-11-27T10Z", "notes"]) {
      await mkdir(join(dir, name));
    }
    clock = new Date("2026-11-27T22:30:00Z");
    const { client } = madeUpScryfall({ "t:pest": found(8) });

    await savingSearch(client, { dir, now })("t:pest");

    expect((await readdir(dir)).sort()).toEqual(["2026-11-27T10Z", "2026-11-27T22Z", "notes"]);
  });

  it("is off in a test, which may not send to Scryfall either, unless given a folder", () => {
    expect(savedScryfallAnswers.dir).toBeUndefined();
  });
});
