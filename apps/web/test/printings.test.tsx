import { type ReactNode, useState } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { sampleCard } from "../app/card-details/samples";
import { CardProvider, type ModalPrinting } from "../components/ui/card-modal/context";
import { arrange, byStock, search, stepTo } from "../components/ui/card-modal/printing-list";
import { Printings } from "../components/ui/card-modal/printings";
import { draw } from "./tiny-browser";

// Base UI's own popover needs a real page. This one only shows its content while it's open.
vi.mock("@base-ui/react/popover", async () => {
  const { createContext, createElement, use } = await import("react");
  const PopoverState = createContext<{ open: boolean; onOpenChange?: (next: boolean) => void }>({
    open: false,
  });
  type Props = { children: ReactNode; onClick?: () => void };
  const Root = ({
    open,
    onOpenChange,
    children,
  }: Props & { open: boolean; onOpenChange?: (next: boolean) => void }) => (
    <PopoverState value={{ open, onOpenChange }}>{children}</PopoverState>
  );
  const Trigger = (props: Props) => {
    const { open, onOpenChange } = use(PopoverState);
    return createElement("button", {
      ...props,
      onClick: () => {
        props.onClick?.();
        onOpenChange?.(!open);
      },
    });
  };
  const Portal = ({ children }: Props) => use(PopoverState).open && children;
  const Plain = ({ children }: Props) => children;
  const Popup = (props: Props & Record<string, unknown>) => createElement("div", props);
  return { Popover: { Root, Trigger, Portal, Positioner: Plain, Popup } };
});

const printing = (id: string, changed: Partial<ModalPrinting> = {}): ModalPrinting => ({
  scryfallId: id,
  setCode: "lea",
  setName: "Alpha",
  setSymbol: null,
  collectorNumber: id,
  releasedAt: "1993-08-05",
  language: "en",
  thumbnail: null,
  shopCount: 0,
  ...changed,
});
const many = (count: number) => Array.from({ length: count }, (_, at) => printing(`${at + 1}`));

async function mount(
  printings: ModalPrinting[],
  { more = false, moreFailed = false, onMore = () => {} } = {},
) {
  const sample = sampleCard("bolt");
  if (sample.status !== "found") throw new Error("The sample is missing");
  const { details } = sample;
  const choose = vi.fn<(id: string) => void>();
  let update!: (next: { printings: ModalPrinting[]; more: boolean; moreFailed: boolean }) => void;
  function Harness() {
    const [list, setList] = useState({ printings, more, moreFailed });
    update = setList;
    return (
      <CardProvider
        details={details}
        {...list}
        printing={printings[0]!.scryfallId}
        onMore={onMore}
        status="ready"
        link="/"
        onRetry={() => {}}
        onPrintingChange={choose}
        onClose={() => {}}
      >
        <Printings />
      </CardProvider>
    );
  }
  const drawn = await draw(<Harness />);
  onTestFinished(drawn.close);
  const control = () => drawn.page.all().find(({ tagName }) => tagName === "BUTTON");
  return {
    ...drawn,
    choose,
    control,
    update: async (next: Parameters<typeof update>[0]) => {
      update(next);
      await drawn.wait();
    },
    reach: async () => {
      control()!.props.onPointerEnter!();
      await drawn.wait();
    },
    open: async () => {
      control()!.props.onClick!();
      await drawn.wait();
    },
  };
}

it("lists printings in shops first, with each set's together and none left out", () => {
  const list = [
    printing("a", { setName: "Secret Lair Drop", shopCount: 1 }),
    printing("b", { shopCount: 2 }),
    printing("c", { setName: "Secret Lair Drop", shopCount: 3 }),
    printing("d", { setName: "Secret Lair Drop" }),
    printing("e", { setName: null }),
    printing("f", { setName: "Secret Lair Drop" }),
  ];
  const read = byStock(arrange([], list)).map(({ title, items }) => [
    title,
    ...items.map((one) => one.scryfallId),
  ]);
  expect(read).toEqual([
    ["In shops", "a", "c", "b"],
    ["None reported", "d", "f", "e"],
  ]);
  expect(byStock([printing("a")]).map(({ title }) => title)).toEqual(["None reported"]);
});

