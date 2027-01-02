import { readFileSync } from "node:fs";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ResultsGrid } from "../app/results-grid";
import type { CardModalProps } from "../components/ui/card-modal/context";
import { ResultTile } from "../components/ui/result-tile";
import { draw, found, openCardOnce } from "./tiny-browser";

// The dialog only draws in a real page.
vi.mock("@base-ui/react/dialog", () => {
  const part = ({ children }: { children?: ReactNode }) => children;
  const names = ["Root", "Portal", "Viewport", "Popup", "Title", "Close"];
  return {
    Dialog: { ...Object.fromEntries(names.map((name) => [name, part])), Backdrop: () => null },
  };
});

type Page = Awaited<ReturnType<typeof openCardOnce>>;
type Handlers = { onLoad: (event: unknown) => void; onError: () => void };

const urls = (id: string) => ({
  thumb: `https://img.test/thumb/${id}`,
  grid: `https://img.test/grid/${id}`,
  display: `https://img.test/display/${id}`,
});
const card = (id: string, list: string[]) =>
  found(id, list, { images: [{ face: 0, name: "Bolt", urls: urls(id) }] });
/** The pictures on the selected card, such as "grid/a", from the bottom up. */
const pictures = (page: Page) =>
  page
    .card()
    .all()
    .filter(({ tagName }) => tagName === "IMG")
    .map(
      ({ props }) =>
        props as unknown as {
          src: string;
          srcSet?: string;
          hidden?: boolean;
          "data-fallback"?: boolean;
          fetchPriority?: string;
        } & Handlers,
    )
    .map((props) => ({ ...props, name: props.src.replace("https://img.test/", "") }));
const names = (page: Page) => pictures(page).map(({ name }) => name);
/** The main front-face hero image (distinguished from tile/thumb fallbacks by fetchPriority). */
const hero = (page: Page) => pictures(page).find(({ fetchPriority }) => fetchPriority === "high")!;
/** Presses the button that shows the card's other side. */
const turn = async (page: Page) => {
  const button = page.page.all().find(({ textContent }) => textContent === "Turn over")!;
  button.props.onClick!();
  await page.wait();
};
/** The hero picture arrives and is ready to draw. */
const arrive = async (page: Page) => {
  hero(page).onLoad({ currentTarget: { decode: () => Promise.resolve() } });
  await page.wait();
};

/** Taps a result tile whose picture is in this state, and returns what the history then holds. */
async function tap(image: { complete: boolean; naturalWidth: number }, delegated = false) {
  const pushState = vi.fn<(state: { fromResults: boolean; picture?: string }) => void>();
  const element = delegated
    ? createElement(ResultsGrid, {
        cards: [
          {
            cardKey: "bolt",
            name: "Bolt",
            printing: { id: "a", label: "SET #1" },
            image: urls("a").grid,
            prices: [],
          },
        ],
        mode: "live",
      })
    : createElement(ResultTile, {
        name: "Bolt",
        image: urls("a").grid,
        href: "/?card=bolt&printing=a",
        prices: [],
      });
  const page = await draw(element, { history: { pushState } });
  const find = (name: string) => page.page.all().find(({ tagName }) => tagName === name)!;
  const anchor = find("A");
  Object.assign(find("IMG"), image, { src: urls("a").grid });
  const clickEvent = { preventDefault() {}, target: anchor, currentTarget: anchor, button: 0 };
  if (delegated) (find("DIV").props.onClick as unknown as (e: unknown) => void)(clickEvent);
  else (anchor.props.onClick as unknown as (e: unknown) => void)(clickEvent);
  await page.close();
  return pushState.mock.calls[0]![0];
}

const opened = (state: unknown) => openCardOnce("/?card=bolt&printing=a", { card: true, state });

it("hands over the result tile's card image, unless it failed and would be asked for again", async () => {
  const picture = urls("a").grid;
  for (const delegated of [false, true]) {
    expect(await tap({ complete: true, naturalWidth: 488 }, delegated)).toEqual({
      fromResults: true,
      picture,
    });
    expect(await tap({ complete: false, naturalWidth: 0 }, delegated)).toEqual({
      fromResults: true,
      picture,
    });
    expect(await tap({ complete: true, naturalWidth: 0 }, delegated)).toEqual({
      fromResults: true,
    });
  }
});

