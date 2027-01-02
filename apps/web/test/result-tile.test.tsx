import { readFileSync } from "node:fs";
import { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ResultsGrid } from "../app/results-grid";
import { ResultTile } from "../components/ui/result-tile";
import { draw } from "./tiny-browser";

const THUMB = "https://img.test/thumb/bolt.webp";
const GRID = "https://img.test/grid/bolt.webp";

it("renders native 146x204 dimensions with 1x/1.5x srcSet so 1x displays never upscale thumb", () => {
  const html = renderToStaticMarkup(
    <ResultTile name="Lightning Bolt" image={GRID} thumb={THUMB} first prices={[]} />,
  );
  expect(html).toContain(`src="${GRID}"`);
  expect(html).toContain(`srcSet="${THUMB} 1x, ${GRID} 1.5x"`);
  expect(html).toContain('width="146"');
  expect(html).toContain('height="204"');
  expect(html).toContain('loading="eager"');
  expect(html).toContain('fetchPriority="high"');
});

it("omits srcSet when only grid is supplied or thumb matches grid", () => {
  const gridOnly = renderToStaticMarkup(<ResultTile name="Bolt" image={GRID} prices={[]} />);
  expect(gridOnly).toContain(`src="${GRID}"`);
  expect(gridOnly).not.toContain("srcSet=");
  expect(gridOnly).toContain('loading="lazy"');
  expect(gridOnly).toContain('fetchPriority="low"');

  const same = renderToStaticMarkup(
    <ResultTile name="Bolt" image={GRID} thumb={GRID} prices={[]} />,
  );
  expect(same).not.toContain("srcSet=");
});

it("shows a retry fallback when a tile image fails, retries without opening the card modal, omits broken picture from modal history, and recovers on online", async () => {
  const pushState = vi.fn();
  const page = await draw(
    <ResultsGrid
      cards={[
        {
          cardKey: "bolt",
          name: "Lightning Bolt",
          printing: { id: "a", label: "CLU #141" },
          image: GRID,
          thumb: THUMB,
          prices: [],
        },
      ]}
      mode="live"
    />,
    { history: { pushState } },
  );
  try {
    const img = () => page.page.all().find(({ tagName }) => tagName === "IMG");
    const fallback = () =>
      page.page.all().find((node) => node.getAttribute("data-tile-fallback") !== null);
    const retryButton = () => page.page.all().find(({ tagName }) => tagName === "BUTTON");
    const grid = () => page.page.all().find(({ tagName }) => tagName === "DIV")!;
    const anchor = () => page.page.all().find(({ tagName }) => tagName === "A")!;

    expect(img()).toBeDefined();
    expect(fallback()).toBeUndefined();

    // Simulate a dropped connection error on the image.
    img()!.props.onError!();
    await page.wait();
    expect(img()).toBeUndefined();
    expect(fallback()?.textContent).toContain("Card image didn’t load");
    expect(retryButton()?.textContent).toBe("Try again");

    // Opening the card while the tile is in fallback state must not hand over a broken picture.
    (grid().props.onClick as unknown as (e: unknown) => void)({
      preventDefault() {},
      target: anchor(),
      currentTarget: anchor(),
      button: 0,
    });
    expect(pushState).toHaveBeenCalledWith(
      { fromResults: true, picture: undefined },
      "",
      "/?mode=live&card=bolt&printing=a",
    );
    pushState.mockClear();

    // Clicking the retry button restores an eager image without navigating to the modal.
    retryButton()!.props.onClick!();
    await page.wait();
    expect(fallback()).toBeUndefined();
    expect(img()).toBeDefined();
    expect((img()!.props as Record<string, unknown>).loading).toBe("eager");
    expect(pushState).not.toHaveBeenCalled();

    // A second failure returns cleanly to the fallback, and window "online" recovers automatically.
    img()!.props.onError!();
    await page.wait();
    expect(fallback()).toBeDefined();
    dispatchEvent(new Event("online"));
    await page.wait();
    expect(fallback()).toBeUndefined();
    expect(img()).toBeDefined();
  } finally {
    await page.close();
  }
});

it("resets a failed tile cleanly when its card image URLs change", async () => {
  let swap!: () => void;
  function Swappable() {
    const [next, setNext] = useState(false);
    swap = () => setNext(true);
    return (
      <ResultTile
        name="Bolt"
        image={next ? "https://img.test/grid/other.webp" : GRID}
        thumb={next ? "https://img.test/thumb/other.webp" : THUMB}
        prices={[]}
      />
    );
  }
  const page = await draw(<Swappable />);
  try {
    const img = () => page.page.all().find(({ tagName }) => tagName === "IMG");
    const fallback = () =>
      page.page.all().find((node) => node.getAttribute("data-tile-fallback") !== null);
    img()!.props.onError!();
    await page.wait();
    expect(fallback()).toBeDefined();
    swap();
    await page.wait();
    expect(fallback()).toBeUndefined();
    expect((img()!.props as Record<string, unknown>).src).toBe("https://img.test/grid/other.webp");
  } finally {
    await page.close();
  }
});

it("marks background grid tiles lazy with low priority and never high priority", () => {
  const cards = [0, 1, 2].map((i) => ({
    cardKey: `c${i}`,
    name: `Card ${i}`,
    image: `https://img.test/grid/${i}.webp`,
    thumb: `https://img.test/thumb/${i}.webp`,
    prices: [],
  }));
  const html = renderToStaticMarkup(<ResultsGrid cards={cards} mode="live" background />);
  expect(html).not.toContain('loading="eager"');
  expect(html).not.toContain('fetchPriority="high"');
  expect(html.match(/fetchPriority="low"/g)).toHaveLength(3);
});

it("stacks the retry button above the full-tile card link and matches the 146px slot width", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const tileRule = /\[data-results\]\s+article\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const fallbackRule =
    /\[data-results\]\s+article\s*>\s*\[data-tile-fallback\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const controlRule = /\[data-tile-fallback\]\s+button\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(tileRule).toMatch(/\bisolation:\s*isolate\b/);
  expect(fallbackRule).toMatch(/\bwidth:\s*min\(100%,\s*146px\)/);
  expect(controlRule).toMatch(/\bposition:\s*relative\b/);
  expect(controlRule).toMatch(/\bz-index:\s*1\b/);
});