it("adds printings that load later without moving the ones already listed", () => {
  const first = [
    printing("a", { setName: "Secret Lair Drop" }),
    printing("b"),
    printing("c", { shopCount: 1 }),
  ];
  const listed = arrange([], first);
  const later = [
    printing("d", { setName: "Secret Lair Drop" }),
    printing("e", { shopCount: 2 }),
    printing("f", { setName: "Secret Lair Drop" }),
  ];
  const ids = (list: ModalPrinting[]) => list.map(({ scryfallId }) => scryfallId);
  expect(ids(listed)).toEqual(["c", "a", "b"]);
  expect(ids(arrange(listed, [...first, ...later]))).toEqual(["c", "a", "b", "e", "d", "f"]);
  // A printing can leave the list, or come back with new stock.
  const changed = [printing("b", { shopCount: 4 }), first[2]!];
  expect(arrange(listed, changed)).toEqual([first[2], changed[0]]);
});

it("finds a printing by any mix of its set, code, number, year and language", () => {
  const one = printing("1512", {
    setName: "Pokémon Drop",
    setCode: "sld",
    releasedAt: "2024-04-22",
    language: "ja",
  });
  const finds = (query: string, printings = [one]) => search(printings, query).length > 0;
  for (const query of ["", " ", "pokemon 2024", "2024 POKÉMON", "sld 1512 ", "japanese"])
    expect(finds(query), query).toBe(true);
  expect(finds("pokemon 2023")).toBe(false);
  expect(finds("english", [printing("a")])).toBe(true);
});

it("moves by picture and by row, across short rows and sections", () => {
  // Five in the first section, over a second one of three: 0 1 2 / 3 4 / 5 6 7.
  const from = (at: number, key: string) => stepTo([5, 3], 3, at, `Arrow${key}`);
  expect([from(0, "Right"), from(2, "Right"), from(3, "Left")]).toEqual([1, 3, 2]);
  expect([from(1, "Down"), from(2, "Down"), from(4, "Down")]).toEqual([4, 4, 6]);
  expect([from(7, "Up"), from(5, "Up"), from(4, "Up")]).toEqual([4, 3, 1]);
  expect([from(0, "Up"), from(0, "Left"), from(7, "Down"), from(7, "Right")]).toEqual([0, 0, 7, 7]);
  expect(stepTo([], 3, 0, "ArrowDown")).toBe(0);
  // Single-column narrow screens step linearly on Up/Down across section boundaries too.
  expect([stepTo([2, 2], 1, 1, "ArrowDown"), stepTo([2, 2], 1, 2, "ArrowUp")]).toEqual([2, 1]);
  // Stepping down from a wide row into a narrower next section clamps to the last item in that row.
  expect(stepTo([5, 2], 5, 4, "ArrowDown")).toBe(6);
  expect(stepTo([5, 2], 5, 6, "ArrowUp")).toBe(1);
});

type Mounted = Awaited<ReturnType<typeof mount>>;
async function press(view: Mounted, pressed: { key: string; metaKey?: boolean }) {
  const event = { ...pressed, nativeEvent: {}, preventDefault: vi.fn() };
  const { onKeyDown } = view.control()!.props;
  (onKeyDown as unknown as (press: typeof event) => void)(event);
  await view.wait();
  return event.preventDefault.mock.calls.length > 0;
}
/** The sheet's search text, when the sheet is open. */
const typed = (view: Mounted) =>
  view.page.all().find(({ tagName }) => tagName === "INPUT")?.props.value;

it("opens a long list on the letters typed on its control, and shows what they find", async () => {
  const view = await mount([...many(9), printing("b", { setName: "Beta" })]);
  const options = () => view.page.all().filter((one) => one.getAttribute("role") === "option");
  expect(typed(view)).toBeUndefined();
  expect(await press(view, { key: "b" })).toBe(true);
  expect(typed(view)).toBe("b");
  expect(await press(view, { key: "e" })).toBe(true);
  expect(typed(view)).toBe("be");
  expect(options().map((one) => one.getAttribute("aria-label"))).toEqual([
    "Beta, number b, 1993 · None reported",
  ]);
});

it.each([{ key: "c", metaKey: true }, { key: " " }, { key: "Enter" }, { key: "a", count: 8 }])(
  "leaves other keys on the control to the browser: $key",
  async ({ count = 9, ...pressed }) => {
    const view = await mount(many(count));
    expect(await press(view, pressed)).toBe(false);
    expect(typed(view)).toBeUndefined();
  },
);

