import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ResultsGrid } from "../app/results-grid";
import { ResultTile } from "../components/ui/result-tile";
import { draw } from "./tiny-browser";

const THUMB = "https://img.test/thumb/bolt.webp";
const GRID = "https://img.test/grid/bolt.webp";

it("renders responsive 1x/2x srcSet with explicit card dimensions when both thumb and grid exist", () => {
  const html = renderToStaticMarkup(
    <ResultTile name="Lightning Bolt" image={GRID} thumb={THUMB} first prices={[]} />,
  );
  expect(html).toContain(`src="${GRID}"`);
  expect(html).toContain(`srcSet="${THUMB} 1x, ${GRID} 2x"`);
  expect(html).toContain('width="160"');
  expect(html).toContain('height="223"');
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

it("shows a retry fallback when a tile image fails, retries without opening the card modal, and recovers on online", async () => {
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

    expect(img()).toBeDefined();
    expect(fallback()).toBeUndefined();

    // Simulate a dropped connection error on the image.
    img()!.props.onError!();
    await page.wait();
    expect(img()).toBeUndefined();
    expect(fallback()?.textContent).toContain("Card image didn’t load");
    expect(retryButton()?.textContent).toBe("Try again");

    // Clicking the retry button restores an eager image without navigating to the modal.
    retryButton()!.props.onClick!();
    await page.wait();
    expect(fallback()).toBeUndefined();
    expect(img()).toBeDefined();
    expect((img()!.props as Record<string, unknown>).loading).toBe("eager");
    expect(pushState).not.toHaveBeenCalled();

    // Failing again and firing window "online" automatically restores the image.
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

it("stacks the retry button above the full-tile card link without leaking out of the tile", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const tileRule = /\[data-results\]\s+article\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const controlRule = /\[data-tile-fallback\]\s+button\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(tileRule).toMatch(/\bisolation:\s*isolate\b/);
  expect(controlRule).toMatch(/\bposition:\s*relative\b/);
  expect(controlRule).toMatch(/\bz-index:\s*1\b/);
});
