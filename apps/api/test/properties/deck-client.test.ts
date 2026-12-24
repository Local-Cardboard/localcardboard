import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardTrip } from "../../../../docs/api/card-trip";

// The example client against made-up replies: every refusal the site gives with every
// kind of wait, at a read and at the deck check, so no input is left to chance.

const site = "http://localhost";
const shop = "test-midtown";
const marker = "5d0c1f6e-2b7a-4c93-9e58-0a4b6c8d1e2f";
const cardKey = "00000000-0000-4000-8000-000000000001";
const scryfallId = "00000000-0000-4000-8000-000000000002";
const copy = { finish: "nonfoil", condition: "near_mint", language: "en", shopPrice: "2.01" };
const card = {
  ok: true,
  card: { cardKey },
  printing: { scryfallId, images: [] },
  faces: [],
  shops: [{ slug: shop, lines: [copy] }],
  printings: [{ scryfallId }],
  offer: {
    status: "unchanged",
    shop,
    previousPrice: "2.01",
    currentPrice: "2.01",
    matches: [{ ...copy, scryfallId, setCode: "lea", collectorNumber: "161", goPath: "/api/go" }],
  },
};
const search = {
  ok: true,
  warnings: [],
  cards: [{ cardKey, printing: { scryfallId }, shops: [{ slug: shop, lowestShopPrice: "2.01" }] }],
};
const answers: Record<string, unknown> = {
  shops: { ok: true, shops: [{ slug: shop, phone: marker }] },
  suggest: { ok: true, mode: "name", names: [{ name: "Lightning Bolt", cardKey }] },
  cards: card,
  printings: card,
  search,
};

const REFUSALS = [
  ...[
    "too-long",
    "nul-character",
    "empty",
    "all-ignored",
    "option-in-brackets",
    "unpaired-bracket",
  ],
  ...["too-slow", "unreadable-list", "unreadable-place", "unreadable-link", "bad-request"],
  ...["invalid-cursor", "not-found", "not-found-or-private", "private", "printing-unavailable"],
  ...["already-submitted", "too-large", "mismatch", "shape", "upstream-too-large", "aborted"],
  ...["trouble", "busy", "timed-out", "paused", "upstream-busy", "unconfigured", "unavailable"],
];
const WAITS = [undefined, 0, 1, 4, 5, 6, 900];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The trip when `step` is refused twice in a row, and how often the client asked it.
async function refusedAt(step: string, refusal: string, retryAfterSeconds?: number) {
  const refused = (message: string) => ({
    ok: false,
    refusal,
    message,
    ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
  });
  let asked = 0;
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const route = new URL(input).pathname.split("/")[2]!;
    const reply = route === step ? refused(asked++ === 0 ? "first" : "again") : answers[route];
    return Response.json(reply, { status: route === step ? 503 : 200 });
  });
  const trip = cardTrip(site, shop, marker);
  await vi.advanceTimersByTimeAsync(5_000);
  return { asked, shown: await trip, first: refused("first"), again: refused("again") };
}

describe("the example client", () => {
  it.each([
    ["sends a deck again only after busy, as no check started, and a wait of 5 s or less", "deck"],
    ["reads a search again after any refusal with a wait of 5 s or less", "search"],
  ])("%s", async (_, step) => {
    for (const refusal of REFUSALS) {
      for (const wait of WAITS) {
        const { asked, shown, first, again } = await refusedAt(step, refusal, wait);
        const resent = wait !== undefined && wait <= 5 && (step !== "deck" || refusal === "busy");
        expect({ refusal, wait, asked }).toEqual({ refusal, wait, asked: resent ? 2 : 1 });
        expect(shown).toEqual({ step, ...(resent ? again : first) });
      }
    }
  });
});