it("loads the rest of a long list only once the player reaches for it, a page at a time", async () => {
  const onMore = vi.fn();
  const view = await mount(many(48), { more: true, onMore });
  expect(view.page.textContent).toContain("48+ printings");
  expect(onMore).not.toHaveBeenCalled();
  await view.reach();
  expect(onMore).toHaveBeenCalledTimes(1);
  await view.update({ printings: many(96), more: true, moreFailed: false });
  expect(onMore).toHaveBeenCalledTimes(2);
  await view.update({ printings: many(100), more: false, moreFailed: false });
  expect(onMore).toHaveBeenCalledTimes(2);
  expect(view.page.textContent).toContain("100 printings");
});

it("doesn't keep asking for a page that failed", async () => {
  const onMore = vi.fn();
  const view = await mount(many(48), { more: true, moreFailed: true, onMore });
  await view.reach();
  expect(onMore).not.toHaveBeenCalled();
});

it("shows a card's only printing without a control", async () => {
  const view = await mount([printing("a", { shopCount: 1 })]);
  expect(view.control()).toBeUndefined();
  expect(view.page.textContent).toBe("Alpha LEA a");
});

it("gives set symbols explicit width and height to prevent layout shift", async () => {
  const view = await mount([
    printing("a", { setSymbol: "/api/set-symbols/lea.svg", shopCount: 1 }),
  ]);
  const symbol = view.page.all().find(({ tagName }) => tagName === "IMG");
  expect(symbol?.getAttribute("width")).toBe("16");
  expect(symbol?.getAttribute("height")).toBe("16");
});

it("caches pre-folded search keys across keystrokes without re-normalizing every printing", () => {
  const list = [
    printing("1", { setName: "Pokémon Drop", setCode: "sld" }),
    printing("2", { setName: "Foundations", setCode: "fdn" }),
  ];
  const normalize = vi.spyOn(String.prototype, "normalize");
  onTestFinished(() => normalize.mockRestore());

  expect(search(list, "pokemon").map((p) => p.scryfallId)).toEqual(["1"]);
  const firstCalls = normalize.mock.calls.length;
  // Pure ASCII printings skip normalize("NFD") altogether; non-ASCII normalizes once and caches.
  expect(firstCalls).toBe(1);

  expect(search(list, "poke").map((p) => p.scryfallId)).toEqual(["1"]);
  expect(search(list, "fdn").map((p) => p.scryfallId)).toEqual(["2"]);
  // Subsequent ASCII queries hit the WeakMap cache without any extra normalize() calls.
  expect(normalize.mock.calls.length).toBe(firstCalls);
});

