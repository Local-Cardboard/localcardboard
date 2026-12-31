import { renderToReadableStream } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import Home from "../app/page";

const source = "cloudflare-tunnel";
const header = "CF-Connecting-IP";
const address = "2001:db8:0:1::7";
const read = vi.hoisted(() => vi.fn<() => Promise<Headers>>());
vi.mock("next/headers", () => ({ headers: read }));

afterEach(() => {
  read.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function visit(params: Record<string, string>) {
  const stream = await renderToReadableStream(
    await Home({ searchParams: Promise.resolve(params) }),
  );
  await stream.allReady;
  return new Response(stream).text();
}

function observe(origin: string) {
  vi.stubEnv("API_BASE_URL", origin);
  vi.stubEnv("LCB_SEARCH_CLIENT_SOURCE", source);
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const request = new Request(url, init);
    requests.push(request);
    if (url.pathname === "/api/shops") return Response.json({ ok: true, shops: [] });
    if (url.pathname !== "/api/search")
      return Response.json({ ok: false, message: "Missing" }, { status: 404 });
    return Response.json({ ok: true, total: 0, cards: [], leftOut: 0, warnings: [] });
  });
  read.mockResolvedValue(
    new Headers({ [header]: address, cookie: "private", "X-Forwarded-For": "192.0.2.94" }),
  );
  return requests;
}

it.each([
  ["https://LOCALHOST:444", true],
  ["http://[::1]:4000", true],
  ["https://localhost.other.test", false],
  ["https://other.test/?127.0.0.1", false],
  ["http://[2001:db8::3]", false],
  ["http://0.0.0.0", false],
  ["http://192.168.0.2", false],
] as const)("shares an address only with the local search route at %s", async (origin, local) => {
  const calls = observe(origin);
  const html = await visit({ q: "Fire & Ice", card: "bolt" });
  expect(html).not.toContain(address);
  expect(calls.map((r) => new URL(r.url).pathname).sort()).toEqual([
    "/api/cards/bolt",
    "/api/search",
    "/api/shops",
  ]);
  for (const request of calls) {
    const search = new URL(request.url).pathname === "/api/search";
    const sent = local && search;
    expect(request.headers.get(header)).toBe(sent ? address : null);
    expect(request.headers.has("cookie")).toBe(false);
    expect(request.headers.has("X-Forwarded-For")).toBe(false);
    expect(decodeURIComponent(request.url)).not.toContain(address);
    if (search) expect(request.redirect).toBe(sent ? "error" : "follow");
  }
  expect(read).toHaveBeenCalledTimes(local ? 1 : 0);
});

it("never reads the visitor header for mock searches or a shared card without a search", async () => {
  const calls = observe("http://127.0.0.1:3000");
  await visit({ mode: "mock", q: "fire" });
  expect(calls).toHaveLength(0);
  await visit({ card: "bolt" });
  expect(calls).toHaveLength(2);
  expect(read).not.toHaveBeenCalled();
  for (const request of calls) expect(request.headers.has(header)).toBe(false);
});

it("keeps parallel searches separate when the header is missing on one", async () => {
  const calls = observe("http://127.0.0.1:3000");
  read
    .mockResolvedValueOnce(new Headers())
    .mockResolvedValueOnce(new Headers({ [header]: address }));
  await Promise.all([visit({ q: "one" }), visit({ q: "two" })]);
  expect(
    calls
      .map((r) => [new URL(r.url).searchParams.get("q"), r.headers.get(header), r.redirect])
      .sort(),
  ).toEqual([
    ["one", null, "follow"],
    ["two", address, "error"],
  ]);
});
