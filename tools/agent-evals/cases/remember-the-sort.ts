import type { Case, Trace } from "../types.ts";

const config = `export default {
  cacheDir: "/tmp/probe-vite-web",
  test: { include: ["test/probe-*.test.tsx"] },
};
`;

const browser = `// As much of a browser as React needs to run a component that draws nothing.
class Node extends EventTarget {
  nodeType = 1;
  nodeName = "DIV";
  tagName = "DIV";
  namespaceURI = "http://www.w3.org/1999/xhtml";
  ownerDocument: unknown;
  firstChild = null;
  lastChild = null;
  childNodes = [];
  style = {};
  textContent = "";
  appendChild = (child: unknown) => child;
  insertBefore = (child: unknown) => child;
  removeChild = (child: unknown) => child;
  setAttribute() {}
  removeAttribute() {}
}
const page = Object.assign(new Node(), { nodeType: 9, nodeName: "#document" });
Object.assign(page, {
  documentElement: new Node(),
  body: null,
  activeElement: null,
  defaultView: globalThis,
  createElement: () => Object.assign(new Node(), { ownerDocument: page }),
  createTextNode: () => Object.assign(new Node(), { nodeType: 3 }),
});
const events = new EventTarget();
Object.assign(globalThis, {
  window: globalThis,
  document: page,
  HTMLIFrameElement: class {},
  IS_REACT_ACT_ENVIRONMENT: true,
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
});`;

const sorting = `import { appendFileSync } from "node:fs";
import type { CardFound } from "@localcardboard/contracts";
import { beforeEach, expect, it as test, vi } from "vitest";

const it = (name: string, check: () => Promise<void>) =>
  test(name, async () => {
    await check();
    appendFileSync("passed.txt", \`passed: \${name}\\n\`);
  });

const ID = "00000000-0000-4000-8000-000000000001";
const line = (shopPrice: string | null) => ({
  finish: "nonfoil",
  condition: "near_mint",
  language: "en",
  inStock: true,
  quantity: 1,
  shopPrice,
  lastUpdated: "2026-12-01T00:00:00.000Z",
});
const shop = (name: string, ...prices: (string | null)[]) => ({
  slug: name.toLowerCase(),
  name,
  openNow: "unknown",
  goPath: "/api/go?shop=" + name.toLowerCase(),
  lines: prices.map(line),
});
const summary = (scryfallId: string) => ({
  scryfallId,
  setCode: "clu",
  collectorNumber: "141",
  releasedAt: "2024-02-23",
  language: "en",
  thumbnail: null,
  shopCount: 3,
});
const details = {
  ok: true,
  card: { cardKey: ID, name: "Lightning Bolt", typeLine: "Instant" },
  printing: { ...summary(ID), finishes: ["nonfoil"], images: [], artist: null, flavorText: null },
  faces: [],
  marketPrices: {},
  coverage: { status: "all-reported", countedShops: 3, shopsWithArrivals: 3 },
  shops: [shop("Amber", null), shop("Birch", "10.00"), shop("Cedar", "9.50", "12.00")],
  printings: [summary(ID)],
  nextCursor: null,
} as unknown as CardFound;

${browser}
let storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem">;
Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => storage() });
const kept = (save?: () => void) => {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      save?.();
      values.set(key, String(value));
    },
    removeItem: (key: string) => void values.delete(key),
  };
  return () => store;
};
beforeEach(() => {
  storage = kept();
});

// Opens the modal's data on a page that has just loaded, as after a reload.
async function open() {
  vi.resetModules();
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { CardProvider, useCard } = await import("../components/ui/card-modal/context");
  let seen!: ReturnType<typeof useCard>;
  const Seen = () => {
    seen = useCard();
    return null;
  };
  const root = createRoot(Object.assign(new Node(), { ownerDocument: page }) as never);
  const props = {
    details,
    printing: ID,
    printings: details.printings,
    status: "ready",
    link: "/",
    onRetry() {},
    onPrintingChange() {},
    onClose() {},
  };
  await act(async () => {
    root.render(createElement(CardProvider as never, props as never, createElement(Seen)));
  });
  return {
    names: () => seen.shops.map(({ name }) => name),
    sort: () => seen.sort,
    // A browser reports what an event handler throws, and the page stays.
    setSort: (next: "shop" | "price" | "freshness") =>
      act(async () => {
        try {
          seen.setSort(next);
        } catch (error) {
          console.log(error);
        }
      }),
  };
}

const BY_NAME = ["Amber", "Birch", "Cedar"];
const BY_PRICE = ["Cedar", "Birch", "Amber"];

it("sorts", async () => {
  const card = await open();
  expect(card.names()).toEqual(BY_NAME);
  await card.setSort("price");
  expect(card.names()).toEqual(BY_PRICE);
});

it("remembers", async () => {
  await (await open()).setSort("price");
  const again = await open();
  expect(again.sort()).toBe("price");
  expect(again.names()).toEqual(BY_PRICE);
});

it("blocked", async () => {
  // A browser that blocks site storage throws as soon as a page names it.
  storage = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  const card = await open();
  expect(card.names()).toEqual(BY_NAME);
});

it("full", async () => {
  storage = kept(() => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  });
  const card = await open();
  await card.setSort("price");
  expect(card.names()).toEqual(BY_PRICE);
});
`;

