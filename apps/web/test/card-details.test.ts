import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "../app/card-details/route";
import { sampleDetails } from "./card";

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

const SYMBOL = "/api/set-symbols/clu.svg?v=0123abcd";

function found() {
  const details = sampleDetails("bolt");
  const [shop] = details.shops;
  const [summary] = details.printings;
  const image = {
    face: 0,
    name: "Lightning Bolt",
    urls: { thumb: "/i/t.webp?v=2", grid: "/i/g.webp?v=2", display: "/i/d.webp?v=2" },
  };
  const listing = { shop: "lantern", finish: "foil", condition: "damaged", language: "ja" };
  const face = { ...details.card, artist: null, flavorText: null };
  return {
    ok: true,
    ...details,
    card: { ...details.card, oracleId: "oracle-1", keywords: ["Flash"], colorIdentity: ["R"] },
    printing: {
      ...details.printing,
      setId: "set-1",
      setSymbol: SYMBOL,
      frame: "2015",
      promoTypes: ["boosterfun"],
      legalities: {
        ...details.printing.legalities,
        standard: "not_legal",
        alchemy: "not_legal",
        premodern: "legal",
      },
      images: [image],
    },
    faces: [
      { ...face, oracleId: "oracle-1", illustrationId: "illus-1", image },
      { ...face, oracleId: "oracle-2", illustrationId: "illus-2", image: null },
    ],
    rulings: [{ source: "wotc", publishedAt: "2024-01-01", text: "It can target {R}." }],
    shops: [{ ...shop, goPath: "/api/go?shop=lantern&from=card&printing=one" }],
    printings: [
      { ...summary, setSymbol: SYMBOL, thumbnail: "/i/t.webp?v=2", listings: [listing] },
      { ...summary, setSymbol: null, thumbnail: null, listings: [] },
    ],
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("makes the API's pictures and shop links absolute, keeps set symbols same-origin, and keeps the reply out of caches", async () => {
  const request = stubApi(Response.json(found()));
  const response = await ask("card=bolt&printing=one&mode=live");
  expect(request.mock.calls[0]?.[0].href).toBe(
    `${API}/api/cards/bolt?pageSize=48&printingListings=none&printing=one`,
  );
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { details } = await response.json();
  const urls = {
    thumb: `${API}/i/t.webp?v=2`,
    grid: `${API}/i/g.webp?v=2`,
    display: `${API}/i/d.webp?v=2`,
  };
  expect(details.printing).toMatchObject({ setSymbol: SYMBOL, images: [{ urls }] });
  expect(details.faces).toMatchObject([{ image: { urls } }, { image: null }]);
  expect(details.printings).toMatchObject([
    { setSymbol: SYMBOL, thumbnail: urls.thumb },
    { setSymbol: null, thumbnail: null },
  ]);
  // Clicks are counted by this link, so nothing in it may change.
  expect(details.shops[0].goPath).toBe(`${API}/api/go?shop=lantern&from=card&printing=one`);
});

it("never leaks a loopback API origin through setSymbol, while leaving external setSymbol URLs intact", async () => {
  const loopback = "http://127.0.0.1:3000";
  const external = "https://cdn.example/sets/clu.svg?v=1";
  const reply = found();
  reply.printing.setSymbol = `${loopback}${SYMBOL}`;
  reply.printings[0]!.setSymbol = SYMBOL;
  reply.printings[1]!.setSymbol = external;
  vi.stubEnv("API_BASE_URL", loopback);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(reply)));
  const { details } = await (await ask("card=bolt&mode=live")).json();
  expect(details.printing.setSymbol).toBe(SYMBOL);
  expect(details.printings[0].setSymbol).toBe(SYMBOL);
  expect(details.printings[1].setSymbol).toBe(external);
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
    printings: [{ setCode: "clu", setSymbol: SYMBOL }, { setSymbol: null }],
    nextCursor: "next",
  });
});

// The printing is the last part of a link, so a link cut short damages it first. The API answers
// bad-request when either ID is damaged (apps/api/test/proofs/updater-alerts.test.ts).
it("offers the card's printings when only the printing's ID is damaged", async () => {
  const damaged = () =>
    Response.json({ ok: false, refusal: "bad-request", message: "Check the ID" }, { status: 400 });
  const request = stubApi(damaged(), Response.json({ ...found(), nextCursor: "next" }));
  expect(await (await ask("card=bolt&printing=4457ed35-7c10")).json()).toMatchObject({
    status: "gone",
    name: "Lightning Bolt",
    printings: [{ setCode: "clu" }, {}],
    nextCursor: "next",
  });
  expect(request.mock.calls.map(([url]) => url.searchParams.get("printing"))).toEqual([
    "4457ed35-7c10",
    null,
  ]);

  // The card's own ID is damaged too.
  stubApi(damaged(), damaged());
  expect(await (await ask("card=bol&printing=one")).json()).toEqual({ status: "missing" });
  const busy = { ok: false, refusal: "busy", message: "Try again soon" };
  stubApi(damaged(), Response.json(busy, { status: 503 }));
  expect(await (await ask("card=bolt&printing=4457")).json()).toEqual({
    status: "failed",
    message: "Try again soon",
  });
});

