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
          hidden?: boolean;
          "data-fallback"?: boolean;
          fetchPriority?: string;
        } & Handlers,
    )
    .map((props) => ({ ...props, name: props.src.replace("https://img.test/", "") }));
const names = (page: Page) => pictures(page).map(({ name }) => name);
const large = (page: Page) => pictures(page).find(({ name }) => name.startsWith("display/"))!;
/** Presses the button that shows the card's other side. */
const turn = async (page: Page) => {
  const button = page.page.all().find(({ textContent }) => textContent === "Turn over")!;
  button.props.onClick!();
  await page.wait();
};
/** The large picture arrives and is ready to draw. */
const arrive = async (page: Page) => {
  large(page).onLoad({ currentTarget: { decode: () => Promise.resolve() } });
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
    card: { image: string; thumb?: string },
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
            ...card,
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

it("keeps that image under the large one until that can be drawn, for its own printing only", async () => {
  const page = await opened({ fromResults: true, picture: urls("a").grid });
  expect(page.shown().picture).toBe(urls("a").grid);
  page.asked[0]!.answer(card("a", ["a", "b"]));
  await page.wait();
  expect(names(page)).toEqual(["grid/a", "display/a"]);
  await arrive(page);
  expect(names(page)).toEqual(["display/a"]);

  page.shown().onPrintingChange("b");
  await page.wait(80);
  expect(page.shown().picture).toBeUndefined();
  page.asked[1]!.answer(card("b", ["b"]));
  await page.wait(200);
  expect(names(page)).toEqual(["display/b"]);
  // Going back and forward opens b from this entry.
  expect(page.history.state).toEqual({ fromResults: true });
});

it("keeps a printing-picker thumbnail under the large image until it decodes, then removes it", async () => {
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
  expect(names(page)).toEqual(["thumb/b", "display/b"]);
  await arrive(page);
  expect(names(page)).toEqual(["display/b"]);
});

it("shows no other image for a card opened from a link", async () => {
  const page = await opened(null);
  page.asked[0]!.answer(card("a", ["a"]));
  await page.wait();
  expect(names(page)).toEqual(["display/a"]);
});

it("covers a broken large picture with the good ones, until it loads after all", async () => {
  const page = await opened({ fromResults: true, picture: urls("a").grid });
  const images = ["a", "back"].map((id, face) => ({ face, name: "Bolt", urls: urls(id) }));
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();
  const raised = () =>
    pictures(page)
      .filter((picture) => picture["data-fallback"])
      .map(({ name }) => name);
  expect(raised()).toEqual([]);
  large(page).onError();
  await page.wait();
  expect(raised()).toEqual(["grid/a"]);
  // A failed front and its fallback pictures must all disappear on the back.
  await turn(page);
  expect(
    pictures(page)
      .filter((p) => !p.hidden)
      .map((p) => p.name),
  ).toEqual(["display/back"]);
  expect(raised()).toEqual([]);
  await turn(page);
  expect(raised()).toEqual(["grid/a"]);
  await arrive(page);
  expect(raised()).toEqual([]);
});

it("unmounts a broken thumbnail fallback so it never covers the display image's alt text", async () => {
  const page = await opened(null);
  page.asked[0]!.answer(card("a", ["a"]));
  await page.wait();
  expect(names(page)).toEqual(["display/a"]);

  // Display fails -> tries thumbnail fallback.
  large(page).onError();
  await page.wait();
  expect(names(page)).toEqual(["thumb/a", "display/a"]);
  const thumb = pictures(page).find(({ name }) => name === "thumb/a")!;
  expect(thumb["data-fallback"]).toBe(true);

  // Thumbnail also fails (e.g. dropped connection / 503) -> removes broken overlay.
  thumb.onError();
  await page.wait();
  expect(names(page)).toEqual(["display/a"]);
});

it("ignores a stale decode completion after switching to another printing", async () => {
  const page = await opened(null);
  const first = card("a", ["a", "b"]);
  first.details.printings[1]!.thumbnail = urls("b").thumb;
  page.asked[0]!.answer(first);
  await page.wait();

  let resolveStaleDecode!: () => void;
  large(page).onLoad({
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
  expect(names(page)).toEqual(["thumb/b", "display/b"]);

  // Stale decode for a resolves now: b's preview thumbnail must stay until b itself decodes.
  resolveStaleDecode();
  await page.wait();
  expect(names(page)).toEqual(["thumb/b", "display/b"]);
});

it("ignores a stale decode from an earlier visit after rapid A -> B -> A switching", async () => {
  const page = await opened({ fromResults: true, picture: urls("a").grid });
  page.asked[0]!.answer(card("a", ["a", "b"]));
  await page.wait();
  expect(names(page)).toEqual(["grid/a", "display/a"]);

  let resolveVisit1!: () => void;
  large(page).onLoad({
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
  expect(names(page)).toEqual(["grid/a", "display/a"]);

  // Resolving visit #1's stale decode must not prematurely mark visit #2 drawn.
  resolveVisit1();
  await page.wait();
  expect(names(page)).toEqual(["grid/a", "display/a"]);

  // Visit #2's own decode marks it drawn and removes the grid image cleanly.
  await arrive(page);
  expect(names(page)).toEqual(["display/a"]);
});

it("handles failed front + failed thumb + DFC flip cleanly without retrying the broken thumb", async () => {
  const images = ["front", "back"].map((id, face) => ({ face, name: id, urls: urls(id) }));
  const page = await opened(null);
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();

  large(page).onError();
  await page.wait();
  expect(names(page)).toEqual(["thumb/front", "display/front"]);

  pictures(page)
    .find(({ name }) => name === "thumb/front")!
    .onError();
  await page.wait();
  expect(names(page)).toEqual(["display/front"]);

  // Flip to back face and back to front: back renders cleanly and broken thumb stays unmounted.
  await turn(page);
  expect(
    pictures(page)
      .filter((p) => !p.hidden)
      .map((p) => p.name),
  ).toEqual(["display/back"]);

  await turn(page);
  expect(names(page)).toEqual(["display/front"]);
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
  expect(names(page)).toEqual(["display/b"]);
});

it("prioritizes the front card image and holds off on the back face until it draws or turns over", async () => {
  const images = ["front", "back"].map((id, face) => ({ face, name: id, urls: urls(id) }));
  const page = await opened(null);
  page.asked[0]!.answer(found("a", ["a"], { images }));
  await page.wait();

  const priorities = () => pictures(page).map(({ name, fetchPriority }) => [name, fetchPriority]);

  // Front loads with high priority; back does not compete before front draws or the player turns it.
  expect(priorities()).toEqual([["display/front", "high"]]);

  // Turning over before front finishes mounts the back immediately with high priority.
  await turn(page);
  expect(priorities()).toEqual([
    ["display/front", "high"],
    ["display/back", "high"],
  ]);

  // Turning back before front draws hides the back again; once front draws, back loads at low priority.
  await turn(page);
  expect(names(page)).toEqual(["display/front"]);
  await arrive(page);
  expect(priorities()).toEqual([
    ["display/front", "high"],
    ["display/back", "low"],
  ]);
});