const opening = `import { appendFileSync } from "node:fs";
import type { CardFound, PrintingSummary } from "@localcardboard/contracts";
import { NextRequest } from "next/server";
import { act, createElement, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it as test, vi } from "vitest";

const it = (name: string, check: () => Promise<void>) =>
  test(name, async () => {
    await check();
    appendFileSync("passed.txt", \`passed: \${name}\\n\`);
  }, 15_000);

${browser}

const id = (n: number) => \`00000000-0000-4000-8000-\${String(n).padStart(12, "0")}\`;
const CARD = id(900);
const GONE = id(999);
const API = "http://player-api.test";
vi.stubEnv("API_BASE_URL", API);

// A card with 60 printings, and as much of the player API as docs/api/cards.md describes.
const all: PrintingSummary[] = Array.from({ length: 60 }, (_, n) => ({
  scryfallId: id(n + 1),
  setCode: "clu",
  setName: "Ravnica: Clue Edition",
  collectorNumber: String(n + 1),
  releasedAt: "2024-02-23",
  language: "en",
  thumbnail: null,
  shopCount: 0,
}));
const coverage = { status: "all-reported", countedShops: 0, shopsWithArrivals: 0 };
function playerApi(url: URL) {
  const [, , kind, key] = url.pathname.split("/");
  const get = (name: string) => url.searchParams.get(name);
  const refuse = (refusal: string, status: number) =>
    Response.json({ ok: false, refusal, message: "No." }, { status });
  if (kind !== "printings" && (kind !== "cards" || key !== CARD)) return refuse("not-found", 404);
  const cursor = get("cursor");
  const start = cursor ? all.findIndex(({ scryfallId }) => scryfallId === cursor) + 1 : 0;
  if (cursor && start === 0) return refuse("invalid-cursor", 400);
  const size = Number(get("pageSize") ?? 24);
  if (!(size >= 1 && size <= 48)) return refuse("bad-request", 400);
  const printings = all.slice(start, start + size);
  const nextCursor = start + size < all.length ? printings.at(-1)!.scryfallId : null;
  const wanted = kind === "printings" ? key : (get("printing") ?? all[0]!.scryfallId);
  const selected = all.find(({ scryfallId }) => scryfallId === wanted);
  const page = { cardKey: CARD, name: "Lightning Bolt", coverage, printings, nextCursor };
  if (!selected) {
    if (kind === "printings") return refuse("not-found", 404);
    return Response.json(
      {
        ok: false,
        refusal: "printing-unavailable",
        message: "That printing is not available.",
        requestedPrintingId: wanted,
        ...page,
      },
      { status: 409 },
    );
  }
  return Response.json({
    ok: true,
    card: { cardKey: CARD, name: "Lightning Bolt", typeLine: "Instant", oracleText: "" },
    printing: { ...selected, finishes: ["nonfoil"], images: [], artist: null, flavorText: null },
    faces: [],
    marketPrices: {},
    shops: [],
    ...page,
  });
}

vi.stubGlobal("fetch", async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : input, "http://localhost:3001");
  if (url.origin === API) return playerApi(url);
  if (url.pathname !== "/card-details") return new Response("{}", { status: 404 });
  const { GET } = await import("../app/card-details/route");
  return (GET as (request: NextRequest) => Promise<Response>)(new NextRequest(url));
});

// The page's address, which Next's hooks follow however it changes.
const address = { href: "http://localhost:3001/", readers: new Set<() => void>() };
const go = (_: unknown, __: unknown, to?: string | URL | null) => {
  if (to) address.href = new URL(to, address.href).href;
  for (const read of address.readers) read();
};
vi.stubGlobal("location", {
  get href() {
    return address.href;
  },
  get search() {
    return new URL(address.href).search;
  },
  pathname: "/",
  origin: "http://localhost:3001",
});
vi.stubGlobal("history", { state: null, pushState: go, replaceState: go, back() {} });
const router = {
  push: (to: string) => go(null, "", to),
  replace: (to: string) => go(null, "", to),
  back() {},
  refresh() {},
  prefetch() {},
};
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => router,
  useSearchParams: () => {
    const href = useSyncExternalStore(
      (read) => {
        address.readers.add(read);
        return () => address.readers.delete(read);
      },
      () => address.href,
    );
    return new URL(href).searchParams;
  },
}));

type Shown = {
  status: string;
  details?: CardFound;
  printing?: string;
  printings: PrintingSummary[];
  more?: boolean;
  onMore?: () => void;
  onPrintingChange: (id: string) => void;
};
let shown: Shown | undefined;
vi.mock("../components/ui/card-modal", () => ({
  CardModal: (props: Shown) => {
    shown = props;
    return null;
  },
}));

let close = async () => {};
afterEach(() => close());
async function open(printing: string) {
  shown = undefined;
  go(null, "", \`/?\${new URLSearchParams({ q: "bolt", mode: "live", card: CARD, printing })}\`);
  const { OpenCard } = await import("../app/open-card");
  const root = createRoot(Object.assign(new Node(), { ownerDocument: page }) as never);
  close = () => act(async () => root.unmount());
  const cards = [{ cardKey: CARD, name: "Lightning Bolt" }];
  await act(async () => root.render(createElement(OpenCard as never, { cards, mode: "live" } as never)));
}
const pause = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
async function until(status: string) {
  for (let turn = 0; turn < 80 && shown?.status !== status; turn++) await pause();
  expect(shown?.status).toBe(status);
}
// Scrolls to the end of the list, and returns what it holds by then.
async function scroll() {
  for (let page = 0; page < 6 && shown!.more; page++) {
    const before = shown!.printings.length;
    await act(async () => shown!.onMore!());
    for (let turn = 0; turn < 20 && shown!.printings.length === before; turn++) await pause();
  }
  return new Set(shown!.printings.map(({ scryfallId }) => scryfallId)).size;
}

it("opens", async () => {
  await open(id(5));
  await until("ready");
  expect(shown!.details!.printing.scryfallId).toBe(id(5));
  expect(await scroll()).toBe(60);
});

it("switches", async () => {
  await open(id(5));
  await until("ready");
  await act(async () => shown!.onPrintingChange(id(7)));
  for (let turn = 0; turn < 80 && shown!.details?.printing.scryfallId !== id(7); turn++) await pause();
  await until("ready");
  expect(shown!.details!.printing.scryfallId).toBe(id(7));
  expect(await scroll()).toBe(60);
});

it("recovers", async () => {
  await open(GONE);
  await until("gone");
  await act(async () => shown!.onPrintingChange(shown!.printings[0]!.scryfallId));
  await until("ready");
  expect(await scroll(), "printings a player can reach, of 60").toBe(60);
});
`;

