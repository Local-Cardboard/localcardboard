import { createElement, useState } from "react";
import { expect, it, vi } from "vitest";
import { sampleCard } from "../app/card-details/samples";
import {
  type CardDetails,
  CardProvider,
  type ModalPrinting,
} from "../components/ui/card-modal/context";
import { PrintingTiles } from "../components/ui/card-modal/printing-tiles";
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
  { initial = "p-0", more = false, onMore = () => {}, tiles = false } = {},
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
      children: createElement(tiles ? PrintingTiles : Printings),
    });
  }
  const drawn = await draw(createElement(Harness));
  const radioGroups = () =>
    drawn.page.all().filter((one) => one.getAttribute("role") === "radiogroup");
  if (!tiles) {
    // The list opens over the strip, so both are there.
    const [, showList] = radioGroups()[0]!
      .all()
      .filter(({ tagName }) => tagName === "INPUT");
    showList!.props.onChange!();
    await drawn.wait();
  }
  const strip = () => radioGroups()[1]!;
  const list = () => radioGroups()[2]!;
  return {
    ...drawn,
    list,
    strip,
    tiles: () => radioGroups()[0]!,
    choose: async (id: string) => {
      choose(id);
      await drawn.wait();
    },
    selected: () => selectedId,
  };
}

it("caps live DOM and img elements on an 880-printing card and keeps the selected printing mounted, focused, and scrolled into view across window boundaries", async () => {
  const view = await mountPrintings(880);
  try {
    const countImgs = () => view.page.all().filter(({ tagName }) => tagName === "IMG").length;
    const countDom = () => view.page.all().length;

    // Initial mount stays well bounded even with both PrintingList and Slide strip visible.
    expect(countImgs()).toBeLessThanOrEqual(45);
    expect(countDom()).toBeLessThan(450);

    // Stepping across a window boundary keeps the chosen printing mounted and scrolled into view.
    for (const index of [5, 15, 250, 500, 879]) {
      await view.choose(`p-${index}`);
      expect(countImgs()).toBeLessThanOrEqual(45);
      const listChecked = view.list().querySelector(":checked");
      const stripChecked = view.strip().querySelector(":checked");
      expect(listChecked).not.toBeNull();
      expect(stripChecked).not.toBeNull();
      expect(listChecked?.getAttribute("aria-posinset")).toBe(String(index + 1));
      expect(listChecked?.getAttribute("aria-setsize")).toBe("880");
      expect(stripChecked?.getAttribute("aria-posinset")).toBe(String(index + 1));
      expect(stripChecked?.getAttribute("aria-setsize")).toBe("880");
      expect(listChecked?.closest("label")?.scrolledIntoView).toBeGreaterThan(0);
      expect(view.strip().scrollLeft).toBe(index * 100);
    }

    // Keyboard Home / End / wrap-around move across distant windows and move focus to the checked radio.
    const press = async (target: ReturnType<typeof view.list>, key: string) => {
      let prevented = false;
      (
        target.props.onKeyDown as unknown as (event: {
          key: string;
          preventDefault: () => void;
        }) => void
      )({
        key,
        preventDefault: () => {
          prevented = true;
        },
      });
      await view.wait();
      return prevented;
    };

    expect(await press(view.list(), "Home")).toBe(true);
    expect(view.selected()).toBe("p-0");
    expect(document.activeElement).toBe(view.list().querySelector(":checked"));

    expect(await press(view.list(), "ArrowUp")).toBe(true);
    expect(view.selected()).toBe("p-879");
    expect(document.activeElement).toBe(view.list().querySelector(":checked"));

    expect(await press(view.strip(), "ArrowRight")).toBe(true);
    expect(view.selected()).toBe("p-0");
    expect(document.activeElement).toBe(view.strip().querySelector(":checked"));

    expect(await press(view.strip(), "End")).toBe(true);
    expect(view.selected()).toBe("p-879");
    expect(document.activeElement).toBe(view.strip().querySelector(":checked"));
  } finally {
    await view.close();
  }
});

it("draws only the tiles near the ones on screen, and keeps the selected one there and focused", async () => {
  const view = await mountPrintings(880, { tiles: true });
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
    // The browser moves between the tiles that are drawn.
    expect(await press("ArrowLeft")).toBe(false);
  } finally {
    await view.close();
  }
});

it("keeps the chosen tile drawn when scrolls that change nothing come before the choice", async () => {
  const view = await mountPrintings(880, { tiles: true });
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

it("steps through the tiles, and loads more before running out", async () => {
  const onMore = vi.fn();
  const view = await mountPrintings(60, { tiles: true, more: true, onMore, initial: "p-57" });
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
    const view = await mountPrintings(count, { tiles: true });
    try {
      const all = view.page.all();
      expect(all.filter(({ tagName }) => tagName === "INPUT")).toHaveLength(count);
      expect(all.filter(({ tagName }) => tagName === "BUTTON")).toHaveLength(count > 1 ? 2 : 0);
    } finally {
      await view.close();
    }
  }
});

it("triggers More pagination when scrolling near the end of windowed printings", async () => {
  const onMore = vi.fn();
  const view = await mountPrintings(60, { more: true, onMore });
  try {
    // At index 0, More is not mounted yet because the end of the list is off-window.
    expect(onMore).not.toHaveBeenCalled();

    // Scrolling the printing list near the end mounts More and triggers pagination.
    view.list().scrollTop = 55 * 78;
    view.list().props.onScroll!();
    await view.wait();
    expect(onMore).toHaveBeenCalledTimes(1);

    // Swiping the strip near the end mounts its More trigger too.
    view.strip().props.onTouchStart!();
    view.strip().scrollLeft = 56 * 100;
    view.strip().props.onScroll!();
    await view.wait();
    expect(onMore).toHaveBeenCalledTimes(2);
  } finally {
    await view.close();
  }
});

it("renders small cards (1 to 16 printings) completely without windowing wrappers", async () => {
  for (const count of [1, 16]) {
    const view = await mountPrintings(count);
    try {
      const listRadios = view
        .list()
        .all()
        .filter(({ tagName }) => tagName === "INPUT");
      const stripRadios = view
        .strip()
        .all()
        .filter(({ tagName }) => tagName === "INPUT");
      expect(listRadios).toHaveLength(count);
      expect(stripRadios).toHaveLength(count);
      // No aria-setsize override or spacer custom properties needed when unwindowed.
      expect(listRadios[0]!.getAttribute("aria-setsize")).toBeNull();
      expect(view.strip().style.getPropertyValue("--before")).toBe("");
      // 2 thumbnails per printing (list + strip) + 1 display image on the selected slide.
      const imgs = view.page.all().filter(({ tagName }) => tagName === "IMG");
      expect(imgs).toHaveLength(count * 2 + 1);
    } finally {
      await view.close();
    }
  }
});

it("keeps More IntersectionObservers connected across printing steps with unchanged summaries", async () => {
  let observations = 0;
  const ids = Array.from({ length: 10 }, (_, i) => `p-${i}`);
  const page = await openCardOnce("/?card=bolt&printing=p-0", { strip: true });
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
