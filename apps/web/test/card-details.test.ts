import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "../app/card-details/route";
import { sampleCard } from "../app/card-details/samples";

const API = "https://api.test";
const ask = (query: string) => GET(new NextRequest(`https://web.test/card-details?${query}`));

function stubApi(...replies: (Response | Error)[]) {
  vi.stubEnv("API_BASE_URL", API);
  const request = vi.fn();
  for (const reply of replies) {
    if (reply instanceof Error) request.mockRejectedValueOnce(reply);
    else request.mockResolvedValueOnce(reply);
  }
  vi.stubGlobal("fetch", request);
  return request;
}

function found() {
  const sample = sampleCard("bolt");
  if (sample.status !== "found") throw new Error("The sample is missing");
  const { details } = sample;
  const [shop] = details.shops;
  const [summary] = details.printings;
  return {
    ...details,
    printing: {
      ...details.printing,
      images: [
        {
          face: 0,
          name: "Lightning Bolt",
          urls: { thumb: "/i/t.webp?v=2", grid: "/i/g.webp?v=2", display: "/i/d.webp?v=2" },
        },
      ],
    },
    shops: [{ ...shop, goPath: "/api/go?shop=lantern&from=card&printing=one" }],
    printings: [{ ...summary, thumbnail: "/i/t.webp?v=2" }],
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("makes the API's pictures and shop links absolute, and keeps the reply out of caches", async () => {
  const request = stubApi(Response.json(found()));
  const response = await ask("card=bolt&printing=one&mode=live");
  expect(request.mock.calls[0]?.[0].href).toBe(`${API}/api/cards/bolt?pageSize=48&printing=one`);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { details } = await response.json();
  expect(details.printing.images[0].urls.display).toBe(`${API}/i/d.webp?v=2`);
  expect(details.printings[0].thumbnail).toBe(`${API}/i/t.webp?v=2`);
  // Clicks are counted by this link, so nothing in it may change.
  expect(details.shops[0].goPath).toBe(`${API}/api/go?shop=lantern&from=card&printing=one`);
});

it("offers the card's other printings when the link's printing is gone", async () => {
  const { printings } = found();
  const reply = {
    ok: false,
    refusal: "printing-unavailable",
    name: "Lightning Bolt",
    printings,
    nextCursor: "next",
  };
  stubApi(Response.json(reply, { status: 409 }));
  expect(await (await ask("card=bolt&printing=old")).json()).toMatchObject({
    status: "gone",
    name: "Lightning Bolt",
    printings: [{ setCode: "clu" }],
    nextCursor: "next",
  });
});

it("never lets a card's ID choose another address on the API", async () => {
  const request = stubApi();
  for (const card of ["", "../shops", "..", "a/b", "a?b"]) {
    const query = new URLSearchParams({ card });
    expect(await (await ask(String(query))).json()).toEqual({ status: "missing" });
  }
  expect(request).not.toHaveBeenCalled();
});

it("starts the printings again when the list changed between pages", async () => {
  const stale = { ok: false, refusal: "invalid-cursor", message: "Start again" };
  const request = stubApi(Response.json(stale, { status: 400 }), Response.json(found()));
  expect(await (await ask("card=bolt&cursor=old")).json()).toMatchObject({ status: "found" });
  expect(request.mock.calls.map(([url]) => url.searchParams.get("cursor"))).toEqual(["old", null]);
});

it("reports a failure without sample stock, then recovers", async () => {
  const busy = { ok: false, refusal: "busy", message: "Try again soon", retryAfterSeconds: 2 };
  stubApi(new Error("offline"), Response.json(busy, { status: 503 }), Response.json(found()));
  expect(await (await ask("card=bolt")).json()).toEqual({ status: "failed" });
  expect(await (await ask("card=bolt")).json()).toEqual({
    status: "failed",
    message: "Try again soon",
  });
  expect(await (await ask("card=bolt")).json()).toMatchObject({ status: "found" });
});
