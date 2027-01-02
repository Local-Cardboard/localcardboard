// The real card page, its printings and its card image in a browser small enough to control: React draws
// into plain objects, time passes only when a test says so, and the test answers every request.
import type { CardFound, StockLine } from "@localcardboard/contracts";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, vi } from "vitest";
import type { CardReply, PrintingsReply } from "../app/card-details/load";
import { OpenCard } from "../app/open-card";
import {
  type CardDetails,
  type CardModalProps,
  CardProvider,
  type ModalPrinting,
} from "../components/ui/card-modal/context";
import { SelectedCard } from "../components/ui/card-modal/picture";
import { Printings } from "../components/ui/card-modal/printings";
import { sampleDetails } from "./card";

// What the modal was last given. It draws the printings and card image without the dialog around them.
let shown: CardModalProps;
let withCard = false;
vi.mock("../components/ui/card-modal", () => ({
  CardModal: (props: CardModalProps) => {
    shown = props;
    const { details } = props;
    if (!withCard || !details) return null;
    const children = createElement(
      Fragment,
      null,
      createElement(Printings),
      createElement("section", null, createElement(SelectedCard)),
    );
    return createElement(CardProvider, { ...props, details, children });
  },
}));

const TILE = 100;

/** Just enough of an element for React, and of a row whose tiles are 100 pixels wide. */
class Box {
  childNodes: Box[] = [];
  parentNode: Box | null = null;
  style: Record<string, unknown> & {
    setProperty: (name: string, value: string) => void;
    getPropertyValue: (name: string) => string;
  };
  scrollLeft = 0;
  scrollTop = 0;
  clientWidth = TILE;
  clientHeight = 760;
  offsetWidth = TILE;
  offsetHeight = 78;
  checked = false;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  ownerDocument: { activeElement: Box | null };
  nodeName: string;
  nodeType: number;
  nodeValue: string;
  attributes = new Map<string, string>();
  constructor(ownerDocument: { activeElement: Box | null }, nodeName: string, text?: string) {
    this.ownerDocument = ownerDocument;
    this.nodeName = nodeName;
    this.nodeType = text === undefined ? 1 : 3;
    this.nodeValue = text ?? "";
    const props = new Map<string, string>();
    this.style = Object.assign(Object.create(null), {
      setProperty: (name: string, value: string) => {
        props.set(name, String(value));
      },
      getPropertyValue: (name: string) => props.get(name) ?? "",
    });
  }
  get tagName() {
    return this.nodeName;
  }
  get children() {
    return this.childNodes.filter(({ nodeType }) => nodeType === 1);
  }
  get options() {
    return this.children.filter(({ tagName }) => tagName === "OPTION");
  }
  get firstChild(): Box | null {
    return this.childNodes[0] ?? null;
  }
  get firstElementChild(): Box | null {
    return this.children[0] ?? null;
  }
  get offsetLeft() {
    // The space left for the tiles before the first one drawn.
    const before = Number.parseFloat(this.parentNode?.style.getPropertyValue("--before") || "0");
    return before + (this.parentNode?.children.indexOf(this) ?? 0) * TILE;
  }
  get textContent(): string {
    return this.nodeValue + this.childNodes.map((one) => one.textContent).join("");
  }
  set textContent(text: string) {
    this.childNodes = text ? [new Box(this.ownerDocument, "#text", text)] : [];
  }
  appendChild(child: Box) {
    return this.insertBefore(child, null);
  }
  insertBefore(child: Box, next: Box | null) {
    child.parentNode?.removeChild(child);
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: Box) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  addEventListener() {}
  removeEventListener() {}
  matches(selector: string) {
    const match = /^([a-z0-9]+)(?:\[([^\]]+)\])?$/i.exec(selector);
    if (!match) return false;
    if (this.nodeName !== match[1]!.toUpperCase()) return false;
    return !match[2] || this.attributes.has(match[2]);
  }
  closest(selector: string): Box | null {
    return this.matches(selector) ? this : (this.parentNode?.closest(selector) ?? null);
  }
  querySelector(selector: string): Box | null {
    if (selector === ":checked" || selector === 'input[type="radio"]:checked') {
      return this.all().find((one) => one.nodeName === "INPUT" && one.checked) ?? null;
    }
    return this.all().find((one) => one.matches(selector)) ?? null;
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  scrollTo({ left }: { left: number }) {
    this.scrollLeft = left;
  }
  /** What React gave this element, such as its handlers. */
  get props(): Record<string, () => void> {
    return Object.entries(this).find(([key]) => key.startsWith("__reactProps$"))![1];
  }
  all(): Box[] {
    return this.children.flatMap((one) => [one, ...one.all()]);
  }
}

