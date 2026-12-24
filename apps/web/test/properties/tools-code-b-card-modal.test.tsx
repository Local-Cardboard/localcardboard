import type { CardFound, Finish, PrintingShop, StockLine } from "@localcardboard/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleCard } from "../../app/card-details/samples";
import { MarketPrices } from "../../components/ui/card-modal/card-info";
import { CardProvider } from "../../components/ui/card-modal/context";
import { type Filters, NO_FILTERS } from "../../components/ui/card-modal/listings";

const FINISHES: Finish[] = ["nonfoil", "foil", "etched"];
const PRICES = { nonfoil: "1.11", foil: "2.22", etched: "3.33" };

const subsets = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => FINISHES.filter((_, n) => bits & (1 << n)));
/** Every way to choose finishes one after another. */
const choices = (left = FINISHES): Finish[][] => [
  [],
  ...left.flatMap((first) =>
    choices(left.filter((one) => one !== first)).map((rest) => [first, ...rest]),
  ),
];

const sample = sampleCard("bolt");
if (sample.status !== "found") throw new Error("The sample is missing");
const { details } = sample;

const line = (finish: Finish, more: Partial<StockLine> = {}): StockLine => ({
  finish,
  condition: "near_mint",
  language: "en",
  inStock: true,
  quantity: 1,
  shopPrice: "9.99",
  lastUpdated: "2026-12-01T00:00:00.000Z",
  ...more,
});
const shop = (slug: string, lines: StockLine[]): PrintingShop => ({
  slug,
  name: slug,
  openNow: "unknown",
  goPath: `/api/go?shop=${slug}`,
  lines,
});

let filters: Filters;

// The modal opens with these filters, and nothing here can click one.
beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  filters = { finish: [], condition: [], language: [] };
  for (const name of ["finish", "condition", "language"] as const)
    vi.spyOn(NO_FILTERS, name, "get").mockImplementation(() => filters[name]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The market prices the modal shows, as "foil $2.22", or what it says instead. */
function read(printing: Partial<CardFound["printing"]>, shops: PrintingShop[], chosen: Filters) {
  filters = chosen;
  const shown = { ...details, printing: { ...details.printing, ...printing }, shops };
  const html = renderToStaticMarkup(
    <CardProvider
      details={shown}
      printings={shown.printings}
      printing={shown.printing.scryfallId}
      status="ready"
      link="/"
      onRetry={() => {}}
      onPrintingChange={() => {}}
      onClose={() => {}}
    >
      <MarketPrices />
    </CardProvider>,
  );
  const text = (part: string) =>
    part
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  return {
    prices: [...html.matchAll(/<dt.*?<\/dd>/g)].map(([part]) =>
      text(part).replace("Market price, ", ""),
    ),
    says: /doesn’t come in ([^.]*)\./.exec(text(html))?.[1],
  };
}

const only = (finish: Finish[], more: Partial<Filters> = {}): Filters => ({
  finish,
  condition: [],
  language: [],
  ...more,
});

describe("the card modal's market prices, for every set of finishes", { timeout: 60_000 }, () => {
  // Bugs: the modal said a printing doesn't come in a finish right above a shop's copy in it,
  // left that finish out beside another chosen one, and priced a finish nobody has (#1167).
  it("prices exactly the chosen finishes that the printing lists or a shop reports", () => {
    for (const listed of subsets)
      for (const reported of subsets)
        for (const chosen of subsets)
          for (const priced of subsets) {
            const marketPrices = Object.fromEntries(
              priced.map((one) => [one, { price: PRICES[one], priceDate: "2026-12-21" }]),
            );
            const shops = reported.map((finish) => shop(finish, [line(finish)]));
            const exists = (one: Finish) => listed.includes(one) || reported.includes(one);
            const wanted =
              chosen.length === 0
                ? listed
                : FINISHES.filter((one) => chosen.includes(one) && exists(one));
            const known = (one: Finish) => listed.includes(one) && priced.includes(one);
            expect(
              read({ finishes: listed, marketPrices }, shops, only(chosen)),
              JSON.stringify({ listed, reported, chosen, priced }),
            ).toEqual({
              prices: wanted.map(
                (one) => `${one} ${known(one) ? `$${PRICES[one]}` : "$— Price unknown"}`,
              ),
              // With no finishes listed, card data is missing, so the modal claims nothing.
              says: wanted.length === 0 && listed.length > 0 ? chosen.join(" or ") : undefined,
            });
          }
  });

  it("shows the same in any order of choosing, whatever other filters hide and shops share", () => {
    const marketPrices = { foil: { price: PRICES.foil, priceDate: "2026-12-21" } };
    const others: Partial<Filters>[] = [
      { condition: ["damaged"], language: ["ja"] },
      { condition: ["near_mint"], language: ["en"] },
    ];
    for (const listed of subsets)
      for (const reported of subsets)
        for (const chosen of choices()) {
          const printing = { finishes: listed, marketPrices };
          const apart = reported.map((finish) => shop(finish, [line(finish)]));
          const together = [
            shop("empty", []),
            shop(
              "all",
              [...reported, ...reported].map((finish, n) =>
                line(finish, n % 2 ? { language: "ja" } : {}),
              ),
            ),
          ];
          const inOrder = FINISHES.filter((one) => chosen.includes(one));
          const plain = read(printing, apart, only(chosen));
          expect(plain.prices).toEqual(read(printing, apart, only(inOrder)).prices);
          for (const [n, other] of others.entries())
            expect(
              read(printing, n % 2 ? together : apart, only(chosen, other)),
              JSON.stringify({ listed, reported, chosen, other }),
            ).toEqual(plain);
        }
  });
});