it("prefers the tile's chosen currentSrc over its fallback src when opening the card modal", async () => {
  const pushState = vi.fn<(state: { fromResults: boolean; picture?: string }) => void>();
  const page = await draw(
    createElement(ResultsGrid, {
      cards: [
        {
          cardKey: "bolt",
          name: "Bolt",
          printing: { id: "a", label: "SET #1" },
          image: urls("a").grid,
          thumb: urls("a").thumb,
          prices: [],
        },
      ],
      mode: "live",
    }),
    { history: { pushState } },
  );
  const find = (name: string) => page.page.all().find(({ tagName }) => tagName === name)!;
  const anchor = find("A");
  Object.assign(find("IMG"), {
    complete: true,
    naturalWidth: 146,
    src: urls("a").grid,
    currentSrc: urls("a").thumb,
  });
  (find("DIV").props.onClick as unknown as (e: unknown) => void)({
    preventDefault() {},
    target: anchor,
    currentTarget: anchor,
    button: 0,
  });
  await page.close();
  expect(pushState.mock.calls[0]![0]).toEqual({
    fromResults: true,
    picture: urls("a").thumb,
  });
});

it("omits picture for an incomplete responsive tile before currentSrc resolves, but keeps src for a plain tile", async () => {
  const tapWithState = async (
    cardProp: { image: string; thumb?: string },
    imgProps: {
      complete: boolean;
      naturalWidth: number;
      src: string;
      currentSrc: string;
      srcset: string;
    },
  ) => {
    const pushState = vi.fn<(state: { fromResults: boolean; picture?: string }) => void>();
    const page = await draw(
      createElement(ResultsGrid, {
        cards: [
          {
            cardKey: "bolt",
            name: "Bolt",
            printing: { id: "a", label: "SET #1" },
            ...cardProp,
            prices: [],
          },
        ],
        mode: "live",
      }),
      { history: { pushState } },
    );
    const find = (name: string) => page.page.all().find(({ tagName }) => tagName === name)!;
    const anchor = find("A");
    Object.assign(find("IMG"), imgProps);
    (find("DIV").props.onClick as unknown as (e: unknown) => void)({
      preventDefault() {},
      target: anchor,
      currentTarget: anchor,
      button: 0,
    });
    await page.close();
    return pushState.mock.calls[0]![0];
  };

  const responsiveSrcset = `${urls("a").thumb} 1x, ${urls("a").grid} 1.5x`;
  expect(
    await tapWithState(
      { image: urls("a").grid, thumb: urls("a").thumb },
      {
        complete: false,
        naturalWidth: 0,
        src: urls("a").grid,
        currentSrc: "",
        srcset: responsiveSrcset,
      },
    ),
  ).toEqual({
    fromResults: true,
    picture: undefined,
  });

  expect(
    await tapWithState(
      { image: urls("a").grid },
      {
        complete: false,
        naturalWidth: 0,
        src: urls("a").grid,
        currentSrc: "",
        srcset: "",
      },
    ),
  ).toEqual({
    fromResults: true,
    picture: urls("a").grid,
  });
});

it("shows that image while the card loads", async () => {
  const { CardModal } = await vi.importActual<{
    CardModal: (props: CardModalProps) => ReactElement;
  }>("../components/ui/card-modal");
  const loading = (picture?: string) =>
    renderToStaticMarkup(
      <CardModal
        picture={picture}
        printings={[]}
        status="loading"
        link="/"
        onRetry={() => {}}
        onPrintingChange={() => {}}
        onClose={() => {}}
      />,
    );
  expect(loading(urls("a").grid)).toContain(`<img src="${urls("a").grid}" alt=""`);
  expect(loading()).not.toContain("<img");
  expect(loading()).toContain('role="status">Loading card…');
});

it("sizes [data-picture] to exact 2x Retina for 488px grid images and emits 2x/3x srcSet on front and back", async () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const match = /\[data-picture\]\s*\{[^}]*max-width:\s*([\d.]+)rem/.exec(css);
  expect(match).not.toBeNull();
  const cssPx = Number(match![1]) * 16;
  // Exact 2.00x Retina native resolution with 0% upscaling for 488x680 grid.webp.
  expect(cssPx).toBe(244);
  expect(cssPx * 2).toBe(488);

  const images = ["front", "back"].map((id, face) => ({ face, name: id, urls: urls(id) }));
  const page = await opened(null);
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();

  const front = hero(page);
  expect(front.src).toBe(urls("front").grid);
  expect(front.srcSet).toBe(`${urls("front").grid} 2x, ${urls("front").display} 3x`);

  await arrive(page);
  const back = pictures(page).find(({ name }) => name === "grid/back")!;
  expect(back.src).toBe(urls("back").grid);
  expect(back.srcSet).toBe(`${urls("back").grid} 2x, ${urls("back").display} 3x`);
});

