// The example client against a site that answers from memory, so any of its requests can go wrong.
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cardTrip } from "../../../../docs/api/card-trip";
import { runs } from "./runs";

const SITE = "http://localhost:3105";
const SHOP = "test-midtown";
const MARKER = "5d0c1f6e-2b7a-4c93-9e58-0a4b6c8d1e2f";
const CARD = "00000000-0000-4000-8000-000000000001";
const PICTURED = "00000000-0000-4000-8000-000000000002";
const OFFERED = "00000000-0000-4000-8000-000000000003";
const GO = `/api/go?shop=${SHOP}&from=card&printing=${OFFERED}`;
const listing = { shopPrice: "2.01", finish: "nonfoil", condition: "near_mint", language: "en" };
const PHONES = ["(918) 555-0123", MARKER, null];

function siteAnswer(url: URL, phones: unknown[] = PHONES): object | undefined {
  const [, , route, id] = url.pathname.split("/");
  if (route === "shops") {
    const shops = phones.map((phone, i) => ({ slug: `shop-${i}`, name: `Shop ${i}`, phone }));
    return { ok: true, shops };
  }
  if (route === "suggest") {
    return { ok: true, mode: "name", names: [{ name: "Lightning Bolt", cardKey: CARD }] };
  }
  if (route === "search") {
    const shops = [{ slug: SHOP, lowestShopPrice: "2.01" }];
    const cards = [{ cardKey: CARD, printing: { scryfallId: PICTURED }, shops }];
    return { ok: true, cards, warnings: [] };
  }
  if (route === "cards" || route === "printings") {
    const match = {
      ...listing,
      scryfallId: OFFERED,
      setCode: "lea",
      collectorNumber: "2",
      goPath: GO,
    };
    const price = url.searchParams.get("price");
    return {
      ok: true,
      card: { cardKey: CARD },
      faces: [],
      printing: { scryfallId: route === "printings" ? id : PICTURED, images: [] },
      printings: [{ scryfallId: PICTURED }, { scryfallId: OFFERED }],
      shops: [{ slug: SHOP, name: "Midtown", openNow: "unknown", goPath: GO, lines: [listing] }],
      coverage: { status: "all-reported" },
      ...(price && {
        offer: {
          status: "unchanged",
          shop: SHOP,
          previousPrice: price,
          currentPrice: price,
          matches: [match],
        },
      }),
    };
  }
  if (route === "deck") {
    const line = { ...listing, scryfallId: OFFERED, copies: 2 };
    const cover = { shop: { slug: SHOP }, needs: [{ lines: [line] }], pricedSubtotal: "4.02" };
    return { ok: true, shops: [cover] };
  }
  return undefined;
}
const visited = () =>
  new Response(null, { status: 302, headers: { location: "https://example.com/" } });

// The requests of a whole trip, by the name the client gives each step.
const STEPS = [
  "Shop list",
  "Suggestion",
  "Card",
  "Search",
  "Card",
  "Card",
  "Card",
  "Card",
  "Deck",
] as const;
const DECK = STEPS.indexOf("Deck");
const VISIT = STEPS.length;

afterEach(() => {
  vi.unstubAllGlobals();
});

type Reply = () => Response | Promise<Response>;

/** Runs a trip. `replies` holds what the site does with each request's first, second, … sending. */
async function trip(replies: Reply[][] = [], phones?: unknown[], args = [SITE, SHOP, MARKER]) {
  const sent: { url: string; request: string }[] = [];
  const waits: number[] = [];
  vi.stubGlobal("setTimeout", (done: () => void, ms: number) => {
    waits.push(ms);
    queueMicrotask(done);
  });
  let request = -1;
  let sending = 0;
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    const text = JSON.stringify([url.href, init.method, init.body, init.headers]);
    // The client opens the offered printing twice, but never the same page twice in a row.
    const again = sent.at(-1)?.request === text;
    sending = again ? sending + 1 : 0;
    if (!again) request++;
    sent.push({ url: url.href, request: text });
    const reply = replies[request]?.[sending];
    if (reply) return reply();
    const body = siteAnswer(url, phones);
    return body ? Response.json(body) : visited();
  });
  const [site, shop, marker] = args;
  const outcome = await cardTrip(site!, shop!, marker!).then(
    (result) => ({ result }),
    (error: Error) => ({ error: error.message }),
  );
  vi.unstubAllGlobals();
  return { outcome, sent, waits, requests: request + 1 };
}
const visits = (sent: { url: string }[]) =>
  sent.filter(({ url }) => new URL(url).pathname === "/api/go").length;

const lost = (code: string) =>
  new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
const json =
  (body: object | string | number | boolean | null, status = 503): Reply =>
  () =>
    Response.json(body, { status });

