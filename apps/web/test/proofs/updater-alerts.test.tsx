// Claim: the modal's market prices follow one rule. They never deny a finish that exists, never
// price a finish the printing doesn't list and never hide a known price.
// Bounds: every set of listed finishes, finishes a shop reports, finishes with a market price and
// chosen finishes, out of the API's three: 8 x 8 x 8 x 8 = 4,096 states with LCB_PROOFS=full. A
// normal run takes two of the finishes: 256 states.
// Runs the real MarketPrices inside the real CardProvider (components/ui/card-modal).
import type { CardFound, Finish } from "@localcardboard/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vitest";
import { sampleCard } from "../../app/card-details/samples";
import { MarketPrices } from "../../components/ui/card-modal/card-info";
import { CardProvider } from "../../components/ui/card-modal/context";
import { NO_FILTERS } from "../../components/ui/card-modal/listings";

const full = process.env.LCB_PROOFS === "full";
const FINISHES: Finish[] = full ? ["nonfoil", "foil", "etched"] : ["nonfoil", "etched"];
const sets = Array.from({ length: 2 ** FINISHES.length }, (_, bits) =>
  FINISHES.filter((_, at) => bits & (1 << at)),
);
const PRICES = { nonfoil: "1.11", foil: "2.22", etched: "3.33" };

interface State {
  listed: Finish[];
  reported: Finish[];
  priced: Finish[];
  chosen: Finish[];
  rows: { finish: string; price: string }[];
  denied: boolean;
}
const states: State[] = [];

beforeAll(() => {
  const sample = sampleCard("bolt");
  if (sample.status !== "found") throw new Error("The sample is missing");
  const { details } = sample;
  const [shop] = details.shops;
  const [line] = shop!.lines;
  const nothing = () => {};
  // The modal opens with these filters, and nothing here can click one.
  let chosen: Finish[] = [];
  const filter = vi.spyOn(NO_FILTERS, "finish", "get").mockImplementation(() => chosen);
  vi.stubGlobal("localStorage", { getItem: () => null });
  for (const listed of sets) {
    for (const reported of sets) {
      for (const priced of sets) {
        const market = priced.map((finish) => [
          finish,
          { price: PRICES[finish], priceDate: "2026-12-21" },
        ]);
        const shown: CardFound = {
          ...details,
          printing: {
            ...details.printing,
            finishes: listed,
            marketPrices: Object.fromEntries(market),
          },
          shops: reported.map((finish) => ({ ...shop!, lines: [{ ...line!, finish }] })),
        };
        for (chosen of sets) {
          const html = renderToStaticMarkup(
            <CardProvider
              details={shown}
              printings={[]}
              printing={shown.printing.scryfallId}
              status="ready"
              link="/"
              onRetry={nothing}
              onPrintingChange={nothing}
              onClose={nothing}
            >
              <MarketPrices />
            </CardProvider>,
          );
          const rows = [...html.matchAll(/<dt[^>]*>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g)];
          states.push({
            listed,
            reported,
            priced,
            chosen,
            rows: rows.map(([, name, price]) => ({
              finish: name!.replace("Market price, ", ""),
              price: price!.replace(/<[^>]+>/g, ""),
            })),
            denied: html.includes("doesn’t come in"),
          });
        }
      }
    }
  }
  filter.mockRestore();
  vi.unstubAllGlobals();
  expect(states).toHaveLength(full ? 4096 : 256);
});

it("says a printing doesn't come in a finish only if neither it nor a shop has that finish", () => {
  const wrong = states.filter(({ listed, reported, chosen, denied }) => {
    const exists = chosen.some((finish) => listed.includes(finish) || reported.includes(finish));
    return denied !== (listed.length > 0 && chosen.length > 0 && !exists);
  });
  expect(wrong).toEqual([]);
});

it("shows each finish's own market price exactly when the printing lists that finish", () => {
  const wrong = states.filter(({ listed, priced, rows }) =>
    rows.some(({ finish, price }) => {
      const known = FINISHES.find((one) => one === finish)!;
      const has = listed.includes(known) && priced.includes(known);
      return has ? price !== `$${PRICES[known]}` : !price.startsWith("$—");
    }),
  );
  expect(wrong).toEqual([]);
});

// Without a filter, a finish that only a shop reports has no row, on purpose
// (card-modal.test.tsx, "drops a removed finish and its market price").
it("has one row for each listed finish, or for each chosen one the printing or a shop has", () => {
  const wrong = states.filter(({ listed, reported, chosen, rows }) => {
    const due =
      chosen.length === 0
        ? listed
        : chosen.filter((finish) => listed.includes(finish) || reported.includes(finish));
    return rows.map(({ finish }) => finish).join() !== due.join();
  });
  expect(wrong).toEqual([]);
});