it("virtualizes an 881-printing grid and supports scroll, arrow keys, filtering, and clear", async () => {
  const list = Array.from({ length: 881 }, (_, at) =>
    printing(`p-${at + 1}`, {
      shopCount: at < 509 ? 1 : 0,
      setName: at === 799 ? "Beta Special" : "Alpha",
      thumbnail: `https://img.test/thumb/p-${at + 1}.webp`,
    }),
  );
  const view = await mount(list);
  await view.open();

  const listbox = () => view.page.all().find((one) => one.getAttribute("role") === "listbox")!;
  const input = () => view.page.all().find(({ tagName }) => tagName === "INPUT")!;
  const options = () => view.page.all().filter((one) => one.getAttribute("role") === "option");
  const thumbImgs = () =>
    listbox()
      .all()
      .filter(({ tagName }) => tagName === "IMG");

  // Only the visible window + overscan mounts, far below 881.
  expect(options().length).toBeGreaterThan(0);
  expect(options().length).toBeLessThan(60);
  expect(thumbImgs().length).toBe(options().length);
  expect(options()[0]!.getAttribute("aria-setsize")).toBe("881");
  expect(options()[0]!.getAttribute("aria-posinset")).toBe("1");

  // Arrow keys step cleanly without measuring DOM rects and keep aria-activedescendant mounted.
  const firstActive = input().getAttribute("aria-activedescendant");
  const key = async (name: string) => {
    const event = {
      key: name,
      nativeEvent: { isComposing: false },
      target: input(),
      currentTarget: input(),
      preventDefault: vi.fn(),
    };
    (input().props.onKeyDown as unknown as (e: typeof event) => void)(event);
    await view.wait();
    return event.preventDefault.mock.calls.length > 0;
  };
  expect(await key("ArrowDown")).toBe(true);
  const afterDown = input().getAttribute("aria-activedescendant");
  expect(afterDown).toBeTruthy();
  expect(afterDown).not.toBe(firstActive);
  expect(options().some((one) => one.getAttribute("id") === afterDown)).toBe(true);

  expect(await key("ArrowRight")).toBe(true);
  const afterRight = input().getAttribute("aria-activedescendant");
  expect(afterRight).not.toBe(afterDown);
  expect(options().some((one) => one.getAttribute("id") === afterRight)).toBe(true);

  // Scrolling deep into "None reported" shifts the virtual window while keeping DOM bounded.
  listbox().scrollTop = 600 * 152;
  listbox().props.onScroll!();
  await view.wait();
  const visualOptions = () =>
    options().filter((one) => !one.getAttribute("class")?.includes("sr-only"));
  expect(visualOptions().length).toBeGreaterThan(0);
  expect(visualOptions().length).toBeLessThan(60);
  expect(thumbImgs().length).toBe(visualOptions().length);
  expect(Number(visualOptions()[0]!.getAttribute("aria-posinset"))).toBeGreaterThan(500);
  // The off-window active option stays announced in the accessibility tree to match Enter.
  expect(input().getAttribute("aria-activedescendant")).toBe(afterRight);
  expect(options().filter((one) => one.getAttribute("id") === afterRight)).toHaveLength(1);

  // Filtering finds the distant item and resets scroll; clearing stays bounded instead of mounting 881.
  const setSearch = async (value: string) => {
    (input().props.onChange as unknown as (e: { target: { value: string } }) => void)({
      target: { value },
    });
    await view.wait();
  };
  await setSearch("beta special");
  expect(options().map((one) => one.getAttribute("aria-label"))).toEqual([
    "Beta Special, number p-800, 1993 · None reported",
  ]);
  expect(listbox().scrollTop).toBe(0);

  await setSearch("");
  expect(options().length).toBeGreaterThan(0);
  expect(options().length).toBeLessThan(60);
});

it("preserves scroll position in None reported when late-arriving in-stock printings push it down", async () => {
  const inStock = (n: number, start = 1) =>
    Array.from({ length: n }, (_, i) => printing(`s-${start + i}`, { shopCount: 2 }));
  const unstocked = (n: number) =>
    Array.from({ length: n }, (_, i) => printing(`u-${i + 1}`, { shopCount: 0 }));

  const firstPage = [...inStock(20, 1), ...unstocked(40)];
  const view = await mount(firstPage, { more: true });
  await view.open();

  const listbox = () => view.page.all().find((one) => one.getAttribute("role") === "listbox")!;
  // While more pages are still loading, aria-setsize reports -1 (unknown total) per WAI-ARIA.
  const firstOption = view.page.all().find((one) => one.getAttribute("role") === "option")!;
  expect(firstOption.getAttribute("aria-setsize")).toBe("-1");
  // In tiny-browser, clientWidth=100 -> 1 column, headingHeight=40, rowHeight=152.
  // "None reported" starts at 40 + 20 * 152 = 3080. Scroll into it at 3200.
  listbox().scrollTop = 3200;
  listbox().props.onScroll!();
  await view.wait();
  const beforeTop = listbox().scrollTop;
  expect(beforeTop).toBe(3200);

  // Page 2 brings 10 more in-stock printings -> adds 10 * 152 = 1520px above "None reported".
  await view.update({
    printings: [...firstPage, ...inStock(10, 21)],
    more: false,
    moreFailed: false,
  });
  expect(listbox().scrollTop).toBe(beforeTop + 10 * 152);
  // The mounted window shifts along with scrollTop so "None reported" options remain mounted.
  const labels = view.page
    .all()
    .filter((one) => one.getAttribute("role") === "option")
    .map((one) => one.getAttribute("aria-label") ?? "");
  expect(labels.some((text) => text.includes("None reported"))).toBe(true);
});