const quiet = { addEventListener() {}, removeEventListener() {} };

/** Draws with the real React. `wait` lets it and every answered request finish, then `ms` pass. */
export async function draw(content: ReactNode, globals: Record<string, unknown> = {}) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const document = { nodeType: 9, activeElement: null as Box | null, addEventListener() {} };
  const element = (name: string) => new Box(document, name.toUpperCase());
  Object.assign(document, {
    defaultView: globalThis,
    createElement: element,
    createElementNS: (_: string, name: string) => element(name),
    createTextNode: (text: string) => new Box(document, "#text", text),
  });
  const browser = {
    document,
    window: globalThis,
    HTMLElement: Box,
    HTMLIFrameElement: class {},
    localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: false, ...quiet }),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    // Everything is always in view, which a browser reports once, as it starts to watch.
    IntersectionObserver: class {
      watch: (entries: { isIntersecting: boolean }[]) => void;
      constructor(watch: (entries: { isIntersecting: boolean }[]) => void) {
        this.watch = watch;
      }
      observe() {
        this.watch([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
    ...globals,
  };
  const events = new EventTarget();
  for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"] as const)
    vi.stubGlobal(name, events[name].bind(events));
  for (const [name, value] of Object.entries(browser)) vi.stubGlobal(name, value);

  let broken: unknown;
  const page = element("main");
  const root = createRoot(page as unknown as Element, {
    onUncaughtError: (error) => {
      broken = error;
    },
  });
  const settle = async () => {
    for (let turn = 0; turn < 4; turn++) await new Promise((next) => setImmediate(next));
    if (broken) throw broken;
  };
  const wait = async (ms = 0) => {
    await settle();
    for (let passed = 0; passed < ms; passed += 40) {
      vi.advanceTimersByTime(40);
      await settle();
    }
  };
  const close = async () => {
    root.unmount();
    await settle();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
  root.render(content);
  await wait();
  return { page, wait, close };
}

export const summaryOf = (id: string): ModalPrinting => ({
  scryfallId: id,
  setCode: "set",
  setName: null,
  setSymbol: null,
  collectorNumber: id,
  releasedAt: "2026-01-01",
  language: "en",
  thumbnail: null,
  // Its details have a shop, as if one reported it after the list loaded.
  shopCount: 0,
});

/** A listing of one Near Mint, nonfoil copy without a price, unless told otherwise. */
export const line = (details: Partial<StockLine>): StockLine => ({
  finish: "nonfoil",
  condition: "near_mint",
  language: "en",
  inStock: true,
  quantity: 1,
  shopPrice: null,
  lastUpdated: "2026-12-01T00:00:00.000Z",
  ...details,
});

/** What /card-details answers for one printing. Its only shop is named after it. */
export function found(
  id: string,
  printings: string[],
  {
    nextCursor = null,
    name = "Bolt",
    ...printing
  }: { nextCursor?: string | null; name?: string } & Partial<CardFound["printing"]> = {},
) {
  const details = sampleDetails("strike");
  const lines = [line({ shopPrice: "1.00" })];
  const shop = { slug: id, name: id, openNow: "unknown" as const, goPath: "/go", lines };
  const changed: Partial<CardDetails> = {
    card: { ...details.card, name },
    printing: { ...details.printing, scryfallId: id, ...printing },
    shops: [shop],
    printings: printings.map(summaryOf),
    nextCursor,
  };
  return { status: "found", details: { ...details, ...changed } } satisfies CardReply;
}

/** Makes each printing in the list say what the card's own printing says, so stepping changes none. */
export function matchList({ printing, printings }: CardDetails) {
  for (const one of printings) {
    one.shopCount = 1;
    one.setName = printing.setName;
    one.setCode = printing.setCode;
    one.collectorNumber = printing.collectorNumber;
    one.releasedAt = printing.releasedAt;
    one.thumbnail = printing.images[0]?.urls.thumb ?? null;
  }
}

/** The same when the printing is missing. These are the card's others. */
export const gone = (
  printings: string[],
  nextCursor: string | null = null,
  name = "Bolt",
): CardReply => ({
  status: "gone",
  name,
  printings: printings.map(summaryOf),
  nextCursor,
});

export const printingsPage = (
  printings: string[],
  nextCursor: string | null = null,
): PrintingsReply => ({
  status: "printings",
  printings: printings.map(summaryOf),
  nextCursor,
});

export interface Asked {
  printing: string | null;
  cursor: string | null;
  printingsOnly: string | null;
  /** Answered, dropped or no longer wanted. */
  over: boolean;
  answer: (reply: CardReply | PrintingsReply, ok?: boolean) => void;
  drop: () => void;
}

type Answer = (request: string, options?: { signal?: AbortSignal }) => Promise<unknown>;
let answerPage: Answer;
/** One for every page, as in a browser, so what the code keeps for one is there for the next. */
const browserFetch: Answer = (...request) => answerPage(...request);

/** Opens the page at an address such as "/?card=bolt&printing=a", with the card drawn if asked. */
export async function openCard(
  address: string,
  {
    card: drawCard = false,
    state = null as unknown,
    initialCard,
    initialContacts,
  }: {
    card?: boolean;
    state?: unknown;
    initialCard?: Parameters<typeof OpenCard>[0]["initialCard"];
    initialContacts?: Parameters<typeof OpenCard>[0]["initialContacts"];
  } = {},
) {
  withCard = drawCard;
  const asked: Asked[] = [];
  /** Answers each request for the shops' contacts. */
  const contacts: ((reply: CardModalProps["contacts"]) => void)[] = [];
  const location = new URL(address, "https://web.test");
  const entry = { state };
  const history = {
    back: vi.fn<() => void>(),
    replaceState(next: unknown, _: string, url: URL) {
      entry.state = next;
      location.href = url.href;
    },
    get state() {
      return entry.state;
    },
  };
  answerPage = (request, { signal } = {}) =>
    new Promise((resolve, reject) => {
      const { pathname, searchParams } = new URL(request, location);
      if (pathname === "/shop-contacts" && searchParams.get("mode") === mode)
        contacts.push((reply) => resolve({ ok: true, json: () => Promise.resolve(reply) }));
      if (pathname !== "/card-details") return;
      const one: Asked = {
        printing: searchParams.get("printing"),
        cursor: searchParams.get("cursor"),
        printingsOnly: searchParams.get("printingsOnly"),
        over: false,
        answer(reply, ok = true) {
          one.over = true;
          resolve({ ok, json: () => Promise.resolve(reply) });
        },
        drop() {
          one.over = true;
          reject(new Error("The connection dropped"));
        },
      };
      signal?.addEventListener("abort", one.drop);
      asked.push(one);
    });
  const replace = vi.fn<(address: string) => void>();
  const mode = location.searchParams.get("mode") === "mock" ? "mock" : "live";
  const page = createElement(OpenCard, { mode, initialCard, initialContacts });
  const drawn = await draw(
    createElement(
      AppRouterContext,
      { value: { replace } as never },
      createElement(SearchParamsContext, { value: new URL(location).searchParams }, page),
    ),
    {
      location,
      history,
      fetch: browserFetch,
    },
  );
  return {
    ...drawn,
    asked,
    contacts,
    location,
    history,
    replace,
    /** What the modal shows now. */
    shown: () => shown,
    /** The large card image and what goes with it. */
    card: () => drawn.page.all().find(({ tagName }) => tagName === "SECTION")!,
  };
}

/** The same for a test that opens one page. It closes when the test ends. */
export async function openCardOnce(...page: Parameters<typeof openCard>) {
  const opened = await openCard(...page);
  onTestFinished(opened.close);
  await opened.wait(80);
  return opened;
}