it("falls back cleanly to display without srcSet when urls.grid is absent", async () => {
  const missingGrid = {
    thumb: "https://img.test/thumb/a",
    grid: "",
    display: "https://img.test/display/a",
  };
  const page = await opened({ fromResults: true, picture: "https://img.test/tile/a" });
  page.asked[0]!.answer(
    found("a", ["a"], { images: [{ face: 0, name: "Bolt", urls: missingGrid }] }),
  );
  await page.wait();
  expect(names(page)).toEqual(["tile/a", "display/a"]);
  expect(hero(page).src).toBe("https://img.test/display/a");
  expect(hero(page).srcSet).toBeUndefined();
  await arrive(page);
  expect(names(page)).toEqual(["display/a"]);
});

it.each([true, false])(
  "keeps the next printing visible after turning over (thumbnail: %s)",
  async (hasThumb) => {
    const page = await opened(null);
    const images = ["a", "back"].map((id, face) => ({ face, name: id, urls: urls(id) }));
    const reply = found("a", ["a", "b"], { images });
    if (hasThumb) reply.details.printings[1]!.thumbnail = urls("b").thumb;
    page.asked[0]!.answer(reply);
    await page.wait();
    await turn(page);
    page.shown().onPrintingChange("b");
    await page.wait(80);
    function checkFallback() {
      if (hasThumb) {
        expect(
          pictures(page)
            .filter((p) => !p.hidden)
            .map((p) => p.name),
        ).toEqual(["thumb/b"]);
      } else {
        const placeholder = page
          .card()
          .all()
          .find(
            (node) =>
              node.tagName === "SPAN" &&
              node.textContent === "No card image" &&
              node.getAttribute("data-picture") === null,
          );
        expect(placeholder).toBeDefined();
        expect(placeholder!.getAttribute("hidden")).toBeNull();
      }
    }
    checkFallback();
    page.asked[1]!.answer({ status: "failed" });
    await page.wait();
    expect(page.shown().status).toBe("failed");
    checkFallback();
  },
);

it("avoids stacking duplicate grid images on 2x, keeps distinct 1x tile picture until drawn, and drops it on printing change", async () => {
  // On 2x DPR, tile passed grid/a which equals hero grid/a -> no duplicate grid <img>.
  const page = await opened({ fromResults: true, picture: urls("a").grid });
  expect(page.shown().picture).toBe(urls("a").grid);
  page.asked[0]!.answer(card("a", ["a", "b"]));
  await page.wait();
  expect(names(page)).toEqual(["grid/a"]);
  expect(hero(page).srcSet).toBe(`${urls("a").grid} 2x, ${urls("a").display} 3x`);

  page.shown().onPrintingChange("b");
  await page.wait(80);
  expect(page.shown().picture).toBeUndefined();
  page.asked[1]!.answer(card("b", ["b"]));
  await page.wait(200);
  expect(names(page)).toEqual(["grid/b"]);
  // Going back and forward opens b from this entry.
  expect(page.history.state).toEqual({ fromResults: true });
});

it("keeps a distinct 1x tile thumbnail under the 2x grid hero until drawn", async () => {
  // On 1x DPR, ResultTile passed thumb/a (distinct from hero grid/a) -> stays under hero until drawn.
  const oneX = await opened({ fromResults: true, picture: urls("a").thumb });
  oneX.asked[0]!.answer(card("a", ["a"]));
  await oneX.wait();
  expect(names(oneX)).toEqual(["thumb/a", "grid/a"]);
  await arrive(oneX);
  expect(names(oneX)).toEqual(["grid/a"]);
});

it("keeps the tile grid image under the 3x display hero until drawn, and covers a broken hero", async () => {
  const page = await opened({ fromResults: true, picture: urls("a").grid });
  vi.stubGlobal("devicePixelRatio", 3);
  const images = ["a", "back"].map((id, face) => ({ face, name: "Bolt", urls: urls(id) }));
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();
  // On 3x DPR, tile grid/a sits beneath the hero until display/a draws (without fetching thumb/a).
  expect(names(page)).toEqual(["grid/a", "grid/a"]);

  const raised = () =>
    pictures(page)
      .filter((picture) => picture["data-fallback"])
      .map(({ name }) => name);
  expect(raised()).toEqual([]);
  hero(page).onError();
  await page.wait();
  expect(raised()).toEqual(["grid/a"]);
  // A failed front and its fallback pictures must all disappear on the back.
  await turn(page);
  expect(
    pictures(page)
      .filter((p) => !p.hidden)
      .map((p) => p.name),
  ).toEqual(["grid/back"]);
  expect(raised()).toEqual([]);
  await turn(page);
  expect(raised()).toEqual(["grid/a"]);
  await arrive(page);
  expect(raised()).toEqual([]);
  expect(names(page)).toEqual(["grid/a", "grid/back"]);
});

