import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userAgent } from "@/lib/http-client";
import { searchScryfall, waitForTurn } from "@/lib/scryfall/search";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function recording(response: () => Response) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), headers: init?.headers as Record<string, string> });
    return response();
  };
  return { fetch, calls };
}

describe("searchScryfall", () => {
  it("sends the query with our User-Agent and an Accept header, and reads the answer", async () => {
    const { fetch, calls } = recording(() =>
      json({
        object: "list",
        total_cards: 2,
        has_more: false,
        warnings: ["Unknown keyword"],
        data: [
          {
            name: "Llanowar Elves",
            set: "lea",
            collector_number: "210",
            released_at: "1993-08-05",
            lang: "en",
          },
          {
            name: "Elvish Mystic",
            set: "m14",
            collector_number: "169",
            released_at: "2013-07-19",
            lang: "en",
          },
        ],
      }),
    );

    const answer = await searchScryfall("t:elf kw:fly", { fetch, sleep: async () => {} });

    expect(answer).toEqual({
      total: 2,
      warnings: ["Unknown keyword"],
      names: ["Llanowar Elves", "Elvish Mystic"],
      // The printing that stands for each card, to check prefer: against.
      printings: ["lea 210 (1993-08-05, en)", "m14 169 (2013-07-19, en)"],
    });
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://api.scryfall.com/cards/search");
    expect(url.searchParams.get("q")).toBe("t:elf kw:fly");
    expect(calls[0]!.headers["User-Agent"]).toBe(userAgent);
    expect(calls[0]!.headers["Accept"]).toBe("application/json");
  });

  it("passes the options Scryfall's search takes", async () => {
    const { fetch, calls } = recording(() =>
      json({ object: "list", total_cards: 0, has_more: false, data: [] }),
    );

    await searchScryfall("t:pest", {
      fetch,
      sleep: async () => {},
      unique: "prints",
      includeExtras: true,
    });

    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("unique")).toBe("prints");
    expect(url.searchParams.get("include_extras")).toBe("true");
  });

  // Scryfall answers a search that finds nothing with 404 and an error object,
  // which still carries the warnings a probe is after.
  it("reads a search that finds nothing as zero cards, keeping its warnings", async () => {
    const { fetch } = recording(() =>
      json(
        {
          object: "error",
          status: 404,
          details: "Your query didn't match any cards.",
          warnings: ["Unknown keyword"],
        },
        404,
      ),
    );

    const answer = await searchScryfall("kw:fly", { fetch, sleep: async () => {} });

    expect(answer).toEqual({
      total: 0,
      warnings: ["Unknown keyword"],
      names: [],
      printings: [],
      details: "Your query didn't match any cards.",
    });
  });

  it("reads a search Scryfall refuses as zero cards, with its reason", async () => {
    const { fetch } = recording(() =>
      json(
        {
          object: "error",
          status: 400,
          details: "All of your terms were ignored.",
          warnings: ["Unknown keyword “zzz”"],
        },
        400,
      ),
    );

    const answer = await searchScryfall("kw:zzz", { fetch, sleep: async () => {} });

    expect(answer).toEqual({
      total: 0,
      warnings: ["Unknown keyword “zzz”"],
      names: [],
      printings: [],
      details: "All of your terms were ignored.",
      refused: true,
    });
  });

  it("reads a refusal whose warnings are null", async () => {
    // Scryfall's answer to include:extras alone (Oct 30, 2026).
    const { fetch } = recording(() =>
      json(
        {
          object: "error",
          status: 400,
          details: "All of your terms were ignored.",
          warnings: null,
        },
        400,
      ),
    );

    const answer = await searchScryfall("include:extras", { fetch, sleep: async () => {} });

    expect(answer).toMatchObject({
      total: 0,
      warnings: [],
      details: "All of your terms were ignored.",
    });
  });

  // Scryfall's answer to goblin and a NUL character: HTTP 400 and an HTML page, not an
  // error object (Nov 24, 2026; cut down to the parts that say what it is).
  it("reads Scryfall's HTML Bad Request page as a refusal", async () => {
    const page = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Bad Request · Scryfall Magic: The Gathering Search</title>
</head>
<body>
  <h1>Say what!?</h1>
  <p>
    If you are using a tool or&nbsp;script to open pages on Scryfall,
    you are likely receiving this error because it did not encode
    URIs correctly, or it transmitted invalid UTF-8&nbsp;strings.
  </p>
  <blockquote class="technical">HTTP/1.1 400 Bad Request</blockquote>
</body>
</html>`;
    const { fetch, calls } = recording(
      () => new Response(page, { status: 400, headers: { "Content-Type": "text/html" } }),
    );

    const answer = await searchScryfall("goblin\0", { fetch, sleep: async () => {} });

    expect(answer).toEqual({
      total: 0,
      warnings: [],
      names: [],
      printings: [],
      details: "Bad Request",
      refused: true,
    });
    expect(calls[0]!.headers["Accept"]).toBe("application/json");
  });

  it("reads a Bad Request page by its status and type, whatever its title", async () => {
    const { fetch } = recording(
      () =>
        new Response("<title>Bad Request</title>", {
          status: 400,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );

    const answer = await searchScryfall("goblin\0", { fetch, sleep: async () => {} });

    expect(answer).toMatchObject({ total: 0, details: "Bad Request", refused: true });
  });

  it("reads an answer whose warning holds the Bad Request page's title", async () => {
    const warning = "Unknown keyword “<title>Bad Request ”";
    const { fetch } = recording(() =>
      json({ object: "list", total_cards: 0, warnings: [warning], data: [] }),
    );

    const answer = await searchScryfall("kw:x", { fetch, sleep: async () => {} });

    expect(answer).toEqual({ total: 0, warnings: [warning], names: [], printings: [] });
  });

  it("fails on any other error", async () => {
    const { fetch } = recording(() => json({ object: "error", status: 422, details: "?" }, 422));

    await expect(searchScryfall("t:pest", { fetch, sleep: async () => {} })).rejects.toThrow(
      "HTTP 422",
    );
  });
});

describe("waitForTurn", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "scryfall-turn-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("goes at once when no request was made before, and claims its slot", async () => {
    const stamp = join(dir, "last");
    const waited: number[] = [];

    await waitForTurn(stamp, 1000, { now: () => 5000, sleep: async (ms) => void waited.push(ms) });

    expect(waited).toEqual([]);
    expect(await readFile(stamp, "utf8")).toBe("5000");
  });

  // Each run of the command is its own process, so the gap is kept through a file.
  it("waits out the gap after another run's request", async () => {
    const stamp = join(dir, "last");
    await writeFile(stamp, "4600");
    const waited: number[] = [];

    await waitForTurn(stamp, 1000, { now: () => 5000, sleep: async (ms) => void waited.push(ms) });

    expect(waited).toEqual([600]);
    expect(await readFile(stamp, "utf8")).toBe("5600");
  });

  it("claims the next free slot before waiting, so a run starting meanwhile queues behind it", async () => {
    const stamp = join(dir, "last");
    await writeFile(stamp, "4600");
    const sleep = async () => {};

    await waitForTurn(stamp, 1000, { now: () => 5000, sleep });
    await waitForTurn(stamp, 1000, { now: () => 5000, sleep });

    expect(await readFile(stamp, "utf8")).toBe("6600");
  });
});
