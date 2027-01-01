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
  const Open = createContext(false);
  type Props = { children: ReactNode };
  const Root = ({ open, children }: Props & { open: boolean }) => (
    <Open value={open}>{children}</Open>
  );
  const Trigger = (props: Props) => createElement("button", props);
  const Portal = ({ children }: Props) => use(Open) && children;
  const Plain = ({ children }: Props) => children;
  return { Popover: { Root, Trigger, Portal, Positioner: Plain, Popup: Plain } };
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
  // Five in the first section, over a second one that starts lower: 0 1 2 / 3 4 / 5 6 7.
  const spots = [0, 1, 2, 3, 4, 5, 6, 7].map((at) => {
    const [row, column] = at < 5 ? [Math.floor(at / 3), at % 3] : [2.4, at - 5];
    return { top: row * 100 + (column % 2) * 0.4, left: column * 70 };
  });
  const from = (at: number, key: string) => stepTo(spots, at, `Arrow${key}`);
  expect([from(0, "Right"), from(2, "Right"), from(3, "Left")]).toEqual([1, 3, 2]);
  expect([from(1, "Down"), from(2, "Down"), from(4, "Down")]).toEqual([4, 4, 6]);
  expect([from(7, "Up"), from(5, "Up"), from(4, "Up")]).toEqual([4, 3, 1]);
  expect([from(0, "Up"), from(0, "Left"), from(7, "Down"), from(7, "Right")]).toEqual([0, 0, 7, 7]);
  expect(stepTo([], 0, "ArrowDown")).toBe(0);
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