it("marks an already-complete cached hero drawn immediately in useLayoutEffect", async () => {
  const page = await opened({ fromResults: true, picture: urls("front").grid });
  const createEl = document.createElement.bind(document);
  // Simulate browser cache hit: newly created hero <img> is already complete with naturalWidth 488.
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    const el = createEl(tag);
    if (tag.toLowerCase() === "img") {
      Object.assign(el, { complete: true, naturalWidth: 488 });
    }
    return el;
  });
  const images = ["front", "back"].map((id, face) => ({ face, name: id, urls: urls(id) }));
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();
  // Because front was immediately marked drawn in useLayoutEffect, back mounts at low priority
  // without waiting for onLoad.
  expect(pictures(page).map(({ name, fetchPriority }) => [name, fetchPriority])).toEqual([
    ["grid/front", "high"],
    ["grid/back", "low"],
  ]);
});

it("keeps a printing-picker thumbnail under the hero image until it decodes, then removes it", async () => {
  const page = await opened(null);
  const first = card("a", ["a", "b"]);
  first.details.printings[1]!.thumbnail = urls("b").thumb;
  page.asked[0]!.answer(first);
  await page.wait();
  await arrive(page);

  page.shown().onPrintingChange("b");
  await page.wait();
  expect(names(page)).toEqual(["thumb/b"]);
  page.asked[1]!.answer(card("b", ["b"]));
  await page.wait();
  expect(names(page)).toEqual(["thumb/b", "grid/b"]);
  await arrive(page);
  expect(names(page)).toEqual(["grid/b"]);
});

it("shows no other image for a card opened from a link", async () => {
  const page = await opened(null);
  page.asked[0]!.answer(card("a", ["a"]));
  await page.wait();
  expect(names(page)).toEqual(["grid/a"]);
});

it("covers a broken hero with the thumbnail on 2x, until it loads after all", async () => {
  const page = await opened({ fromResults: true, picture: urls("a").grid });
  const images = ["a", "back"].map((id, face) => ({ face, name: "Bolt", urls: urls(id) }));
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();
  const raised = () =>
    pictures(page)
      .filter((picture) => picture["data-fallback"])
      .map(({ name }) => name);
  expect(raised()).toEqual([]);
  hero(page).onError();
  await page.wait();
  expect(raised()).toEqual(["thumb/a"]);
  await turn(page);
  expect(
    pictures(page)
      .filter((p) => !p.hidden)
      .map((p) => p.name),
  ).toEqual(["grid/back"]);
  expect(raised()).toEqual([]);
  await turn(page);
  expect(raised()).toEqual(["thumb/a"]);
  await arrive(page);
  expect(raised()).toEqual([]);
});

it("unmounts a broken thumbnail fallback so it never covers the hero image's alt text", async () => {
  const page = await opened(null);
  page.asked[0]!.answer(card("a", ["a"]));
  await page.wait();
  expect(names(page)).toEqual(["grid/a"]);

  // Hero fails -> tries thumbnail fallback.
  hero(page).onError();
  await page.wait();
  expect(names(page)).toEqual(["thumb/a", "grid/a"]);
  const thumb = pictures(page).find(({ name }) => name === "thumb/a")!;
  expect(thumb["data-fallback"]).toBe(true);

  // Thumbnail also fails (e.g. dropped connection / 503) -> removes broken overlay.
  thumb.onError();
  await page.wait();
  expect(names(page)).toEqual(["grid/a"]);
});

