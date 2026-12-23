// Laws the website's card details should keep and don't yet. Each test states the right
// behaviour, so it turns red when someone fixes it. Then drop its `.fails`.
import type { PrintingShop } from "@localcardboard/contracts";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type CardReply, loadCard } from "../../app/card-details/load";
import { sampleCard } from "../../app/card-details/samples";
import { OpenCard } from "../../app/open-card";
import type { CardModalProps } from "../../components/ui/card-modal/context";

// The modal draws nothing here and only keeps what it was last given.
let shown: CardModalProps;
vi.mock("../../components/ui/card-modal", () => ({
  CardModal: (props: CardModalProps) => {
    shown = props;
    return null;
  },
}));

const API = "https://api.test";
const CARD = "4457ed35-7c10-48c8-9776-456485fdf070";

function sample(card: string, printing?: string) {
  const reply = sampleCard(card, printing);
  if (reply.status !== "found") throw new Error("The sample is missing");
  return reply.details;
}

describe("a card reply", () => {
  // The page would ask the website for a path. No component shows a side's own picture yet.
  it.fails("gives the browser each side's own picture as a full address", async () => {
    const details = sample("bolt");
    const urls = { thumb: "/i/t.webp", grid: "/i/g.webp", display: "/i/d.webp" };
    const image = { face: 0, name: details.card.name, urls };
    const face = { ...details.card, artist: null, flavorText: null, image };
    vi.stubGlobal("fetch", async () => Response.json({ ...details, faces: [face] }));
    const reply = await loadCard({ card: CARD }, API);
    vi.unstubAllGlobals();
    if (reply.status !== "found") throw new Error(`The card is ${reply.status}`);
    const given = Object.values(reply.details.faces[0]!.image!.urls);
    expect(given).toEqual(Object.values(urls).map((path) => API + path));
  });
});

describe("a card link", () => {
  // The API answers bad-request when either ID is damaged (apps/api/test/proofs/updater-alerts.test.ts).
  // The modal then says "We couldn't find that card", although it could show the card's printings.
  it.fails("finds its card when only its printing's ID was cut short", async () => {
    const isId = (text: string | null) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(text!);
    vi.stubGlobal("fetch", async (address: URL) => {
      const printing = address.searchParams.get("printing");
      if (isId(address.pathname.split("/").at(-1)!) && (printing === null || isId(printing)))
        return Response.json(sample("bolt"));
      return Response.json({ ok: false, refusal: "bad-request" }, { status: 400 });
    });
    const replies = [await loadCard({ card: CARD }, API)];
    for (const printing of [CARD, CARD.slice(0, 18), "x"])
      replies.push(await loadCard({ card: CARD, printing }, API));
    vi.unstubAllGlobals();
    expect(replies.map(({ status }) => status)).not.toContain("missing");
  });
});

describe("the card modal's list of printings", () => {
  const first = sample("bolt");
  const [one, other] = first.printings;
  const later = sample("bolt", other!.scryfallId);
  const shops: PrintingShop[] = later.shops.slice(0, 1);

  // The list loads while no shop has the second printing. One reports it, and the player
  // chooses it.
  beforeAll(async () => {
    const listed = [one!, { ...other!, shopCount: 0, listings: [] }];
    const replies: CardReply[] = [
      { status: "found", details: { ...first, printings: listed } },
      { status: "found", details: { ...later, shops } },
    ];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const quiet = { addEventListener() {}, removeEventListener() {} };
    const document = { nodeType: 9, activeElement: null, ...quiet };
    const browser = {
      document,
      window: globalThis,
      HTMLIFrameElement: class {},
      location: new URL(`https://web.test/?card=${CARD}`),
      history: { state: null, replaceState() {} },
      fetch: async (address: string) =>
        Response.json(address.startsWith("/shop-contacts") ? {} : replies.shift()),
    };
    for (const [name, value] of Object.entries(browser)) vi.stubGlobal(name, value);
    const page = { nodeType: 1, tagName: "MAIN", nodeName: "MAIN", ownerDocument: document };
    const root = createRoot(Object.assign(page, quiet, { textContent: "" }) as unknown as Element);
    /** Lets React, the modal's timers and its requests finish. */
    const settle = async () => {
      for (let turn = 0; turn < 20; turn++) {
        await new Promise((next) => setImmediate(next));
        vi.advanceTimersByTime(20);
      }
    };
    const asked = new URLSearchParams({ card: CARD }) as never;
    const modal = createElement(OpenCard, { cards: [], mode: "live" });
    const placed = createElement(SearchParamsContext, { value: asked }, modal);
    root.render(createElement(AppRouterContext, { value: { replace() {} } as never }, placed));
    await settle();
    shown.onPrintingChange(other!.scryfallId);
    await settle();
    root.unmount();
    await settle();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(shown).toMatchObject({ status: "ready", printing: other!.scryfallId });
    expect(shown.details!.shops).toEqual(shops);
  });

  // It says "None reported" beside that shop's price.
  it.fails("counts the shops the modal shows for the chosen printing", () => {
    const entry = shown.printings.find(({ scryfallId }) => scryfallId === shown.printing)!;
    expect(entry.shopCount).toBe(shops.length);
  });
});
