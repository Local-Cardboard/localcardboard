import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { importRun, searchPublication, setSymbol } from "@/db/schema";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import { createHttpClient } from "@/lib/http-client";
import { importSetSymbols, type SetSymbolCounts } from "@/lib/scryfall/set-symbols";
import type { CardFound } from "@localcardboard/contracts";
import { inContract } from "./contract-check";
import { resetScryfall } from "./db";
import { withTestDatabase } from "./import-helpers";
import { fixtureSetList, syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { loadPrintings, loadSets } from "./search-fixtures";

const database = withTestDatabase(resetScryfall);

const BASE = "https://svgs.scryfall.io/sets/";
const svg = (name: string) => `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${name} --></svg>`;
const fixtureSet = (code: string) => fixtureSetList.data.find((set) => set.code === code)!;

// A made-up set for each symbol name, on top of a fixture set.
const setsWith = (names: string[]) =>
  names.map((name, i) =>
    JSON.stringify({
      ...fixtureSet("m11"),
      id: syntheticId(100 + i),
      code: `t${i}`,
      icon_svg_uri: `${BASE}${name}.svg?1`,
    }),
  );

// Answers for Scryfall's symbol host with `answers`, or a made-up SVG.
function fakeSymbols(answers: Record<string, () => Response> = {}) {
  const asked: string[] = [];
  const fetch = async (input: string | URL | Request) => {
    const url = String(input);
    expect(url.startsWith(BASE), url).toBe(true);
    const name = url.slice(BASE.length).split(".")[0]!;
    asked.push(name);
    return (
      answers[name]?.() ??
      new Response(svg(name), { headers: { "Content-Type": "image/svg+xml; charset=utf-8" } })
    );
  };
  const client = createHttpClient({ fetch, sleep: async () => {} });
  const run = (force = false) => importSetSymbols({ db: database.db, client, force });
  return { asked, run };
}

async function openCard(printing: string): Promise<CardFound> {
  const request = new Request(`http://localhost/api/printings/${printing}`);
  const { response } = await answerCard(database.db, request, { printingId: printing });
  const body = await response.json();
  return inContract("GET /api/printings/{printingId}", 200, body) as CardFound;
}

const openSymbol = async (path: string) => {
  const url = new URL(path, "http://localhost");
  const file = url.pathname.split("/").at(-1)!;
  return (await answerSetSymbol(database.db, new Request(url), file)).response;
};

const noSymbol = syntheticId(200);

describe("set symbols", () => {
  it("copies each symbol once and links every printing of its sets to the copy", async () => {
    await loadSets(database, [
      ...["m11", "m21", "tm21"].map((code) => JSON.stringify(fixtureSet(code))),
      JSON.stringify({
        ...fixtureSet("m11"),
        id: noSymbol,
        code: "none",
        icon_svg_uri: `${BASE}default.svg?1`,
      }),
    ]);
    await loadPrintings(database, [
      syntheticPrinting(1),
      syntheticPrinting(2, { set: "none", set_id: noSymbol }),
    ]);
    const symbols = async () => {
      const card = await openCard(syntheticId(1));
      const listed = card.printings.map((each) => [each.scryfallId, each.setSymbol]);
      return { selected: card.printing.setSymbol, ...Object.fromEntries(listed) };
    };
    const none = { selected: null, [syntheticId(1)]: null, [syntheticId(2)]: null };
    expect(await symbols()).toEqual(none);

    const answers: Record<string, () => Response> = {};
    const { asked, run } = fakeSymbols(answers);
    expect(await run()).toMatchObject({ status: "succeeded", counts: { wanted: 2, added: 2 } });
    expect(asked).toEqual(["m11", "m21"]);

    const first = (await openCard(syntheticId(1))).printing.setSymbol!;
    expect(first).toMatch(/^\/api\/set-symbols\/m11\.svg\?v=[0-9a-f]{8}$/);
    expect(await symbols()).toEqual({ ...none, selected: first, [syntheticId(1)]: first });
    expect((await openCard(syntheticId(2))).printing.setSymbol).toBeNull();

    const shown = await openSymbol(first);
    expect(await shown.text()).toBe(svg("m11"));
    expect(shown.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(shown.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(shown.headers.get("Cache-Control")).toContain("immutable");
    expect((await openSymbol("/api/set-symbols/m11.svg")).headers.get("Cache-Control")).toBe(
      "no-cache",
    );
    expect((await openSymbol("/api/set-symbols/default.svg")).status).toBe(404);

    // Nothing is missing, so nothing is asked for. --force reads them all again.
    await run();
    expect(asked).toHaveLength(2);
    answers.m11 = () =>
      new Response(svg("redrawn"), { headers: { "Content-Type": "image/svg+xml" } });
    expect(await run(true)).toMatchObject({ counts: { wanted: 2, added: 0, changed: 1 } });
    const redrawn = (await openCard(syntheticId(1))).printing.setSymbol!;
    expect(redrawn).not.toBe(first);
    // The old address must not be kept with the new picture.
    expect((await openSymbol(first)).headers.get("Cache-Control")).toBe("no-cache");
    expect(await database.db.select().from(searchPublication)).toEqual([]);
  });

  it("keeps the symbols it read, reports the rest and asks for them next time", async () => {
    await loadSets(database, [
      ...setsWith(["good", "gone", "page", "empty", "huge"]),
      JSON.stringify({ ...fixtureSet("m21"), icon_svg_uri: "https://example.com/m21.svg" }),
    ]);
    // Six times what a symbol may hold. A reader that stops in time takes only the start,
    // and says so, which frees the connection.
    let sent = 0;
    let cancelled = 0;
    const oversized = (type: string) => {
      let left = 30;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (left-- === 0) return controller.close();
            sent += 1;
            controller.enqueue(new Uint8Array(100_000).fill(0x20));
          },
          cancel() {
            cancelled += 1;
          },
        }),
        { headers: { "Content-Type": type } },
      );
    };
    const { asked, run } = fakeSymbols({
      gone: () => new Response("no", { status: 404 }),
      page: () => oversized("text/html"),
      empty: () => new Response("", { headers: { "Content-Type": "image/svg+xml" } }),
      huge: () => oversized("image/svg+xml"),
    });
    const outcome = await run();
    expect(outcome.status).toBe("succeeded");
    const { problems, ...counts } = outcome.counts as SetSymbolCounts;
    expect(counts).toMatchObject({ wanted: 6, added: 1, notAsked: 0 });
    expect(sent).toBeLessThan(12);
    expect(cancelled).toBe(2);
    expect(problems).toEqual([
      { symbol: "empty", problem: "holds no <svg>" },
      { symbol: "gone", problem: `${BASE}gone.svg?1: HTTP 404` },
      { symbol: "huge", problem: "larger than 500000 bytes" },
      { symbol: "page", problem: "sent as text/html, not image/svg+xml" },
      { symbol: "https://example.com/m21.svg", problem: "not an address we know how to read" },
    ]);
    expect(await database.db.select({ name: setSymbol.name }).from(setSymbol)).toEqual([
      { name: "good" },
    ]);
    asked.length = 0;
    expect(await run()).toMatchObject({ status: "failed" });
    expect(asked).toEqual(["empty", "gone", "huge", "page"]);
  });

  it("stops asking after ten problems and records them", async () => {
    const names = Array.from({ length: 14 }, (_, i) => `s${String(i).padStart(2, "0")}`);
    await loadSets(database, setsWith(names));
    const missing = () => new Response("no", { status: 404 });
    const { asked, run } = fakeSymbols(
      Object.fromEntries(names.slice(1).map((name) => [name, missing])),
    );
    expect(await run()).toMatchObject({ status: "succeeded", counts: { added: 1, notAsked: 3 } });
    expect(asked).toEqual(names.slice(0, 11));
    const [logged] = await database.db
      .select({ counts: importRun.counts })
      .from(importRun)
      .where(eq(importRun.source, "scryfall-set-symbols"));
    expect(logged!.counts.problems).toHaveLength(10);
  });
});
