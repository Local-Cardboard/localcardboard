import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { draw, found } from "./tiny-browser";

const modal = { loads: 0, here: true, stalled: false };

beforeEach(() => {
  modal.loads = 0;
  modal.here = true;
  modal.stalled = false;
  vi.resetModules();
  vi.doMock("../components/ui/card-modal", () => {
    modal.loads++;
    if (modal.stalled) return new Promise(() => {});
    if (!modal.here) throw new Error("Failed to load chunk");
    return { CardModal: () => "card modal" };
  });
});

async function mount(search: string, globals: Record<string, unknown> = {}) {
  const { OpenCard } = await import("../app/open-card");
  const location = new URL(`https://web.test/${search}`);
  const drawn = await draw(
    <AppRouterContext value={{ replace: vi.fn() } as never}>
      <SearchParamsContext value={location.searchParams}>
        <OpenCard mode="mock" />
      </SearchParamsContext>
    </AppRouterContext>,
    {
      location,
      history: { state: null, back: vi.fn(), replaceState: vi.fn() },
      fetch: () => new Promise(() => {}),
      ...globals,
    },
  );
  onTestFinished(drawn.close);
  return drawn;
}

it("does not load CardModal on the results page when no card is open", async () => {
  const drawn = await mount("?q=bolt");
  await drawn.wait(100);
  expect(modal.loads).toBe(0);
  expect(drawn.page.textContent).toBe("");
});

it("loads CardModal lazily once a card link is opened", async () => {
  const drawn = await mount("?card=bolt");
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(modal.loads).toBe(1);
    expect(drawn.page.textContent).toBe("card modal");
  });
});

it("reloads once when a stale deploy removed the CardModal chunk", async () => {
  modal.here = false;
  const reload = vi.fn<() => void>();
  const drawn = await mount("?card=bolt", {
    location: Object.assign(new URL("https://web.test/?card=bolt"), { reload }),
    performance: { getEntriesByType: () => [{ type: "navigate" }] },
    fetch: (input: unknown, init?: RequestInit) =>
      init?.method === "HEAD" ? Promise.resolve({ ok: true }) : new Promise(() => {}),
  });
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(reload).toHaveBeenCalledOnce();
  });
});

it("shows an offline fallback instead of crashing when CardModal fails to load offline, and recovers on retry", async () => {
  modal.here = false;
  const reload = vi.fn<() => void>();
  const drawn = await mount("?card=bolt", {
    location: Object.assign(new URL("https://web.test/?card=bolt"), { reload }),
    performance: { getEntriesByType: () => [{ type: "navigate" }] },
    fetch: () => Promise.reject(new Error("Offline")),
  });
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(drawn.page.textContent).toContain("This card didn’t load");
  });
  expect(reload).not.toHaveBeenCalled();

  modal.here = true;
  const tryAgain = drawn.page
    .all()
    .find((node) => node.tagName === "BUTTON" && node.textContent === "Try again")!;
  tryAgain.props.onClick!();
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(drawn.page.textContent).toBe("card modal");
  });
  expect(reload).not.toHaveBeenCalled();
});

