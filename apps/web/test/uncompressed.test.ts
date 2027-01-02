import { afterEach, expect, it, vi } from "vitest";
import { loadCard } from "../app/card-details/load";
import { search } from "../app/search";
import { headersForApi, isOnThisMachine } from "../app/uncompressed";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ["http://127.0.0.1:3000", true],
  ["https://LOCALHOST:444", true],
  ["http://[::1]:4000", true],
  ["http://[0:0:0:0:0:0:0:1]:4000", true],
  ["https://api.test", false],
  ["https://localhost.evil.test", false],
  ["http://127.0.0.1.example.test", false],
  ["http://192.168.1.5:3000", false],
  ["http://[2001:db8::1]:3000", false],
  ["not-a-url", false],
])("only disables compression for loopback origin %s -> %s", (origin, loopback) => {
  expect(isOnThisMachine(origin)).toBe(loopback);
  expect(headersForApi(origin)).toEqual(loopback ? { "Accept-Encoding": "identity" } : {});
});

it("sends Accept-Encoding: identity only to loopback origins across search, card details, and shop contacts", async () => {
  vi.resetModules();
  const { loadContacts } = await import("../app/shop-contacts/load");

  for (const [origin, expected] of [
    ["http://127.0.0.1:3000", "identity"],
    ["https://remote-api.test", null],
  ] as const) {
    const requests: Request[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL, init?: RequestInit) => {
        requests.push(new Request(url, init));
        return Response.json({ ok: false, refusal: "not-found", message: "none" }, { status: 404 });
      }),
    );

    await search("bolt", origin);
    await loadCard({ card: "bolt" }, origin);
    await loadContacts(origin);

    expect(requests).toHaveLength(3);
    for (const req of requests) {
      expect(req.headers.get("Accept-Encoding"), `${origin} ${req.url}`).toBe(expected);
    }
  }
});
