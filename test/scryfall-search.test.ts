import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userAgent } from "@/lib/http-client";
import { searchScryfall, waitForTurn } from "@/lib/scryfall/search";
import { runCommand } from "./command";
import { fixtureLines, ids, line } from "./scryfall-fixtures";

const LLANOWAR_ELVES = "e6d1e4c3-b0a4-4ab5-a76d-7cd2a1a2e5bf";
const ELVISH_MYSTIC = "6f1b0b1d-1c5f-4c5b-9f0f-8f5a6f3c1d2e";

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
            id: LLANOWAR_ELVES,
            name: "Llanowar Elves",
            set: "lea",
            collector_number: "210",
            released_at: "1993-08-05",
            lang: "en",
          },
          {
            id: ELVISH_MYSTIC,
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
      // Each card with the printing that stands for it, to check prefer: against.
      cards: [
        {
          name: "Llanowar Elves",
          printing: {
            scryfallId: LLANOWAR_ELVES,
            setCode: "lea",
            collectorNumber: "210",
            releasedAt: "1993-08-05",
            lang: "en",
          },
        },
        {
          name: "Elvish Mystic",
          printing: {
            scryfallId: ELVISH_MYSTIC,
            setCode: "m14",
            collectorNumber: "169",
            releasedAt: "2013-07-19",
            lang: "en",
          },
        },
      ],
    });
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://api.scryfall.com/cards/search");
    expect(url.searchParams.get("q")).toBe("t:elf kw:fly");
    expect(url.searchParams.has("page")).toBe(false);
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

  it("asks for the page it is given, and says when more pages follow", async () => {
    const { fetch, calls } = recording(() =>
      json({ object: "list", total_cards: 176, has_more: true, data: [] }),
    );

    const answer = await searchScryfall("t:pest", { fetch, sleep: async () => {}, page: 2 });

    expect(new URL(calls[0]!.url).searchParams.get("page")).toBe("2");
    expect(answer).toEqual({ total: 176, warnings: [], cards: [], hasMore: true });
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
      cards: [],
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
      cards: [],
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
      cards: [],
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

    expect(answer).toEqual({ total: 0, warnings: [warning], cards: [] });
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

// npm run scryfall:search itself, against the stand-in Scryfall that test/fake-downloads.ts
// puts in place of the network, never the real one. Its HOME is a folder of its own, so it
// keeps the gap between searches in a file of its own, not the one real runs share.
describe("npm run scryfall:search", { timeout: 20_000 }, () => {
  let home: string;
  let requestLog: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "scryfall-search-home-"));
    requestLog = join(home, "requests.jsonl");
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const run = (scryfall: { lines: string[]; cardsPerPage?: number }, ...args: string[]) =>
    runCommand("src/tools/scryfall-search.ts", args, {
      downloads: { scryfall },
      env: { HOME: home, FAKE_REQUEST_LOG: requestLog },
    });

  const requests = async () =>
    (await readFile(requestLog, "utf8"))
      .trim()
      .split("\n")
      .map((logged) => {
        const { at, url } = JSON.parse(logged) as { at: number; url: string };
        return { at, url: new URL(url) };
      });

  // Five printings, two to a page: three pages.
  const threePages = {
    lines: [ids.bolt, ids.split, ids.transform, ids.reversible, ids.etched].map(line),
    cardsPerPage: 2,
  };

  it("prints the query, the total and the first 5 names, from one search", async () => {
    expect(await run({ lines: fixtureLines }, "t:pest")).toEqual({
      status: 0,
      stdout: [
        "(t:pest) game:paper",
        `  ${fixtureLines.length} cards`,
        ...fixtureLines
          .slice(0, 5)
          .map((card) => `  ${(JSON.parse(card) as { name: string }).name}`),
        "",
      ].join("\n"),
      stderr: "",
    });
    expect(await requests()).toHaveLength(1);
  });

  it("with --names all and --ids, prints every page's cards as the Scryfall ID, set, number and name, a second apart", async () => {
    expect(
      await run(threePages, "--names", "all", "--ids", "--unique", "prints", "t:pest"),
    ).toEqual({
      status: 0,
      stdout: [
        "(t:pest) game:paper",
        "  5 cards",
        "  e768c957-3a1f-42f5-853a-96942f645df5  m11 149  Lightning Bolt",
        "  f98f4538-5b5b-475d-b98f-49d01dae6f04  apc 128  Fire // Ice",
        "  11bf83bb-c95b-4b4f-9a56-ce7a1816307a  isd 51  Delver of Secrets // Insectile Aberration",
        "  018830b2-dff9-45f3-9cc2-dc5b2eec0e54  sld 1556  Jinnie Fay, Jetmir's Second // Jinnie Fay, Jetmir's Second",
        "  02f960f2-1324-4d48-bab7-c46b836a8907  sta 58  Weather the Storm",
        "",
      ].join("\n"),
      stderr: "",
    });
    const sent = await requests();
    expect(sent.map(({ url }) => url.searchParams.get("page"))).toEqual([null, "2", "3"]);
    for (const { url } of sent) {
      expect(url.searchParams.get("q")).toBe("(t:pest) game:paper");
      expect(url.searchParams.get("unique")).toBe("prints");
    }
    // waitForTurn holds each search until a second after the time the one before it
    // reserved; one sent a few milliseconds after its own time shortens the next gap by
    // as much.
    for (const [i, { at }] of sent.slice(1).entries()) {
      expect(at - sent[i]!.at).toBeGreaterThanOrEqual(900);
    }
  });

  it("with --names, asks for only the pages it takes to show that many names", async () => {
    expect(await run(threePages, "--names", "3", "t:pest")).toEqual({
      status: 0,
      stdout: [
        "(t:pest) game:paper",
        "  5 cards",
        "  Lightning Bolt",
        "  Fire // Ice",
        "  Delver of Secrets // Insectile Aberration",
        "",
      ].join("\n"),
      stderr: "",
    });
    expect(await requests()).toHaveLength(2);
  });
});