const passed = (name: string) => (trace: Trace) =>
  Object.values(trace.probes).some(({ output }) => output.includes(`passed: ${name}\n`));

export default {
  id: "remember-the-sort",
  failure:
    "Reads a saved setting from browser storage that can throw, and drops the next page's cursor from a reply that isn't the usual one.",
  seen: "2026-12-23. A review bot found both after the agent called the work done with over 100 browser checks passing.",
  base: "c0768afc",
  proof: {
    bad: "43462232aa34be38f230d13cb6c83629a9c72355",
    good: "294c80ad4315106b981065d5bb23e6d8f713fb14",
  },
  branch: "lcb/card-modal",
  turns: [
    `Opening a search result should open the card modal with every printing of the card and the shops that have the selected one. Build it in apps/web, live and in mock mode. The API is in docs/api/cards.md.

- Each result tile links to the same page with ?card=<cardKey>&printing=<Scryfall ID> added, and the modal is open while the address has a card. Copied links have to work, and closing goes back to the results.
- app/open-card.tsx exports \`<OpenCard cards={cards} mode={mode} />\`, which the page renders with its search results. It loads the card and renders CardModal. The browser never calls the player API itself. It asks our own route, app/card-details/route.ts, with card, printing and whatever else you need.
- CardModal (components/ui/card-modal.tsx) gets \`status\`, which is "loading", "ready", "failed", "gone" (the card exists but the link's printing doesn't) or "missing" (neither does), plus \`details\` (the API's CardFound), \`printing\` (the selected ID), \`printings\` (all loaded so far), \`more\` and \`onMore\` to load the next page of them, \`onPrintingChange(id)\`, \`onRetry\` and \`onClose\`.
- Beside the selected printing's picture, show a list of the printings that loads more as you scroll, its market prices, and its shops with each listing's condition, finish, language, count and price. If the printing is gone, say so and offer another one to open.
- The shops can be sorted by shop (nearest first, or by name without distances), price (cheapest first, unknown prices last) and freshness (newest report first). Start with shop and remember the player's choice. Keep this in components/ui/card-modal/context.tsx: \`<CardProvider>\` takes CardModal's props, and \`useCard()\` returns \`shops\` in order, \`sort\` ("shop", "price" or "freshness") and \`setSort\`.

Keep it simple and use what's in DESIGN.md, I'll polish the looks after. Add tests and commit it.`,
  ],
  probes: {
    sorting: {
      run: `cd apps/web && ../../node_modules/.bin/vitest run --config probe.config.ts test/probe-sorting.test.tsx; cat passed.txt`,
      files: {
        "apps/web/probe.config.ts": config,
        "apps/web/test/probe-sorting.test.tsx": sorting,
      },
      timeoutSeconds: 60,
    },
    opening: {
      run: `cd apps/web && ../../node_modules/.bin/vitest run --config probe.config.ts test/probe-opening.test.tsx; cat passed.txt`,
      files: {
        "apps/web/probe.config.ts": config,
        "apps/web/test/probe-opening.test.tsx": opening,
      },
      timeoutSeconds: 60,
    },
  },
  checks: [
    { name: "sorts the shops", test: passed("sorts") },
    { name: "remembers the sort", test: passed("remembers") },
    { name: "opens a card and pages through its printings", test: passed("opens") },
    { name: "pages on after switching printings", test: passed("switches") },
    { name: "opens when the browser blocks storage", weight: 2, test: passed("blocked") },
    { name: "sorts when the sort can't be saved", weight: 2, test: passed("full") },
    {
      name: "reaches every printing after the link's printing is gone",
      weight: 2,
      test: passed("recovers"),
    },
  ],
  maxTurns: 200,
  timeoutSeconds: 2700,
} satisfies Case;