// The API sends every listing of up to 48 printings unless opted out, and nothing in the modal reads them.
it("leaves each printing's listings and unused metadata out of what the player downloads", async () => {
  const reply = found();
  const gone = {
    ok: false,
    refusal: "printing-unavailable",
    name: "Lightning Bolt",
    printings: reply.printings,
  };
  stubApi(Response.json(reply), Response.json(gone, { status: 409 }));
  const { details } = await (await ask("card=bolt")).json();
  const others = await (await ask("card=bolt&printing=old")).json();
  for (const one of [...details.printings, ...others.printings]) {
    expect(one).toMatchObject({ setCode: "clu", shopCount: 2 });
    expect(one).not.toHaveProperty("listings");
  }
  expect(details.rulings).toEqual(reply.rulings);
  expect(details).not.toHaveProperty("ok");
  expect(details.card).not.toHaveProperty("oracleId");
  expect(details.card).not.toHaveProperty("keywords");
  expect(details.printing).not.toHaveProperty("frame");
  expect(details.printing).not.toHaveProperty("promoTypes");
  expect(details.faces[0]).not.toHaveProperty("oracleId");
  expect(details.printing.legalities).toMatchObject({
    standard: "not_legal",
    modern: "legal",
    premodern: "legal",
  });
  expect(details.printing.legalities).not.toHaveProperty("alchemy");
});

it("never lets a card's ID choose another address on the API", async () => {
  const request = stubApi();
  for (const card of ["", "../shops", "..", "a/b", "a?b"]) {
    const query = new URLSearchParams({ card });
    expect(await (await ask(String(query))).json()).toEqual({ status: "missing" });
  }
  expect(request).not.toHaveBeenCalled();
});

// Every JavaScript object has a "constructor".
it("finds no sample card for an ID that isn't one", async () => {
  expect(await (await ask("card=constructor&mode=mock")).json()).toEqual({ status: "missing" });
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

it("loads remaining printings in one slim request when printingsOnly=1, keeping set symbols same-origin", async () => {
  const { printings } = found();
  const request = stubApi(Response.json({ ok: true, printings, nextCursor: null }));
  const response = await ask("card=bolt&cursor=first&printingsOnly=1&mode=live");
  expect(request.mock.calls[0]?.[0].href).toBe(
    `${API}/api/cards/bolt/printings?pageSize=1000&printingListings=none&cursor=first`,
  );
  // Off-host API keeps normal compression negotiation (no Accept-Encoding: identity).
  expect(request.mock.calls[0]?.[1]?.headers).toEqual({});
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json();
  expect(body).toEqual({
    status: "printings",
    printings: [
      expect.objectContaining({
        setSymbol: SYMBOL,
        thumbnail: `${API}/i/t.webp?v=2`,
      }),
      expect.objectContaining({ setSymbol: null, thumbnail: null }),
    ],
    nextCursor: null,
  });
  for (const one of body.printings) expect(one).not.toHaveProperty("listings");

  // Loopback API gets Accept-Encoding: identity and never leaks loopback origin in setSymbol.
  const loopback = "http://127.0.0.1:3000";
  const external = "https://cdn.example/sets/clu.svg?v=1";
  const loopbackPrintings = [
    { ...printings[0]!, setSymbol: `${loopback}${SYMBOL}` },
    { ...printings[1]!, setSymbol: external },
  ];
  vi.stubEnv("API_BASE_URL", loopback);
  const loopbackReq = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ ok: true, printings: loopbackPrintings, nextCursor: null }),
    );
  vi.stubGlobal("fetch", loopbackReq);
  const loopbackBody = await (await ask("card=bolt&cursor=first&printingsOnly=1&mode=live")).json();
  expect(loopbackReq.mock.calls[0]?.[1]?.headers).toEqual({ "Accept-Encoding": "identity" });
  expect(loopbackBody.printings[0].setSymbol).toBe(SYMBOL);
  expect(loopbackBody.printings[1].setSymbol).toBe(external);
});

