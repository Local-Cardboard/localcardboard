import { createElement, useState } from "react";
import { expect, it, vi } from "vitest";
import { sampleCard } from "../app/card-details/samples";
import {
  type CardDetails,
  CardProvider,
  type ModalPrinting,
} from "../components/ui/card-modal/context";
import { Printings } from "../components/ui/card-modal/printings";
import { draw, found, openCardOnce } from "./tiny-browser";

function makePrintings(count: number): {
  printings: ModalPrinting[];
  detailsFor: (id: string) => CardDetails;
} {
  const sample = sampleCard("bolt");
  if (sample.status !== "found") throw new Error("The sample is missing");
  const base = sample.details;
  const printings: ModalPrinting[] = Array.from({ length: count }, (_, i) => ({
    scryfallId: `p-${i}`,
    setCode: "lea",
    setName: "Alpha",
    setSymbol: null,
    collectorNumber: `${i + 1}`,
    releasedAt: "1993-08-05",
    language: "en",
    thumbnail: `https://img.test/thumb/p-${i}`,
    shopCount: i % 3,
  }));
  const detailsFor = (id: string): CardDetails => ({
    ...base,
    printing: {
      ...base.printing,
      scryfallId: id,
      images: [
        {
          face: 0,
          name: "Forest",
          urls: {
            thumb: `https://img.test/thumb/${id}`,
            grid: `https://img.test/grid/${id}`,
            display: `https://img.test/display/${id}`,
          },
        },
      ],
    },
    printings,
  });
  return { printings, detailsFor };
}

async function mountPrintings(
  count: number,
  { initial = "p-0", more = false, onMore = () => {} } = {},
) {
  const { printings, detailsFor } = makePrintings(count);
  let choose!: (id: string) => void;
  let selectedId = initial;
  function Harness() {
    const [printing, setPrinting] = useState(initial);
    choose = setPrinting;
    selectedId = printing;
    return createElement(CardProvider, {
      details: detailsFor(printing),
      printings,
      printing,
      more,
      onMore,
      status: "ready",
      link: `/?card=forest&printing=${printing}`,
      onRetry: () => {},
      onPrintingChange: setPrinting,
      onClose: () => {},
      children: createElement(Printings),
    });
  }
  const drawn = await draw(createElement(Harness));
  return {
    ...drawn,
    tiles: () => drawn.page.all().find((one) => one.getAttribute("role") === "radiogroup")!,
    choose: async (id: string) => {
      choose(id);
      await drawn.wait();
    },
    selected: () => selectedId,
  };
}

it("draws only the tiles near the ones on screen, and keeps the selected one there and focused", async () => {
  const view = await mountPrintings(880);
  try {
    const tiles = () =>
      view
        .tiles()
        .all()
        .filter(({ tagName }) => tagName === "INPUT");
    const checked = () => view.tiles().querySelector(":checked");
    expect(tiles().length).toBeLessThanOrEqual(30);
    for (const index of [5, 15, 250, 879]) {
      await view.choose(`p-${index}`);
      expect(tiles().length).toBeLessThanOrEqual(30);
      expect(checked()?.getAttribute("aria-posinset")).toBe(String(index + 1));
      expect(checked()?.getAttribute("aria-setsize")).toBe("880");
    }

    const press = async (key: string) => {
      const event = { key, preventDefault: vi.fn() };
      (view.tiles().props.onKeyDown as unknown as (pressed: typeof event) => void)(event);
      await view.wait();
      return event.preventDefault.mock.calls.length === 1;
    };
    expect(await press("ArrowRight")).toBe(true);
    expect(view.selected()).toBe("p-0");
    expect(document.activeElement).toBe(checked());
    expect(await press("End")).toBe(true);
    expect(view.selected()).toBe("p-879");
    expect(document.activeElement).toBe(checked());
    // The chosen tile comes back after scrolling away from it.
    view.tiles().scrollLeft = 0;
    (view.tiles().props.onScroll as unknown as (event: { currentTarget: unknown }) => void)({
      currentTarget: view.tiles(),
    });
    await view.wait();
    expect(checked()).toBeNull();
    expect(await press("End")).toBe(true);
    expect(checked()?.getAttribute("aria-posinset")).toBe("880");
    expect(document.activeElement).toBe(checked());
    // The browser moves between the tiles that are drawn.
    expect(await press("ArrowLeft")).toBe(false);
  } finally {
    await view.close();
  }
});