it("keeps the virtual window synced at the scrolled offset when a short list grows past WINDOW_MIN", async () => {
  // Start with 20 printings (<= WINDOW_MIN, unwindowed) while more pages are still loading.
  const initial = many(20);
  const view = await mount(initial, { more: true });
  await view.open();

  const listbox = () => view.page.all().find((one) => one.getAttribute("role") === "listbox")!;
  const visualOptions = () =>
    view.page
      .all()
      .filter(
        (one) =>
          one.getAttribute("role") === "option" && !one.getAttribute("class")?.includes("sr-only"),
      );

  // Unwindowed initially: all 20 options are mounted without aria-setsize.
  expect(visualOptions()).toHaveLength(20);
  expect(visualOptions()[0]!.getAttribute("aria-setsize")).toBeNull();

  // Scroll near the bottom of the 20-item list (1 col in tiny-browser, rowHeight 152 -> ~2700px).
  listbox().scrollTop = 18 * 152;
  listbox().props.onScroll!();
  await view.wait();

  // A later page pushes the match count past 24, turning virtualization on while scrolled down.
  await view.update({ printings: many(60), more: false, moreFailed: false });

  const positions = visualOptions().map((one) => Number(one.getAttribute("aria-posinset")));
  expect(visualOptions().length).toBeLessThan(30);
  expect(visualOptions()[0]!.getAttribute("aria-setsize")).toBe("60");
  // The rendered window must cover the player's scrolled row (18-19), not reset to row 1.
  expect(positions).toContain(19);
  expect(positions[0]!).toBeGreaterThan(10);
});

it("keeps aria-activedescendant mounted accessibly and aligned with Enter when scrolled past overscan", async () => {
  const list = Array.from({ length: 120 }, (_, at) =>
    printing(`p-${at + 1}`, {
      shopCount: at < 60 ? 1 : 0,
      setName: `Set ${at + 1}`,
      thumbnail: `https://img.test/thumb/p-${at + 1}.webp`,
    }),
  );
  const view = await mount(list);
  await view.open();

  const listbox = () => view.page.all().find((one) => one.getAttribute("role") === "listbox")!;
  const input = () => view.page.all().find(({ tagName }) => tagName === "INPUT")!;
  const allOptions = () => view.page.all().filter((one) => one.getAttribute("role") === "option");
  const key = async (name: string) => {
    const event = {
      key: name,
      nativeEvent: { isComposing: false },
      target: input(),
      currentTarget: input(),
      preventDefault: vi.fn(),
    };
    (input().props.onKeyDown as unknown as (e: typeof event) => void)(event);
    await view.wait();
  };

  // Highlight p-2 via ArrowDown.
  await key("ArrowDown");
  const activeId = input().getAttribute("aria-activedescendant");
  expect(activeId).toBeTruthy();

  // Wheel/touch-scroll far past overscan so p-2's visual tile unmounts.
  listbox().scrollTop = 80 * 152;
  listbox().props.onScroll!();
  await view.wait();

  // aria-activedescendant stays set and points to a unique accessible option matching p-2.
  expect(input().getAttribute("aria-activedescendant")).toBe(activeId);
  const matching = allOptions().filter((one) => one.getAttribute("id") === activeId);
  expect(matching).toHaveLength(1);
  expect(matching[0]!.getAttribute("class")).toContain("sr-only");
  expect(matching[0]!.getAttribute("aria-label")).toBe("Set 2, number p-2, 1993 · 1 shop");
  expect(matching[0]!.getAttribute("aria-posinset")).toBe("2");
  expect(matching[0]!.getAttribute("aria-setsize")).toBe("120");

  // Pressing Enter selects the exact printing announced by aria-activedescendant.
  await key("Enter");
  expect(view.choose).toHaveBeenCalledWith("p-2");
});