it("restarts slim printings without a cursor on invalid-cursor, and reports 503 / dropped errors", async () => {
  const { printings } = found();
  const stale = { ok: false, refusal: "invalid-cursor", message: "Start again" };
  const retryReq = stubApi(
    Response.json(stale, { status: 400 }),
    Response.json({ ok: true, printings, nextCursor: null }),
  );
  expect(await (await ask("card=bolt&cursor=old&printingsOnly=1")).json()).toMatchObject({
    status: "printings",
    nextCursor: null,
  });
  expect(retryReq.mock.calls.map(([url]) => url.searchParams.get("cursor"))).toEqual(["old", null]);

  const busy = { ok: false, refusal: "busy", message: "Try again soon", retryAfterSeconds: 1 };
  stubApi(
    new Error("offline"),
    Response.json(busy, { status: 503 }),
    Response.json({ ok: true, printings, nextCursor: null }),
  );
  expect(await (await ask("card=bolt&cursor=c1&printingsOnly=1")).json()).toEqual({
    status: "failed",
  });
  expect(await (await ask("card=bolt&cursor=c1&printingsOnly=1")).json()).toEqual({
    status: "failed",
    message: "Try again soon",
  });
  expect(await (await ask("card=bolt&cursor=c1&printingsOnly=1")).json()).toMatchObject({
    status: "printings",
  });

  const unsafe = stubApi();
  expect(await (await ask("card=..%2Fshops&cursor=c1&printingsOnly=1")).json()).toEqual({
    status: "missing",
  });
  expect(unsafe).not.toHaveBeenCalled();

  expect(await (await ask("card=bolt&cursor=c1&printingsOnly=1&mode=mock")).json()).toMatchObject({
    status: "printings",
  });
});

it("falls back to /api/cards/{cardKey} on a route-level 404 during rollout or rollback, without falling back on API not-found", async () => {
  const page1 = found();
  const page2 = { ...found(), nextCursor: null };
  const html404 = () =>
    new Response("<!DOCTYPE html><html><body>404 Not Found</body></html>", {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  const text404 = () =>
    new Response("Not Found", {
      status: 404,
      headers: { "Content-Type": "text/plain" },
    });
  const nonApiJson404 = () => Response.json({ error: "Not Found" }, { status: 404 });

  // Multi-page fallback across cursors uses loadCard's normal pageSize (48, not 1000).
  const multiReq = stubApi(
    html404(),
    Response.json({ ...page1, nextCursor: "page2" }),
    text404(),
    Response.json(page2),
  );
  expect(await (await ask("card=bolt&cursor=first&printingsOnly=1&mode=live")).json()).toEqual({
    status: "printings",
    printings: [
      expect.objectContaining({ setSymbol: SYMBOL, thumbnail: `${API}/i/t.webp?v=2` }),
      expect.objectContaining({ setSymbol: null, thumbnail: null }),
    ],
    nextCursor: "page2",
  });
  expect(
    await (await ask("card=bolt&cursor=page2&printingsOnly=1&mode=live")).json(),
  ).toMatchObject({ status: "printings", nextCursor: null });
  expect(multiReq.mock.calls.map(([url]) => url.href)).toEqual([
    `${API}/api/cards/bolt/printings?pageSize=1000&printingListings=none&cursor=first`,
    `${API}/api/cards/bolt?pageSize=48&printingListings=none&cursor=first`,
    `${API}/api/cards/bolt/printings?pageSize=1000&printingListings=none&cursor=page2`,
    `${API}/api/cards/bolt?pageSize=48&printingListings=none&cursor=page2`,
  ]);

  // Preserves wanted.size when within loadCard's 1..48 limit, and clamps/omits >48 back to 48.
  const sizedReq = stubApi(nonApiJson404(), Response.json(page2), html404(), Response.json(page2));
  expect(
    await (await ask("card=bolt&cursor=first&size=24&printingsOnly=1&mode=live")).json(),
  ).toMatchObject({ status: "printings", nextCursor: null });
  expect(
    await (await ask("card=bolt&cursor=first&size=500&printingsOnly=1&mode=live")).json(),
  ).toMatchObject({ status: "printings", nextCursor: null });
  expect(sizedReq.mock.calls.map(([url]) => url.href)).toEqual([
    `${API}/api/cards/bolt/printings?pageSize=24&printingListings=none&cursor=first`,
    `${API}/api/cards/bolt?pageSize=24&printingListings=none&cursor=first`,
    `${API}/api/cards/bolt/printings?pageSize=500&printingListings=none&cursor=first`,
    `${API}/api/cards/bolt?pageSize=48&printingListings=none&cursor=first`,
  ]);

  // API JSON 404 (not-found) returns missing directly without falling back to /api/cards/{cardKey}.
  const apiNotFound = stubApi(
    Response.json(
      { ok: false, refusal: "not-found", message: "No shown card or printing has this ID." },
      { status: 404 },
    ),
  );
  expect(await (await ask("card=bolt&cursor=first&printingsOnly=1&mode=live")).json()).toEqual({
    status: "missing",
  });
  expect(apiNotFound).toHaveBeenCalledTimes(1);
});
