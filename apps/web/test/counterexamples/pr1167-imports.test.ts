// A law the card modal's data should keep and doesn't yet. Each test states the right
// behaviour, so it turns red when it is fixed. Then drop its `.fails`.
import { afterEach, expect, it, vi } from "vitest";
import { loadCard } from "../../app/card-details/load";
import { sampleCard } from "../../app/card-details/samples";

const API = "https://api.test";
const SYMBOL = "/api/set-symbols/clu.svg?v=0123abcd";

afterEach(() => {
  vi.unstubAllGlobals();
});

function sampleWithSymbols() {
  const sample = sampleCard("bolt");
  if (sample.status !== "found") throw new Error("The sample is missing");
  const { printing, printings } = sample.details;
  return {
    ...sample.details,
    printing: { ...printing, setSymbol: SYMBOL },
    printings: printings.map((one) => ({ ...one, setSymbol: SYMBOL })),
  };
}

const answerWith = (reply: object, status = 200) =>
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply, { status })));

// CardReply says that links and pictures are full addresses. A set symbol keeps the API's
// path, which the browser would ask the website for. The modal doesn't show symbols yet.
it.fails("gives the browser a full address for each set symbol", async () => {
  answerWith(sampleWithSymbols());
  const loaded = await loadCard({ card: "bolt" }, API);
  if (loaded.status !== "found") throw new Error(`The card is ${loaded.status}`);
  const { printing, printings } = loaded.details;
  const symbols = [printing, ...printings].map(({ setSymbol }) => setSymbol);
  expect(new Set(symbols)).toEqual(new Set([`${API}${SYMBOL}`]));
});

it.fails("gives one for each printing left when the link's printing is gone", async () => {
  const { printings } = sampleWithSymbols();
  const gone = { ok: false, refusal: "printing-unavailable", name: "Bolt", printings };
  answerWith({ ...gone, nextCursor: null }, 409);
  const loaded = await loadCard({ card: "bolt", printing: "old" }, API);
  if (loaded.status !== "gone") throw new Error(`The card is ${loaded.status}`);
  const symbols = loaded.printings.map(({ setSymbol }) => setSymbol);
  expect(new Set(symbols)).toEqual(new Set([`${API}${SYMBOL}`]));
});