it("reveals keyboard targets (and their labels on short viewports) through an overflowing outer popup", async () => {
  const view = await mount(many(60));
  await view.open();

  const popup = view.page.all().find((one) => one.getAttribute("data-printings") !== null)!;
  const listbox = view.page.all().find((one) => one.getAttribute("role") === "listbox")!;
  const input = view.page.all().find(({ tagName }) => tagName === "INPUT")!;

  // Simulate a short viewport where [data-printings] itself overflows and clips the 6rem listbox.
  Object.assign(popup, { clientHeight: 140, scrollHeight: 260 });
  listbox.clientHeight = 96;

  const revealed: { attr: string; block: string }[] = [];
  const attachDomHelpers = () => {
    const all = view.page.all();
    (listbox as unknown as { closest: (s: string) => unknown }).closest = (sel: string) =>
      sel === "[data-printings]" ? popup : null;
    (listbox as unknown as { contains: (node: unknown) => boolean }).contains = (node: unknown) =>
      all.includes(node as (typeof all)[number]);
    (document as unknown as { getElementById: (id: string) => unknown }).getElementById = (
      id: string,
    ) => all.find((one) => one.getAttribute("id") === id) ?? null;

    for (const opt of all.filter((one) => one.getAttribute("role") === "option")) {
      const parent = opt.parentNode;
      const inGrid = parent?.getAttribute("data-options") !== null;
      (opt as unknown as { closest: (s: string) => unknown }).closest = (sel: string) =>
        sel === "[data-options]" && inGrid ? parent : null;
      const labelEl = opt.all().find((one) => one.getAttribute("data-printing-label") !== null);
      (opt as unknown as { querySelector: (s: string) => unknown }).querySelector = (sel: string) =>
        sel === "[data-printing-label]" ? (labelEl ?? null) : null;
      (
        opt as unknown as { getBoundingClientRect: () => { height: number } }
      ).getBoundingClientRect = () => ({ height: 152 });
      (opt as unknown as { scrollIntoView: (opts: { block: string }) => void }).scrollIntoView = ({
        block,
      }) => revealed.push({ attr: `option:${opt.getAttribute("aria-posinset")}`, block });
      if (labelEl) {
        (
          labelEl as unknown as { scrollIntoView: (opts: { block: string }) => void }
        ).scrollIntoView = ({ block }) =>
          revealed.push({ attr: `label:${opt.getAttribute("aria-posinset")}`, block });
      }
    }
  };

  attachDomHelpers();
  const pressDown = async () => {
    const event = {
      key: "ArrowDown",
      nativeEvent: { isComposing: false },
      target: input,
      currentTarget: input,
      preventDefault: vi.fn(),
    };
    (input.props.onKeyDown as unknown as (e: typeof event) => void)(event);
    await view.wait();
    attachDomHelpers();
  };

  // Case 1: Tile (152px) is taller than the 96px listbox -> reveals its label through the popup.
  await pressDown();
  expect(revealed).toEqual([{ attr: "label:2", block: "nearest" }]);

  // Case 2: Scroll far away so the next keyboard target must first mount via virtual window shift.
  revealed.length = 0;
  listbox.scrollTop = 45 * 152;
  listbox.props.onScroll!();
  await view.wait();
  // Wire document.getElementById dynamically so the post-commit useLayoutEffect finds newly mounted tiles.
  (document as unknown as { getElementById: (id: string) => unknown }).getElementById = (
    id: string,
  ) => {
    const node = view.page.all().find((one) => one.getAttribute("id") === id) ?? null;
    if (node) {
      const parent = node.parentNode;
      const inGrid = parent?.getAttribute("data-options") !== null;
      (node as unknown as { closest: (s: string) => unknown }).closest = (sel: string) =>
        sel === "[data-options]" && inGrid ? parent : null;
      const labelEl = node.all().find((one) => one.getAttribute("data-printing-label") !== null);
      (node as unknown as { querySelector: (s: string) => unknown }).querySelector = (
        sel: string,
      ) => (sel === "[data-printing-label]" ? (labelEl ?? null) : null);
      (
        node as unknown as { getBoundingClientRect: () => { height: number } }
      ).getBoundingClientRect = () => ({ height: 152 });
      if (labelEl) {
        (
          labelEl as unknown as { scrollIntoView: (opts: { block: string }) => void }
        ).scrollIntoView = ({ block }) =>
          revealed.push({ attr: `label:${node.getAttribute("aria-posinset")}`, block });
      }
    }
    return node;
  };
  (listbox as unknown as { contains: (node: unknown) => boolean }).contains = (node: unknown) =>
    view.page.all().includes(node as ReturnType<typeof view.page.all>[number]);

  await pressDown();
  expect(revealed).toEqual([{ attr: "label:3", block: "nearest" }]);

  // Case 3: When tile (152px) fits in available space (180px) inside an overflowing popup, reveal the tile itself.
  revealed.length = 0;
  listbox.clientHeight = 200;
  Object.assign(popup, { clientHeight: 180, scrollHeight: 320 });
  attachDomHelpers();
  await pressDown();
  expect(revealed).toEqual([{ attr: "option:4", block: "nearest" }]);
});