it("keeps the chosen tile drawn when scrolls that change nothing come before the choice", async () => {
  const view = await mountPrintings(880);
  try {
    // React ranks an update by the browser event it comes from, so a key press can go first.
    const during = (type: string, act: () => unknown) => {
      vi.stubGlobal("event", { type });
      const result = act();
      vi.stubGlobal("event", undefined);
      return result;
    };
    const scroll = () =>
      during("scroll", () =>
        (view.tiles().props.onScroll as unknown as (event: { currentTarget: unknown }) => void)({
          currentTarget: view.tiles(),
        }),
      );
    const drawn = () =>
      view
        .tiles()
        .all()
        .filter(({ tagName }) => tagName === "INPUT")
        .map((one) => Number(one.getAttribute("aria-posinset")));
    for (const index of [879, 0, 879, 0]) {
      scroll();
      scroll();
      await during("keydown", () => view.choose(`p-${index}`));
      expect(drawn()).toContain(index + 1);
      // Any later drawing must not bring back the tiles from before the choice.
      scroll();
      await view.wait();
      expect(drawn()).toContain(index + 1);
    }
  } finally {
    await view.close();
  }
});

it("draws the first tile again after a scroll away from it, a jump to the end and back", async () => {
  const view = await mountPrintings(880);
  try {
    view.tiles().scrollLeft = 40 * 100;
    (view.tiles().props.onScroll as unknown as (event: { currentTarget: unknown }) => void)({
      currentTarget: view.tiles(),
    });
    await view.wait();
    expect(view.tiles().querySelector(":checked")).toBeNull();
    for (const index of [879, 0]) {
      await view.choose(`p-${index}`);
      const checked = view.tiles().querySelector(":checked");
      expect(checked?.getAttribute("aria-posinset")).toBe(String(index + 1));
    }
  } finally {
    await view.close();
  }
});

it("loads more once the end of a long row is on screen", async () => {
  const onMore = vi.fn();
  const view = await mountPrintings(60, { more: true, onMore });
  try {
    expect(onMore).not.toHaveBeenCalled();
    view.tiles().scrollLeft = 56 * 100;
    (view.tiles().props.onScroll as unknown as (event: { currentTarget: unknown }) => void)({
      currentTarget: view.tiles(),
    });
    await view.wait();
    expect(onMore).toHaveBeenCalledTimes(1);
  } finally {
    await view.close();
  }
});

it("steps through the tiles, and loads more before running out", async () => {
  const onMore = vi.fn();
  const view = await mountPrintings(60, { more: true, onMore, initial: "p-57" });
  try {
    const button = (name: string) =>
      view.page.all().find((one) => one.getAttribute("aria-label") === name)!;
    onMore.mockClear();
    button("Next printing").props.onClick!();
    await view.wait();
    expect(view.selected()).toBe("p-58");
    expect(onMore).not.toHaveBeenCalled();
    button("Next printing").props.onClick!();
    await view.wait();
    expect(view.selected()).toBe("p-59");
    expect(onMore).toHaveBeenCalledTimes(1);
    button("Previous printing").props.onClick!();
    await view.wait();
    expect(view.selected()).toBe("p-58");
  } finally {
    await view.close();
  }
});

it("draws every tile of a small card, and no arrows when it has one printing", async () => {
  for (const count of [1, 16]) {
    const view = await mountPrintings(count);
    try {
      const all = view.page.all();
      expect(all.filter(({ tagName }) => tagName === "INPUT")).toHaveLength(count);
      expect(all.filter(({ tagName }) => tagName === "BUTTON")).toHaveLength(count > 1 ? 2 : 0);
    } finally {
      await view.close();
    }
  }
});

it("keeps More IntersectionObservers connected across printing steps with unchanged summaries", async () => {
  let observations = 0;
  const ids = Array.from({ length: 10 }, (_, i) => `p-${i}`);
  const page = await openCardOnce("/?card=bolt&printing=p-0", { card: true });
  const OriginalIO = globalThis.IntersectionObserver;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {
        observations++;
      }
      disconnect() {}
    },
  );
  const first = found("p-0", ids, { nextCursor: "next" });
  for (const entry of first.details.printings) {
    entry.shopCount = 1;
    entry.setName = first.details.printing.setName;
    entry.setCode = first.details.printing.setCode;
    entry.collectorNumber = first.details.printing.collectorNumber;
    entry.releasedAt = first.details.printing.releasedAt;
    entry.thumbnail = first.details.printing.images[0]?.urls.thumb ?? null;
  }
  page.asked[0]!.answer(first);
  await page.wait();
  const initialObservations = observations;
  expect(initialObservations).toBeGreaterThan(0);

  page.shown().onPrintingChange("p-1");
  await page.wait(80);
  page.asked[1]!.answer(found("p-1", ["p-1"]));
  await page.wait();
  expect(observations).toBe(initialObservations);
  vi.stubGlobal("IntersectionObserver", OriginalIO);
});
