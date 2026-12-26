import type { CardFound, PrintingShop, StockLine } from "@localcardboard/contracts";
import { Profiler } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { sampleCard, sampleContacts } from "../app/card-details/samples";
import { CardText, ManaCost, MarketPrices } from "../components/ui/card-modal/card-info";
import {
  type CardDetails,
  type CardModalProps,
  CardProvider,
  useCardFace,
} from "../components/ui/card-modal/context";
import {
  filterOptions,
  label,
  matchingShops,
  NO_FILTERS,
  summary,
} from "../components/ui/card-modal/listings";
import { Printings } from "../components/ui/card-modal/printings";
import { Shops } from "../components/ui/card-modal/shops";
import { askApi } from "./ask-api";
import { draw, found, openCardOnce } from "./tiny-browser";

beforeEach(() => vi.stubGlobal("localStorage", { getItem: () => null }));

function bolt(printing: Partial<CardFound["printing"]> = {}): CardDetails {
  const sample = sampleCard("bolt");
  if (sample.status !== "found") throw new Error("The sample is missing");
  return { ...sample.details, printing: { ...sample.details.printing, ...printing } };
}

// What a player reads beside the card, with each element's text set apart.
function read(details: CardDetails, props: Partial<CardModalProps> = {}) {
  const html = renderToStaticMarkup(
    <CardProvider
      details={details}
      printings={details.printings}
      printing={details.printing.scryfallId}
      status="ready"
      link="/"
      onRetry={() => {}}
      onPrintingChange={() => {}}
      onClose={() => {}}
      {...props}
    >
      <MarketPrices />
      <Shops />
    </CardProvider>,
  );
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

const line = (details: Partial<StockLine>): StockLine => ({
  finish: "nonfoil",
  condition: "near_mint",
  language: "en",
  inStock: true,
  quantity: 1,
  shopPrice: null,
  lastUpdated: "2026-12-01T00:00:00.000Z",
  ...details,
});
const shop = (name: string, ...lines: StockLine[]): PrintingShop => ({
  slug: name,
  name,
  openNow: "unknown",
  goPath: "/api/go?shop=a",
  lines,
});

it("shows a market price for each finish and never turns a missing one into zero", () => {
  const text = read(bolt());
  expect(text).toContain("Market price, nonfoil $1.20");
  expect(text).toContain("Market price, foil $— Price unknown");
  expect(text).toContain("TCGplayer, from MTGJSON, Dec 21, 2026");
  expect(text).not.toContain("$0");
});

it("drops a removed finish and its market price, and keeps shop prices", () => {
  const market = { price: "9.99", priceDate: "2026-12-21" };
  const before = read(bolt({ marketPrices: { nonfoil: market, foil: market } }));
  const after = read(
    bolt({ finishes: ["nonfoil"], marketPrices: { nonfoil: market, foil: market } }),
  );
  expect(before).toContain("Market price, foil");
  expect(after).not.toContain("Market price, foil");
  expect(after).toContain("$1.50–$111.11");
});

it("shows an unknown market price for a shop's finish that the printing doesn't list", () => {
  const market = { price: "9.99", priceDate: "2026-12-21" };
  const details = bolt({ finishes: ["foil"], marketPrices: { nonfoil: market, foil: market } });
  // The modal opens with these filters, and nothing here can click one.
  const chosen = vi.spyOn(NO_FILTERS, "finish", "get").mockReturnValue(["nonfoil"]);
  const text = read(details);
  chosen.mockRestore();
  expect(text).toContain("Market price, nonfoil $— Price unknown");
  expect(text).not.toMatch(/doesn’t come in|9\.99|TCGplayer/);
  expect(text).toContain("Moderately Played, nonfoil");
  expect(text).toContain("$1.50");

  // The shop still has that copy while another filter hides it.
  const hidden = vi.spyOn(NO_FILTERS, "finish", "get").mockReturnValue(["nonfoil"]);
  const played = vi.spyOn(NO_FILTERS, "condition", "get").mockReturnValue(["heavily_played"]);
  const filtered = read(details);
  hidden.mockRestore();
  played.mockRestore();
  expect(filtered).toContain("Your filters hide every listing");
  expect(filtered).toContain("Market price, nonfoil $— Price unknown");
  expect(filtered).not.toContain("doesn’t come in");

  // Choosing a finish the printing lists as well keeps both.
  const both = vi.spyOn(NO_FILTERS, "finish", "get").mockReturnValue(["nonfoil", "foil"]);
  const together = read(details);
  both.mockRestore();
  expect(together).toContain("Market price, nonfoil $— Price unknown");
  expect(together).toContain("Market price, foil $9.99");
});

it("says a printing doesn't come in a chosen finish that no shop reports either", () => {
  const market = { price: "9.99", priceDate: "2026-12-21" };
  const details = {
    ...bolt({ finishes: ["foil"], marketPrices: { foil: market } }),
    shops: [shop("Lantern Games", line({ finish: "foil" }))],
  };
  const chosen = vi.spyOn(NO_FILTERS, "finish", "get").mockReturnValue(["nonfoil"]);
  const text = read(details);
  chosen.mockRestore();
  expect(text).toContain("This printing doesn’t come in nonfoil.");
  expect(text).not.toContain("Market price");

  // A chosen finish that does exist shows alone.
  const both = vi.spyOn(NO_FILTERS, "finish", "get").mockReturnValue(["nonfoil", "foil"]);
  const together = read(details);
  both.mockRestore();
  expect(together).toContain("Market price, foil $9.99");
  expect(together).not.toMatch(/nonfoil \$|doesn’t come in/);
});

it("makes no claim about stock when a printing fails to load", () => {
  const text = read(bolt(), { printing: "another", status: "failed" });
  expect(text).toContain("This printing didn’t load");
  expect(text).toContain("Try again");
  expect(text).not.toMatch(/No shop|Market price|Lantern/);
});

it("opens when the browser blocks site storage", () => {
  const blocked = () => {
    throw new DOMException("Blocked", "SecurityError");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
  expect(read(bolt())).toContain("Lantern Games");
});

it("labels made-up stock, even while a shop's listings are folded, and says how many shops have reported", () => {
  const madeUp = [line({ madeUp: true }), line({ finish: "foil", madeUp: true })];
  expect(read({ ...bolt(), shops: [shop("Folded", ...madeUp)] })).toContain(
    "2 listings · 2 copies Includes made-up stock",
  );
  const text = read(bolt());
  expect(text).toContain("Made-up stock");
  expect(text).toContain("7 of 9 shops have reported stock. Stock at the others is unknown.");
});

it("matches one listing against every filter and sorts unknown prices last", () => {
  const shops = [
    shop("Unpriced", line({ finish: "foil" })),
    shop("Dear", line({ finish: "foil", shopPrice: "10.00" }), line({ shopPrice: "1.00" })),
    shop("Cheap", line({ finish: "foil", shopPrice: "9.50" })),
    shop("Split", line({ finish: "foil", condition: "damaged" }), line({ shopPrice: "0.10" })),
  ];
  const filters = { ...NO_FILTERS, finish: ["foil"], condition: ["near_mint"] };
  const found = matchingShops(shops, filters, "price");
  expect(found.map(({ name }) => name)).toEqual(["Cheap", "Dear", "Unpriced"]);
  expect(found[1]?.lines).toHaveLength(1);
});

it("keeps a chosen filter on offer when the next printing has nothing for it", () => {
  const chosen = { ...NO_FILTERS, finish: ["etched"], language: ["ja"] };
  expect(filterOptions([], ["nonfoil"], chosen)).toEqual({
    finish: ["nonfoil", "etched"],
    condition: [],
    language: ["ja"],
  });
});

it("never guesses at unknown counts or prices", () => {
  expect(summary([line({ quantity: 2 }), line({ quantity: null })])).toEqual({
    count: "2 listings · In stock",
    range: false,
    unpriced: undefined,
  });
  expect(summary([line({ shopPrice: "2.00" }), line({ shopPrice: "10.00" }), line({})])).toEqual({
    count: "3 listings · 3 copies",
    range: "$2.00–$10.00",
    unpriced: "1 without a price",
  });
});

// Chrome knows fewer languages than Node. Chromium 159 gives these codes back as they are.
it("names every language a card can be printed in, in Chrome too", () => {
  const unknown = new Set(["grc", "qya", "dw", "tlh"]);
  const { of } = Intl.DisplayNames.prototype;
  const names = vi.spyOn(Intl.DisplayNames.prototype, "of");
  onTestFinished(() => names.mockRestore());
  names.mockImplementation(function (this: Intl.DisplayNames, code) {
    return unknown.has(code) ? code : of.call(this, code);
  });
  const languages = askApi("scryfall/languages", "api.scryfallLanguages") as string[];
  expect(languages.filter((code) => label("language", code) === code)).toEqual([]);
});

it("mounts folded shop listings only when expanded and keeps action/price triggers lightweight", async () => {
  const details = bolt();
  const page = await draw(
    <CardProvider
      details={details}
      printings={details.printings}
      printing={details.printing.scryfallId}
      status="ready"
      contacts={sampleContacts}
      link="/"
      onRetry={() => {}}
      onPrintingChange={() => {}}
      onClose={() => {}}
    >
      <Shops />
    </CardProvider>,
  );
  onTestFinished(page.close);

  // Folded multi-listing shop (Lantern Games) doesn't mount hidden Listing rows until toggled open.
  expect(page.page.textContent).not.toContain("Near Mint, nonfoil");
  expect(page.page.textContent).toContain("3 listings · In stock");

  // Shop actions render a plain menu button with ARIA state before any Menu popup is opened.
  const more = page.page.all().find((el) => {
    const props = el.props as Record<string, unknown>;
    return el.tagName === "BUTTON" && props["aria-label"] === "More for Lantern Games";
  });
  const moreProps = more?.props as Record<string, unknown> | undefined;
  expect(moreProps?.["aria-haspopup"]).toBe("menu");
  expect(moreProps?.["aria-expanded"]).toBe(false);

  // Expanding Lantern Games' fold mounts its listings on demand.
  const fold = page.page.all().find((el) => el.tagName === "DETAILS")!;
  (fold as unknown as { open: boolean }).open = true;
  (fold.props.onToggle as unknown as (event: { currentTarget: { open: boolean } }) => void)({
    currentTarget: { open: true },
  });
  await page.wait();
  expect(page.page.textContent).toContain("Near Mint, nonfoil");
  expect(page.page.textContent).toContain("Lightly Played, foil");
  expect(page.page.textContent).toContain("Damaged, nonfoil");
});

it("isolates double-faced card flips and shop contact updates from unrelated subtrees", async () => {
  const base = bolt();
  const urls = {
    thumb: "https://img.test/t",
    grid: "https://img.test/g",
    display: "https://img.test/d",
  };
  const details: CardDetails = {
    ...base,
    printing: {
      ...base.printing,
      images: [
        { face: 0, name: "Front", urls },
        { face: 1, name: "Back", urls },
      ],
    },
    faces: [
      { ...base.card, name: "Front", artist: "A", flavorText: null },
      { ...base.card, name: "Back", artist: "B", flavorText: null },
    ] as unknown as CardFound["faces"],
  };

  let shopsRenders = 0;
  let marketRenders = 0;
  let turnFace: (() => void) | undefined;
  const TurnBridge = () => {
    turnFace = useCardFace().turn;
    return null;
  };

  const page = await draw(
    <CardProvider
      details={details}
      printings={details.printings}
      printing={details.printing.scryfallId}
      status="ready"
      contacts={sampleContacts}
      link="/"
      onRetry={() => {}}
      onPrintingChange={() => {}}
      onClose={() => {}}
    >
      <TurnBridge />
      <ManaCost />
      <Printings>
        <CardText className="" />
      </Printings>
      <Profiler
        id="market"
        onRender={() => {
          marketRenders++;
        }}
      >
        <MarketPrices />
      </Profiler>
      <Profiler
        id="shops"
        onRender={() => {
          shopsRenders++;
        }}
      >
        <Shops />
      </Profiler>
    </CardProvider>,
  );
  onTestFinished(page.close);

  expect(shopsRenders).toBe(1);
  expect(marketRenders).toBe(1);
  expect(page.page.textContent).toContain("Front");

  turnFace!();
  await page.wait();
  expect(page.page.textContent).toContain("Back");
  // Neither Shops nor MarketPrices subscribes to CardFaceContext, so neither re-renders on flip.
  expect(shopsRenders).toBe(1);
  expect(marketRenders).toBe(1);
});

it("resolves scroll settle in O(1) layout reads across many printings", async () => {
  const ids = Array.from({ length: 144 }, (_, i) => `p-${i}`);
  const page = await openCardOnce("/?card=bolt&printing=p-0", { strip: true });
  page.asked[0]!.answer(found("p-0", ids));
  await page.wait();

  const strip = page.strip();
  let offsetLeftReads = 0;
  const proto = Object.getPrototypeOf(strip) as Record<string, unknown>;
  const desc = Object.getOwnPropertyDescriptor(proto, "offsetLeft")!;
  Object.defineProperty(proto, "offsetLeft", {
    configurable: true,
    get() {
      offsetLeftReads++;
      return desc.get!.call(this);
    },
  });
  onTestFinished(() => {
    Object.defineProperty(proto, "offsetLeft", desc);
  });

  strip.props.onTouchStart!();
  strip.scrollLeft = 72 * strip.clientWidth;
  offsetLeftReads = 0;
  strip.props.onScroll!();
  await page.wait(120);

  expect(page.shown().printing).toBe("p-72");
  expect(offsetLeftReads).toBeLessThanOrEqual(8);
});