it("handles mid-scroll container resizes and preserves columns across hidden empty-search transitions", async () => {
  const resizeCallbacks: (() => void)[] = [];
  const list = Array.from({ length: 881 }, (_, at) =>
    printing(`p-${at + 1}`, {
      shopCount: at < 509 ? 1 : 0,
      setName: at < 15 ? "Beta" : "Alpha",
    }),
  );
  const sample = sampleCard("bolt");
  if (sample.status !== "found") throw new Error("The sample is missing");
  const choose = vi.fn<(id: string) => void>();

  const drawn = await draw(
    <CardProvider
      details={sample.details}
      printings={list}
      more={false}
      moreFailed={false}
      printing="p-1"
      onMore={() => {}}
      status="ready"
      link="/"
      onRetry={() => {}}
      onPrintingChange={choose}
      onClose={() => {}}
    >
      <Printings />
    </CardProvider>,
    {
      ResizeObserver: class {
        cb: () => void;
        constructor(cb: () => void) {
          this.cb = cb;
          resizeCallbacks.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    },
  );
  onTestFinished(drawn.close);

  // Open popover.
  drawn.page.all().find(({ tagName }) => tagName === "BUTTON")!.props.onClick!();
  await drawn.wait();

  const listbox = () => drawn.page.all().find((one) => one.getAttribute("role") === "listbox")!;
  const input = () => drawn.page.all().find(({ tagName }) => tagName === "INPUT")!;
  const grid = () => drawn.page.all().find((one) => one.getAttribute("data-options") !== null)!;
  const visualOptions = () =>
    drawn.page
      .all()
      .filter(
        (one) =>
          one.getAttribute("role") === "option" && !one.getAttribute("class")?.includes("sr-only"),
      );
  const triggerResize = async (width: number, height: number) => {
    listbox().clientWidth = width;
    listbox().clientHeight = height;
    for (const cb of resizeCallbacks) cb();
    await drawn.wait();
  };

  // Start at desktop 5 columns (480px) scrolled halfway down Forest (881 printings).
  await triggerResize(480, 480);
  expect(grid().style.gridTemplateColumns).toBe("repeat(5, minmax(0, 1fr))");
  listbox().scrollTop = 14_000;
  listbox().props.onScroll!();
  await drawn.wait();
  expect(visualOptions().length).toBeGreaterThan(0);
  expect(visualOptions().length).toBeLessThan(60);

  // Flip to mobile 3 columns (300px) mid-scroll -> stays non-empty and bounded.
  await triggerResize(300, 480);
  expect(grid().style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
  expect(visualOptions().length).toBeGreaterThan(0);
  expect(visualOptions().length).toBeLessThan(50);

  // Widen to 6 columns (580px) while scrolled near bottom -> clamps cleanly without blank window.
  listbox().scrollTop = 40_000;
  await triggerResize(580, 480);
  expect(grid().style.gridTemplateColumns).toBe("repeat(6, minmax(0, 1fr))");
  expect(visualOptions().length).toBeGreaterThan(0);

  // Transition >24 -> 0 (hidden listbox fires 0x0 ResizeObserver) -> <=24 -> >24.
  await triggerResize(300, 480);
  expect(grid().style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
  const setSearch = async (value: string) => {
    (input().props.onChange as unknown as (e: { target: { value: string } }) => void)({
      target: { value },
    });
    await drawn.wait();
  };
  await setSearch("zzzznohits");
  // Hidden listbox reports 0x0 on ResizeObserver; measured 3 columns must not be clobbered.
  await triggerResize(0, 0);
  await setSearch("beta");
  expect(visualOptions()).toHaveLength(15);
  expect(grid().style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
  await setSearch("");
  expect(grid().style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
  expect(visualOptions().length).toBeGreaterThan(0);
  expect(visualOptions().length).toBeLessThan(50);
});

it("highlights on first touch tap without choosing and selects on the second touch tap", async () => {
  const view = await mount(many(80));
  await view.open();

  const optionAt = (pos: number) =>
    view.page
      .all()
      .find(
        (one) =>
          one.getAttribute("role") === "option" &&
          one.getAttribute("aria-posinset") === String(pos),
      )!;

  // Touch tap on tile #2 highlights it without calling onPrintingChange.
  const tile2 = optionAt(2);
  (tile2.props.onPointerDown as unknown as (e: { pointerType: string }) => void)({
    pointerType: "touch",
  });
  tile2.props.onClick!();
  await view.wait();
  expect(view.choose).not.toHaveBeenCalled();
  expect(optionAt(2).getAttribute("data-highlighted")).toBe("true");

  // Second touch tap on the already-highlighted tile chooses it.
  (optionAt(2).props.onPointerDown as unknown as (e: { pointerType: string }) => void)({
    pointerType: "touch",
  });
  optionAt(2).props.onClick!();
  await view.wait();
  expect(view.choose).toHaveBeenCalledWith("2");
});

it("stays at the top when in-stock printings arrive late above an unscrolled None-reported-only list", async () => {
  const unstocked = Array.from({ length: 40 }, (_, i) => printing(`u-${i + 1}`, { shopCount: 0 }));
  const lateStock = Array.from({ length: 10 }, (_, i) => printing(`s-${i + 1}`, { shopCount: 2 }));

  const atTop = await mount(unstocked, { more: true });
  await atTop.open();
  const topBox = () => atTop.page.all().find((one) => one.getAttribute("role") === "listbox")!;
  expect(topBox().scrollTop).toBe(0);
  await atTop.update({ printings: [...unstocked, ...lateStock], more: false, moreFailed: false });
  expect(topBox().scrollTop).toBe(0);
});

it("preserves scroll when in-stock printings arrive late above a scrolled None-reported-only list", async () => {
  const unstocked = Array.from({ length: 40 }, (_, i) => printing(`u-${i + 1}`, { shopCount: 0 }));
  const lateStock = Array.from({ length: 10 }, (_, i) => printing(`s-${i + 1}`, { shopCount: 2 }));

  const scrolled = await mount(unstocked, { more: true });
  await scrolled.open();
  const box = () => scrolled.page.all().find((one) => one.getAttribute("role") === "listbox")!;
  box().scrollTop = 1000;
  box().props.onScroll!();
  await scrolled.wait();
  await scrolled.update({
    printings: [...unstocked, ...lateStock],
    more: false,
    moreFailed: false,
  });
  // 1 column in tiny-browser: headingHeight (40) + 10 * rowHeight (152) = 1560px inserted above.
  expect(box().scrollTop).toBe(1000 + 40 + 10 * 152);
});

it("keeps collector number and selection checkmark on a dedicated second line separate from the truncated set name", async () => {
  const longSet = "Avatar: The Last Airbender Eternal";
  const view = await mount([
    printing("100", { setName: longSet, collectorNumber: "100", shopCount: 1 }),
    printing("101", { setName: longSet, collectorNumber: "101", shopCount: 1 }),
  ]);
  await view.open();

  const options = view.page.all().filter((one) => one.getAttribute("role") === "option");
  expect(options).toHaveLength(2);

  // Selected printing (#100) has set name in [data-printing-set] and #100 + checkmark in [data-printing-number].
  const selectedLabel = options[0]!
    .all()
    .find((one) => one.getAttribute("data-printing-label") !== null)!;
  const setLine = selectedLabel
    .all()
    .find((one) => one.getAttribute("data-printing-set") !== null)!;
  const numberLine = selectedLabel
    .all()
    .find((one) => one.getAttribute("data-printing-number") !== null)!;
  const check = numberLine.all().find((one) => one.getAttribute("data-printing-check") !== null)!;

  expect(setLine.textContent).toBe(longSet);
  expect(numberLine.textContent.trim()).toBe("#100 ✓");
  expect(check.getAttribute("aria-hidden")).toBe("true");
  expect(selectedLabel.textContent).toBe(`${longSet} #100 ✓`);
  expect(options[0]!.getAttribute("aria-label")).toBe(`${longSet}, number 100, 1993 · 1 shop`);

  // Unselected same-set printing (#101) has its own dedicated collector number line and no checkmark.
  const otherLabel = options[1]!
    .all()
    .find((one) => one.getAttribute("data-printing-label") !== null)!;
  const otherNumberLine = otherLabel
    .all()
    .find((one) => one.getAttribute("data-printing-number") !== null)!;
  expect(otherNumberLine.textContent.trim()).toBe("#101");
  expect(
    otherNumberLine.all().find((one) => one.getAttribute("data-printing-check") !== null),
  ).toBeUndefined();
});