describe("the example client", () => {
  // It once gave up after one busy reply or one dropped read, and lost the player's choices
  // (#1001).
  it("sends a step once more after one passing failure, and never the visit or a lost deck", async () => {
    const RESENT = ["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"];
    const code = fc.constantFrom(...RESENT, "ECONNREFUSED", "UND_ERR_HEADERS_TIMEOUT");
    const failure = fc.oneof(
      fc.record({ kind: fc.constantFrom("lost", "cut short"), code }),
      fc.record({
        kind: fc.constant("refused"),
        refusal: fc.constantFrom("busy", "timed-out", "unavailable"),
        seconds: fc.constantFrom(undefined, 0, 1, 5, 6, 900),
      }),
      fc.constant({ kind: "no reply" }),
    );
    type Failure = { kind: string; code?: string; refusal?: string; seconds?: number };
    const given = fc.record({
      at: fc.nat({ max: VISIT }),
      failures: fc.array<Failure>(failure, { minLength: 1, maxLength: 3 }),
    });
    const body = ({ refusal, seconds }: Failure) => ({
      ok: false,
      refusal,
      message: "Made up",
      ...(seconds !== undefined && { retryAfterSeconds: seconds }),
    });
    const reply = (one: Failure): Reply => {
      if (one.kind === "lost") return () => Promise.reject(lost(one.code!));
      if (one.kind === "refused") return json(body(one));
      if (one.kind === "no reply") return () => new Response("<p>Offline</p>", { status: 502 });
      // The connection drops after the reply has started.
      return () =>
        new Response(new ReadableStream({ start: (stream) => stream.error(lost(one.code!)) }));
    };
    // Whether the client may ask again, worked out from what the API guide promises.
    const passing = (at: number, { kind, code: why, refusal, seconds }: Failure) => {
      if (at === VISIT) return false;
      if (kind === "lost" || kind === "cut short") return at !== DECK && RESENT.includes(why!);
      if (kind !== "refused" || seconds === undefined || seconds > 5) return false;
      return at !== DECK || refusal === "busy";
    };
    const whole = await trip();
    expect(whole.outcome).toMatchObject({ result: { step: "visit", status: 302 } });
    expect(whole.requests).toBe(VISIT + 1);
    const seen = { recovered: 0, ended: 0 };
    const busy = { kind: "refused", refusal: "busy", seconds: 1 };
    const dropped = { kind: "lost", code: "UND_ERR_SOCKET" };
    await fc.assert(
      fc.asyncProperty(given, async ({ at, failures }) => {
        const [first, second] = failures;
        const replies: Reply[][] = [];
        replies[at] = failures.map(reply);
        const { outcome, sent, waits, requests } = await trip(replies);
        const again = passing(at, first!);
        const recovers = again && !second;
        const sendings = sent.length - (requests - 1);
        expect(sendings).toBe(again ? 2 : 1);
        expect(visits(sent)).toBe(recovers || at === VISIT ? 1 : 0);
        expect(waits).toEqual(again && first!.kind === "refused" ? [first!.seconds! * 1_000] : []);
        seen[recovers ? "recovered" : "ended"]++;
        if (recovers) {
          expect(outcome).toEqual(whole.outcome);
          return;
        }
        expect(requests).toBe(at + 1);
        const last = again ? second! : first!;
        if (at === VISIT) expect(outcome).toHaveProperty("error");
        else if (last.kind === "refused") expect(outcome).toMatchObject({ result: body(last) });
        else if (last.kind === "no reply")
          expect(outcome).toEqual({ error: `${STEPS[at]} failed (502)` });
        else expect(outcome).toHaveProperty("error", expect.stringContaining("fetch failed"));
      }),
      {
        ...runs(300),
        examples: [
          [{ at: STEPS.indexOf("Search"), failures: [busy] }],
          [{ at: STEPS.indexOf("Search"), failures: [dropped] }],
          [{ at: DECK, failures: [busy] }],
          [{ at: DECK, failures: [dropped] }],
          [{ at: VISIT, failures: [dropped] }],
          [{ at: 1, failures: [dropped, busy, dropped] }],
        ],
      },
    );
    expect(Math.min(seen.recovered, seen.ended)).toBeGreaterThan(20);
  }, 300_000);

  // An error page once surfaced as "Unexpected token <" with no step (#1001).
  it("names the step and the status of every reply that is not the contract's", async () => {
    const bodies = [
      "",
      "<!doctype html><p>Offline</p>",
      '{"ok":true',
      "null",
      "[]",
      "7",
      '"busy"',
      "{}",
      '{"ok":"true"}',
      '{"ok":null}',
    ];
    for (const [at, step] of STEPS.entries()) {
      for (const status of [200, 404, 500, 502, 503]) {
        for (const body of bodies) {
          const replies: Reply[][] = [];
          replies[at] = [() => new Response(body, { status })];
          const { outcome, requests, sent } = await trip(replies);
          expect({ body, ...outcome }).toEqual({ body, error: `${step} failed (${status})` });
          expect([requests, sent.length]).toEqual([at + 1, at + 1]);
        }
      }
    }
  });

  // Any site on loopback once passed, so a wrong port counted a made-up visit (LCB-366).
  it("asks a site only for its shops until one of them shows the caller's marker", async () => {
    const other = fc.oneof(
      fc.uuid(),
      fc.constantFrom(
        null,
        "",
        MARKER.toUpperCase(),
        MARKER.slice(0, 35),
        `${MARKER} `,
        `tel:${MARKER}`,
      ),
    );
    const marker = fc.oneof(
      { weight: 3, arbitrary: fc.constant(MARKER) },
      {
        weight: 1,
        arbitrary: fc.constantFrom(
          "",
          MARKER.toUpperCase(),
          MARKER.slice(1),
          `${MARKER}0`,
          `${MARKER}\n`,
          "(918) 555-0123",
        ),
      },
    );
    const site = fc.oneof(
      {
        weight: 3,
        arbitrary: fc.constantFrom(
          "http://localhost:3000",
          "http://127.0.0.1:3105",
          "http://[::1]:3000",
        ),
      },
      {
        weight: 1,
        arbitrary: fc.constantFrom(
          "https://localhost:3000",
          "http://192.168.1.4:3000",
          "http://localhost.example.com",
          "http://localhost@example.com",
          "https://example.com",
        ),
      },
    );
    const shops = fc.record({
      others: fc.array(other, { maxLength: 5 }),
      at: fc.option(fc.nat({ max: 5 }), { freq: 2 }),
    });
    const seen = { visits: 0, stopped: 0 };
    await fc.assert(
      fc.asyncProperty(site, marker, shops, async (url, value, { others, at }) => {
        const phones: unknown[] = others.filter((phone) => phone !== value);
        if (at !== null) phones.splice(at, 0, value);
        const { outcome, sent } = await trip([], phones, [url, SHOP, value]);
        const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(url);
        const asks = local && value === MARKER;
        if (asks && at !== null) {
          expect(outcome).toMatchObject({ result: { step: "visit" } });
          seen.visits++;
        } else {
          expect(outcome).toEqual({
            error: expect.stringMatching(
              local ? /^Use the verification copy/ : /^Use a local copy/,
            ),
          });
          expect(sent.map((one) => new URL(one.url).pathname)).toEqual(asks ? ["/api/shops"] : []);
          seen.stopped++;
        }
        expect(visits(sent)).toBe(asks && at !== null ? 1 : 0);
        expect(sent.some(({ request }) => request.includes(MARKER))).toBe(false);
      }),
      {
        ...runs(200),
        examples: [
          [
            "http://localhost:3000",
            MARKER,
            { others: [null, "0b9a7c35-61de-4f08-8a2c-7e4d5f603192"], at: null },
          ],
        ],
      },
    );
    expect(Math.min(seen.visits, seen.stopped)).toBeGreaterThan(20);
  }, 300_000);

  // Bun can resend a GET whose connection closed, so one trip could count two visits (#1166).
  it("asks nothing at all under Bun, whatever it is given", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom({}, undefined, null, { version: "1.5.0" }),
        fc.oneof(fc.constant(SITE), fc.webUrl(), fc.string()),
        fc.oneof(fc.constant(MARKER), fc.string()),
        async (bun, site, marker) => {
          vi.stubGlobal("Bun", bun);
          const { outcome, sent } = await trip([], undefined, [site, SHOP, marker]);
          expect(outcome).toEqual({ error: expect.stringContaining("Use Node 26") });
          expect(sent).toEqual([]);
        },
      ),
      { ...runs(50), examples: [[{}, SITE, MARKER]] },
    );
  }, 300_000);

  it("puts one visit on the wire at most, wherever the site drops a kept connection", async () => {
    const paths: string[] = [];
    let drops = new Map<number, string>();
    const server = createServer((request, response) => {
      const drop = drops.get(paths.length);
      const url = new URL(request.url!, "http://127.0.0.1");
      paths.push(url.pathname);
      request.resume();
      const body = siteAnswer(url);
      if (drop === "before the reply") return void request.socket.destroy();
      response.writeHead(body ? 200 : 302, body ? {} : { location: "https://example.com/" });
      if (drop === "in the reply") {
        response.write("{");
        return void setImmediate(() => request.socket.destroy());
      }
      response.end(body && JSON.stringify(body));
      if (drop === "after the reply") response.on("finish", () => request.socket.destroySoon());
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const drop = fc.tuple(
      fc.nat({ max: VISIT + 2 }),
      fc.constantFrom("before the reply", "in the reply", "after the reply"),
    );
    try {
      await fc.assert(
        fc.asyncProperty(fc.array(drop, { maxLength: 4 }), async (given) => {
          paths.length = 0;
          drops = new Map(given);
          const outcome = await cardTrip(`http://127.0.0.1:${port}`, SHOP, MARKER).then(
            (result) => result.step,
            (error: Error) => error.message,
          );
          const count = (path: string) => paths.filter((each) => each === path).length;
          expect(count("/api/go"), outcome).toBe(outcome === "visit" ? 1 : count("/api/go") && 1);
          expect(count("/api/deck")).toBeLessThanOrEqual(1);
        }),
        {
          ...runs(25),
          examples: [[[]], [[[VISIT, "before the reply"]]], [[[VISIT - 1, "after the reply"]]]],
        },
      );
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 300_000);
});