it("moves focus into the offline fallback dialog, traps Tab, dismisses on Escape, and restores focus", async () => {
  modal.here = false;
  const { OpenCard } = await import("../app/open-card");
  const location = new URL("https://web.test/?card=bolt");
  const back = vi.fn<() => void>();
  let toggle!: (open: boolean) => void;
  const { useState } = await import("react");
  function Harness() {
    const [open, setOpen] = useState(false);
    toggle = setOpen;
    return (
      <>
        <button type="button">Result tile</button>
        {open && (
          <AppRouterContext value={{ replace: vi.fn() } as never}>
            <SearchParamsContext value={location.searchParams}>
              <OpenCard mode="mock" />
            </SearchParamsContext>
          </AppRouterContext>
        )}
      </>
    );
  }
  const drawn = await draw(<Harness />, {
    location,
    history: { state: { fromResults: true }, back, replaceState: vi.fn() },
    fetch: () => Promise.reject(new Error("Offline")),
  });
  onTestFinished(drawn.close);

  // Focus the result tile before opening the card offline, as in a keyboard/click activation.
  const tile = drawn.page
    .all()
    .find((node) => node.tagName === "BUTTON" && node.textContent === "Result tile")!;
  tile.focus();
  expect(Object.is(document.activeElement, tile)).toBe(true);

  toggle(true);
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(drawn.page.all().some((node) => node.tagName === "DIALOG")).toBe(true);
  });

  const dialog = drawn.page.all().find((node) => node.tagName === "DIALOG")!;
  const closeButton = drawn.page
    .all()
    .find((node) => node.tagName === "BUTTON" && node.textContent === "Close")!;
  const tryAgain = drawn.page
    .all()
    .find((node) => node.tagName === "BUTTON" && node.textContent === "Try again")!;

  // Focus moves off the trigger into the fallback dialog.
  expect(dialog.getAttribute("open")).toBe("");
  expect(Object.is(document.activeElement, closeButton)).toBe(true);

  // Shift+Tab from first button wraps to last button; Tab from last wraps to first.
  const key = (k: string, shiftKey = false) => {
    const preventDefault = vi.fn();
    (dialog.props.onKeyDown as unknown as (e: unknown) => void)({
      key: k,
      shiftKey,
      preventDefault,
    });
    return preventDefault;
  };
  expect(key("Tab", true)).toHaveBeenCalledOnce();
  expect(Object.is(document.activeElement, tryAgain)).toBe(true);
  expect(key("Tab", false)).toHaveBeenCalledOnce();
  expect(Object.is(document.activeElement, closeButton)).toBe(true);

  // Escape dismisses once and ignores a follow-up native cancel event.
  expect(key("Escape")).toHaveBeenCalledOnce();
  const cancelPrevent = vi.fn();
  (dialog.props.onCancel as unknown as (e: unknown) => void)({ preventDefault: cancelPrevent });
  expect(cancelPrevent).toHaveBeenCalledOnce();
  expect(back).toHaveBeenCalledOnce();

  // Unmounting restores focus to the result tile behind the dialog.
  toggle(false);
  await drawn.wait();
  expect(Object.is(document.activeElement, tile)).toBe(true);
});

