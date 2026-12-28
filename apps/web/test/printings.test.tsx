import { useState } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { sampleCard } from "../app/card-details/samples";
import { CardProvider, type ModalPrinting } from "../components/ui/card-modal/context";
import { byStock, everyWord, searchText, years } from "../components/ui/card-modal/printing-list";
import { Printings } from "../components/ui/card-modal/printings";
import { draw } from "./tiny-browser";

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

it("names each set once per section, with printings in shops first and none left out", () => {
  const list = [
    printing("a", { setName: "Secret Lair Drop", shopCount: 1 }),
    printing("b", { shopCount: 2 }),
    printing("c", { setName: "Secret Lair Drop", shopCount: 3 }),
    printing("d", { setName: "Secret Lair Drop" }),
    printing("e", { setName: null }),
  ];
  const read = byStock(list).map(({ title, sets }) => [
    title,
    ...sets.map(({ name, items }) => [name, ...items.map((one) => one.scryfallId)]),
  ]);
  expect(read).toEqual([
    ["In shops", ["Secret Lair Drop", "a", "c"], ["Alpha", "b"]],
    ["None reported", ["Secret Lair Drop", "d"], ["LEA", "e"]],
  ]);
  expect(byStock([printing("a")]).map(({ title }) => title)).toEqual(["None reported"]);
});

it("finds a printing by any mix of its set, code, number, year and language", () => {
  const matches = everyWord((text, word) => text.toLowerCase().includes(word.toLowerCase()));
  const one = searchText(
    printing("1512", {
      setName: "Secret Lair Drop",
      setCode: "sld",
      releasedAt: "2024-04-22",
      language: "ja",
    }),
  );
  for (const query of ["", " ", "secret lair 2024", "2024 secret", "sld 1512 ", "japanese"])
    expect(matches(one, query), query).toBe(true);
  expect(matches(one, "secret 2023")).toBe(false);
  expect(matches(searchText(printing("a")), "english")).toBe(true);
});

it("gives a set's years as one year or a range, whatever their order", () => {
  const from = (year: number) => printing(`${year}`, { releasedAt: `${year}-01-01` });
  expect(years([from(2024)])).toBe("2024");
  expect(years([from(2025), from(2022), from(2024)])).toBe("2022–2025");
});

// Base UI would switch to the first printing that starts with the letter. Opening the list needs a
// real page, so this checks only that Base UI never gets to act on the key.
it.each([
  { key: "a", taken: true },
  { key: "c", metaKey: true, taken: false },
  { key: " ", taken: false },
  { key: "Enter", taken: false },
  { key: "a", count: 8, taken: false },
])("takes a letter typed on a long list's control for the search: $key, $taken", async (typed) => {
  const { taken, count = 9, ...pressed } = typed;
  const view = await mount(many(count));
  const event = { ...pressed, nativeEvent: {}, preventDefault: vi.fn() };
  const { onKeyDown } = view.control()!.props;
  try {
    (onKeyDown as unknown as (press: typeof event) => void)(event);
  } catch {
    // Base UI acted on it, which needs more of an event than this.
  }
  expect("baseUIHandlerPrevented" in event).toBe(taken);
});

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
  expect(view.page.textContent).toBe("Alpha1993 · 1 shop");
});