it("ignores a stale decode completion after switching to another printing", async () => {
  const page = await opened(null);
  const first = card("a", ["a", "b"]);
  first.details.printings[1]!.thumbnail = urls("b").thumb;
  page.asked[0]!.answer(first);
  await page.wait();

  let resolveStaleDecode!: () => void;
  hero(page).onLoad({
    currentTarget: {
      decode: () =>
        new Promise<void>((resolve) => {
          resolveStaleDecode = resolve;
        }),
    },
  });

  // Switch to printing b before a's decode resolves.
  page.shown().onPrintingChange("b");
  await page.wait();
  page.asked[1]!.answer(card("b", ["b"]));
  await page.wait();
  expect(names(page)).toEqual(["thumb/b", "grid/b"]);

  // Stale decode for a resolves now: b's preview thumbnail must stay until b itself decodes.
  resolveStaleDecode();
  await page.wait();
  expect(names(page)).toEqual(["thumb/b", "grid/b"]);
});

it("ignores a stale decode from an earlier visit after rapid A -> B -> A switching", async () => {
  const page = await opened({ fromResults: true, picture: urls("a").thumb });
  page.asked[0]!.answer(card("a", ["a", "b"]));
  await page.wait();
  expect(names(page)).toEqual(["thumb/a", "grid/a"]);

  let resolveVisit1!: () => void;
  hero(page).onLoad({
    currentTarget: {
      decode: () =>
        new Promise<void>((resolve) => {
          resolveVisit1 = resolve;
        }),
    },
  });

  // Switch A -> B -> A before visit #1's decode resolves.
  page.shown().onPrintingChange("b");
  await page.wait();
  page.asked[1]!.answer(card("b", ["b"]));
  await page.wait();

  page.shown().onPrintingChange("a");
  await page.wait();
  expect(names(page)).toEqual(["thumb/a", "grid/a"]);

  // Resolving visit #1's stale decode must not prematurely mark visit #2 drawn.
  resolveVisit1();
  await page.wait();
  expect(names(page)).toEqual(["thumb/a", "grid/a"]);

  // Visit #2's own decode marks it drawn and removes the tile image cleanly.
  await arrive(page);
  expect(names(page)).toEqual(["grid/a"]);
});

it("handles failed front + failed thumb + DFC flip cleanly without retrying the broken thumb", async () => {
  const images = ["front", "back"].map((id, face) => ({ face, name: id, urls: urls(id) }));
  const page = await opened(null);
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();

  hero(page).onError();
  await page.wait();
  expect(names(page)).toEqual(["thumb/front", "grid/front"]);

  pictures(page)
    .find(({ name }) => name === "thumb/front")!
    .onError();
  await page.wait();
  expect(names(page)).toEqual(["grid/front"]);

  // Flip to back face and back to front: back renders cleanly and broken thumb stays unmounted.
  await turn(page);
  expect(
    pictures(page)
      .filter((p) => !p.hidden)
      .map((p) => p.name),
  ).toEqual(["grid/back"]);

  await turn(page);
  expect(names(page)).toEqual(["grid/front"]);
});

it("does not retry a printing-picker thumbnail that already failed before details arrived", async () => {
  const page = await opened(null);
  const first = card("a", ["a", "b"]);
  first.details.printings[1]!.thumbnail = urls("b").thumb;
  page.asked[0]!.answer(first);
  await page.wait();

  page.shown().onPrintingChange("b");
  await page.wait();
  expect(names(page)).toEqual(["thumb/b"]);

  // Thumbnail fails while waiting for /card-details?size=1.
  pictures(page)
    .find(({ name }) => name === "thumb/b")!
    .onError();
  await page.wait();
  expect(names(page)).toEqual([]);

  // When printing b's details arrive with the exact same thumb URL, do not remount it.
  page.asked[1]!.answer(card("b", ["b"]));
  await page.wait();
  expect(names(page)).toEqual(["grid/b"]);
});

it("prioritizes the front card image and holds off on the back face until it draws or turns over", async () => {
  const images = ["front", "back"].map((id, face) => ({ face, name: id, urls: urls(id) }));
  const page = await opened(null);
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();

  const priorities = () => pictures(page).map(({ name, fetchPriority }) => [name, fetchPriority]);

  // Front loads with high priority; back does not compete before front draws or the player turns it.
  expect(priorities()).toEqual([["grid/front", "high"]]);

  // Turning over before front finishes mounts the back immediately with high priority.
  await turn(page);
  expect(priorities()).toEqual([
    ["grid/front", "high"],
    ["grid/back", "high"],
  ]);

  // Turning back before front draws hides the back again; once front draws, back loads at low priority.
  await turn(page);
  expect(names(page)).toEqual(["grid/front"]);
  await arrive(page);
  expect(priorities()).toEqual([
    ["grid/front", "high"],
    ["grid/back", "low"],
  ]);
});