it("focuses Close in the SSR hero, traps Tab, dismisses once on Escape/backdrop, restores focus, and mirrors header/printing layout", async () => {
  modal.stalled = true;
  const { OpenCard } = await import("../app/open-card");
  const location = new URL("https://web.test/?card=bolt&printing=a");
  const replace = vi.fn();
  const reply = found("a", ["a", "b"], {
    setCode: "fdc",
    setName: "Foundations Commander",
    collectorNumber: "163",
    setSymbol: "/api/set-symbols/fdc.svg",
    images: [
      {
        face: 0,
        name: "Bolt",
        urls: {
          thumb: "https://img.test/t/a",
          grid: "https://img.test/g/a",
          display: "https://img.test/d/a",
        },
      },
    ],
  });
  let toggle!: (open: boolean) => void;
  const { useState } = await import("react");
  function Harness() {
    const [open, setOpen] = useState(false);
    toggle = setOpen;
    return (
      <>
        <button type="button">Background control</button>
        {open && (
          <AppRouterContext value={{ replace } as never}>
            <SearchParamsContext value={location.searchParams}>
              <OpenCard
                mode="live"
                initialCard={{ card: "bolt", printing: "a", mode: "live", reply }}
              />
            </SearchParamsContext>
          </AppRouterContext>
        )}
      </>
    );
  }
  const drawn = await draw(<Harness />, {
    location,
    history: { state: null, back: vi.fn(), replaceState: vi.fn() },
    fetch: () => new Promise(() => {}),
  });
  onTestFinished(drawn.close);

  const bg = drawn.page
    .all()
    .find((node) => node.tagName === "BUTTON" && node.textContent === "Background control")!;
  bg.focus();
  expect(Object.is(document.activeElement, bg)).toBe(true);

  toggle(true);
  await drawn.wait();

  const hero = drawn.page.all().find((node) => node.getAttribute("data-ssr-card") !== null)!;
  expect(hero).toBeDefined();
  const closeButton = hero
    .all()
    .find((node) => node.tagName === "BUTTON" && node.textContent === "Close")!;

  // Focus moves from background control onto Close; mana cost & multi-printing button geometry are mirrored.
  expect(Object.is(document.activeElement, closeButton)).toBe(true);
  expect(hero.all().some((node) => node.getAttribute("data-ssr-mana") !== null)).toBe(true);
  expect(hero.all().some((node) => node.getAttribute("data-ssr-symbol") !== null)).toBe(true);
  const printingButton = hero
    .all()
    .find((node) => node.tagName === "BUTTON" && node.textContent.includes("2 printings"));
  expect(printingButton).toBeDefined();

  // Tab and Shift+Tab stay confined to Close instead of reaching background controls.
  for (const shiftKey of [false, true]) {
    const tab = Object.assign(new Event("keydown"), {
      key: "Tab",
      shiftKey,
      preventDefault: vi.fn(),
    });
    dispatchEvent(tab);
    expect(tab.preventDefault).toHaveBeenCalledOnce();
    expect(Object.is(document.activeElement, closeButton)).toBe(true);
  }

  // Pressing Escape restores focus to the background control and dismisses once.
  const esc = Object.assign(new Event("keydown"), { key: "Escape", preventDefault: vi.fn() });
  dispatchEvent(esc);
  expect(esc.preventDefault).toHaveBeenCalledOnce();
  expect(replace).toHaveBeenCalledOnce();
  expect(Object.is(document.activeElement, bg)).toBe(true);

  // Clicking the viewport backdrop afterwards does not double-fire close.
  const viewport = drawn.page.all().find((node) => node.getAttribute("data-viewport") !== null)!;
  (viewport.props.onClick as unknown as (e: unknown) => void)({
    target: viewport,
    currentTarget: viewport,
  });
  expect(replace).toHaveBeenCalledOnce();
});

it("omits the mana cost slot and uses a plain div printing row for single-printing costless cards", async () => {
  modal.stalled = true;
  const { OpenCard } = await import("../app/open-card");
  const location = new URL("https://web.test/?card=land&printing=a");
  const reply = found("a", ["a"], {
    setCode: "lea",
    setName: "Alpha",
    collectorNumber: "295",
    images: [
      {
        face: 0,
        name: "Mountain",
        urls: {
          thumb: "https://img.test/t/a",
          grid: "https://img.test/g/a",
          display: "https://img.test/d/a",
        },
      },
    ],
  });
  reply.details.card.manaCost = "";
  reply.details.faces = [];

  const drawn = await draw(
    <AppRouterContext value={{ replace: vi.fn() } as never}>
      <SearchParamsContext value={location.searchParams}>
        <OpenCard mode="live" initialCard={{ card: "land", printing: "a", mode: "live", reply }} />
      </SearchParamsContext>
    </AppRouterContext>,
    {
      location,
      history: { state: null, back: vi.fn(), replaceState: vi.fn() },
      fetch: () => new Promise(() => {}),
    },
  );
  onTestFinished(drawn.close);

  const hero = drawn.page.all().find((node) => node.getAttribute("data-ssr-card") !== null)!;
  expect(hero.all().some((node) => node.getAttribute("data-ssr-mana") !== null)).toBe(false);
  expect(
    hero.all().some((node) => node.tagName === "BUTTON" && node.textContent.includes("printings")),
  ).toBe(false);
  expect(hero.textContent).toContain("Alpha LEA 295");
});
