import { getColumns } from "drizzle-orm";
import { deckSubmission, shopClick } from "@/db/schema";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { logged, type Answer } from "@/lib/request-log";

const START = "2026-12-10T18:00:00.000Z";
const TYPED = "lightning bolt";

let written: string[];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(START) });
  written = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const request = (path: string) => new Request(`http://127.0.0.1${path}`);

const answerAfter = (ms: number, answer: () => Answer) => async (): Promise<Answer> => {
  vi.advanceTimersByTime(ms);
  return answer();
};

const lines = () =>
  written
    .join("")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

describe("logged", () => {
  it("writes one JSON line per request, with the status and whole milliseconds taken", async () => {
    const response = Response.json({}, { status: 404, headers: { "Cache-Control": "no-store" } });
    const handle = logged(
      "/api/suggest",
      answerAfter(7.4, () => ({ response, late: false })),
    );

    expect(await handle(request(`/api/suggest?q=${encodeURIComponent(TYPED)}`))).toBe(response);

    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^\{[^\n]*\}\n$/);
    expect(lines()).toEqual([
      { time: START, route: "/api/suggest", status: 404, ms: 7, late: false },
    ]);
  });

  it.each([true, false])("logs late %j as the handler marks its answer", async (late) => {
    const handle = logged(
      "/api/suggest",
      answerAfter(0, () => ({ response: new Response(), late })),
    );

    await handle(request("/api/suggest"));

    expect(lines()).toEqual([expect.objectContaining({ status: 200, late })]);
  });

  it("counts a lost click on the line, and leaves the field out of every other line", async () => {
    const lost = logged(
      "/api/go",
      answerAfter(2, () => ({
        response: new Response(null, { status: 302 }),
        late: false,
        clickLost: true,
      })),
    );
    const stored = logged(
      "/api/go",
      answerAfter(2, () => ({ response: new Response(null, { status: 302 }), late: false })),
    );

    await lost(request("/api/go"));
    await stored(request("/api/go"));

    expect(lines()).toEqual([
      { time: START, route: "/api/go", status: 302, ms: 2, late: false, clickLost: true },
      { time: "2026-12-10T18:00:00.002Z", route: "/api/go", status: 302, ms: 2, late: false },
    ]);
  });

  it("logs a handler that throws as status 500, and passes the error on to Next", async () => {
    const broke = new Error("the database went away");
    const handle = logged(
      "/api/suggest",
      answerAfter(3, () => {
        throw broke;
      }),
    );

    await expect(handle(request("/api/suggest"))).rejects.toBe(broke);

    expect(lines()).toEqual([
      { time: START, route: "/api/suggest", status: 500, ms: 3, late: false },
    ]);
  });

  it("names the route from the route file, and never logs the address or the typed text", async () => {
    const response = new Response();
    const handle = logged(
      "/api/suggest",
      answerAfter(1, () => ({ response, late: false })),
    );

    await handle(request(`/api/elsewhere/?q=${encodeURIComponent(TYPED)}&deck=4%20Opt`));

    expect(lines()).toEqual([expect.objectContaining({ route: "/api/suggest" })]);
    for (const part of ["elsewhere", "q=", "lightning", "bolt", "deck", "Opt"])
      expect(written.join("")).not.toContain(part);
  });
});

describe("player privacy", () => {
  it("allows route labels only, without request text or identifiers", () => {
    type Route = Parameters<typeof logged>[0];
    expectTypeOf<"/api/search?q=private">().not.toExtend<Route>();
    expectTypeOf<`/api/cards/${string}`>().not.toExtend<Route>();
    expectTypeOf<"/api/shops">().toExtend<Route>();
  });

  it("limits what a click or submission can persist", () => {
    expect(Object.keys(getColumns(shopClick)).sort()).toEqual([
      "clickedAt",
      "page",
      "scryfallId",
      "shopId",
    ]);
    expect(Object.keys(getColumns(deckSubmission)).sort()).toEqual([
      "claimedAt",
      "id",
      "recoveredAt",
    ]);
  });

  it("keeps headers, POST bodies and location out of log lines even on failure", async () => {
    const attempt = new Request("http://127.0.0.1/api/places?place=23,45", {
      method: "POST",
      body: "private place",
      headers: { "CF-Connecting-IP": "192.0.2.13", Cookie: "visitor=private" },
    });
    const failure = new Error("private place");
    const handle = logged(
      "/api/places",
      answerAfter(2, () => {
        throw failure;
      }),
    );
    await expect(handle(attempt)).rejects.toBe(failure);
    expect(lines()).toEqual([
      { time: START, route: "/api/places", status: 500, ms: 2, late: false },
    ]);
  });
});
