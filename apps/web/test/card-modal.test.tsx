import type { CardFound, PrintingShop, StockLine } from "@localcardboard/contracts";
import { memo, Profiler, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { sampleContacts } from "../app/card-details/samples";
import { Links, MarketPrices, RulesText } from "../components/ui/card-modal/card-info";
import { CopyMenu } from "../components/ui/card-modal/copy";
import {
  type CardDetails,
  type CardModalProps,
  CardProvider,
  type ModalPrinting,
  useCardFace,
} from "../components/ui/card-modal/context";
import { Printings } from "../components/ui/card-modal/printings";
import {
  filterOptions,
  label,
  matchingShops,
  NO_FILTERS,
  summary,
} from "../components/ui/card-modal/listings";
import { SelectedCard } from "../components/ui/card-modal/picture";
import { Shops } from "../components/ui/card-modal/shops";
import { askApi } from "./ask-api";
import { cardProps, sampleDetails } from "./card";
import { draw, line } from "./tiny-browser";

beforeEach(() => vi.stubGlobal("localStorage", { getItem: () => null }));

function bolt(printing: Partial<CardFound["printing"]> = {}): CardDetails {
  const details = sampleDetails("bolt");
  return { ...details, printing: { ...details.printing, ...printing } };
}

// What a player reads beside the card, with each element's text set apart.
function read(details: CardDetails, props: Partial<CardModalProps> = {}) {
  const html = renderToStaticMarkup(
    <CardProvider {...cardProps(details)} {...props}>
      <Shops />
    </CardProvider>,
  );
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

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

it("keeps a shop's price for a finish that the printing no longer lists", () => {
  expect(read(bolt({ finishes: ["nonfoil"] }))).toMatch(/Lantern Games from \$1\.50/);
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
  const folded = shop("Folded", ...madeUp);
  const single = shop("Single", line({ madeUp: true }));
  const mixed = read({ ...bolt(), shops: [folded, single, shop("Real", line({}))] });
  expect(mixed).toContain("2 listings, 2 copies Includes made-up stock");
  expect(mixed.match(/Made-up stock/g)).toHaveLength(1);
  expect(mixed).not.toContain("All of this stock");
  // When all of it is, one line above the shops says so instead.
  const text = read(bolt());
  expect(text).toMatch(/All of this stock is made up for testing\..*Lantern Games/);
  expect(text).not.toMatch(/Made-up stock|Includes/);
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
    count: "2 listings, in stock",
    range: false,
    unpriced: undefined,
  });
  expect(summary([line({ shopPrice: "2.00" }), line({ shopPrice: "10.00" }), line({})])).toEqual({
    count: "3 listings, 3 copies",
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

it("mounts folded shop listings only when expanded and links to each shop", async () => {
  const details = bolt();
  const page = await draw(
    <CardProvider {...cardProps(details)} contacts={sampleContacts}>
      <Shops />
    </CardProvider>,
  );
  onTestFinished(page.close);

  // Folded multi-listing shop (Lantern Games) doesn't mount hidden Listing rows until toggled open.
  expect(page.page.textContent).not.toContain("Near Mint, nonfoil");
  expect(page.page.textContent).toContain("3 listings, in stock");

  // Directions and the phone number are plain links. A shop without a number has no empty one.
  const links = page.page.all().filter(({ tagName }) => tagName === "A");
  const hrefs = links.map(({ props }) => String((props as Record<string, unknown>).href));
  expect(hrefs.filter((href) => href.startsWith("tel:"))).toEqual(["tel:9185550101"]);
  expect(hrefs.filter((href) => href.includes("/maps/dir/"))).toHaveLength(2);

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
    <CardProvider {...cardProps(details)} contacts={sampleContacts}>
      <TurnBridge />
      <SelectedCard />
      <RulesText />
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

it("isolates printings pagination updates from unrelated modal subtrees", async () => {
  const details = bolt();
  const baseProps = cardProps(details);
  const makeExtra = (n: number): ModalPrinting => ({
    ...details.printings[0]!,
    scryfallId: `extra-${n}`,
    collectorNumber: `${n}`,
    shopCount: 0,
  });

  const renders = {
    selectedCard: 0,
    shops: 0,
    market: 0,
    rules: 0,
    links: 0,
    copy: 0,
    printings: 0,
  };
  let setPage!: (next: { printings: ModalPrinting[]; more: boolean }) => void;

  const ModalSubtree = memo(function ModalSubtree() {
    return (
      <>
        <Profiler id="printings" onRender={() => void renders.printings++}>
          <Printings />
        </Profiler>
        <Profiler id="selected" onRender={() => void renders.selectedCard++}>
          <SelectedCard />
        </Profiler>
        <Profiler id="shops" onRender={() => void renders.shops++}>
          <Shops />
        </Profiler>
        <Profiler id="market" onRender={() => void renders.market++}>
          <MarketPrices />
        </Profiler>
        <Profiler id="rules" onRender={() => void renders.rules++}>
          <RulesText />
        </Profiler>
        <Profiler id="links" onRender={() => void renders.links++}>
          <Links />
        </Profiler>
        <Profiler id="copy" onRender={() => void renders.copy++}>
          <CopyMenu />
        </Profiler>
      </>
    );
  });

  function Harness() {
    const [pageState, setPageState] = useState({
      printings: details.printings,
      more: true,
    });
    setPage = setPageState;
    return (
      <CardProvider
        {...baseProps}
        printings={pageState.printings}
        more={pageState.more}
        contacts={sampleContacts}
      >
        <ModalSubtree />
      </CardProvider>
    );
  }

  const page = await draw(<Harness />);
  onTestFinished(page.close);

  expect(renders).toEqual({
    selectedCard: 1,
    shops: 1,
    market: 1,
    rules: 1,
    links: 1,
    copy: 1,
    printings: 1,
  });

  // Appending cursor pages updates Printings without re-rendering unrelated card modal subtrees.
  setPage({
    printings: [...details.printings, makeExtra(1), makeExtra(2)],
    more: true,
  });
  await page.wait();
  setPage({
    printings: [...details.printings, makeExtra(1), makeExtra(2), makeExtra(3)],
    more: false,
  });
  await page.wait();

  expect(renders.printings).toBe(3);
  expect(renders.selectedCard).toBe(1);
  expect(renders.shops).toBe(1);
  expect(renders.market).toBe(1);
  expect(renders.rules).toBe(1);
  expect(renders.links).toBe(1);
  expect(renders.copy).toBe(1);
});
