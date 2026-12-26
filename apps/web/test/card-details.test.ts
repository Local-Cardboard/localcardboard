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

const SYMBOL = "/api/set-symbols/clu.svg?v=0123abcd";

function found() {
  const sample = sampleCard("bolt");
  if (sample.status !== "found") throw new Error("The sample is missing");
  const { details } = sample;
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
    rulings: [{ source: "wotc", publishedAt: "2024-01-01", comment: "Long ruling text" }],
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

it("makes the API's pictures, set symbols and shop links absolute, and keeps the reply out of caches", async () => {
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
  expect(details.printing).toMatchObject({ setSymbol: API + SYMBOL, images: [{ urls }] });
  expect(details.faces).toMatchObject([{ image: { urls } }, { image: null }]);
  expect(details.printings).toMatchObject([
    { setSymbol: API + SYMBOL, thumbnail: urls.thumb },
    { setSymbol: null, thumbnail: null },
  ]);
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
    printings: [{ setCode: "clu", setSymbol: API + SYMBOL }, { setSymbol: null }],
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
it("leaves each printing's listings, rulings and unused metadata out of what the player downloads, for both old and compact API replies", async () => {
  const legacy = found();
  const compact = {
    ...legacy,
    printings: legacy.printings.map((printing) => ({ ...printing, listings: [] })),
  };
  const gone = {
    ok: false,
    refusal: "printing-unavailable",
    name: "Lightning Bolt",
    printings: legacy.printings,
  };
  const compactGone = {
    ...gone,
    printings: compact.printings,
  };
  stubApi(
    Response.json(legacy),
    Response.json(compact),
    Response.json(gone, { status: 409 }),
    Response.json(compactGone, { status: 409 }),
  );
  const fromLegacy = await (await ask("card=bolt")).json();
  const fromCompact = await (await ask("card=bolt")).json();
  const goneLegacy = await (await ask("card=bolt&printing=old")).json();
  const goneCompact = await (await ask("card=bolt&printing=old")).json();
  expect(fromCompact).toEqual(fromLegacy);
  expect(goneCompact).toEqual(goneLegacy);
  for (const one of [...fromLegacy.details.printings, ...goneLegacy.printings]) {
    expect(one).toMatchObject({ setCode: "clu", shopCount: 2 });
    expect(one).not.toHaveProperty("listings");
  }
  const { details } = fromLegacy;
  expect(details).not.toHaveProperty("rulings");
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
