import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fetchCardDetails, peekCardDetails, prefetchCardDetails } from "../app/card-details/cache";
import type { CardReply } from "../app/card-details/load";
import { OpenCard } from "../app/open-card";
import { type GridCard, ResultsGrid } from "../app/results-grid";
import { draw, found } from "./tiny-browser";

function makeCards(count: number): GridCard[] {
  return Array.from({ length: count }, (_, i) => ({
    cardKey: `card-${i}`,
    name: `Card ${i}`,
    printing: { id: `print-${i}`, label: `SET #${i}` },
    image: `https://img.test/grid/print-${i}.webp`,
    thumb: `https://img.test/thumb/print-${i}.webp`,
    displayImage: `https://img.test/display/print-${i}.webp`,
    prices: [],
  }));
}

type FakeImageRecord = { src: string; decoding?: string; onerror?: () => void };

function makeImageStub() {
  const created: FakeImageRecord[] = [];
  class FakeImage {
    decoding = "";
    onerror?: () => void;
    #src = "";
    get src() {
      return this.#src;
    }
    set src(value: string) {
      this.#src = value;
      created.push(this);
    }
  }
  return { FakeImage, created };
}

describe("ResultsGrid hover/focus/pointerdown intent prefetching", () => {
  it("keeps displayImage URLs out of rendered DOM markup", () => {
    const html = renderToStaticMarkup(<ResultsGrid cards={makeCards(2)} mode="live" />);
    expect(html).toContain("https://img.test/grid/print-0.webp");
    expect(html).not.toContain("https://img.test/display/");
  });

  it("cancels 65 ms hover dwell on fast mouse sweeps across 20 tiles (0 wasted prefetches)", async () => {
    const fetches = vi.fn(async () => Response.json(found("p", ["p"])));
    const { FakeImage, created } = makeImageStub();
    const cards = makeCards(20);
    const page = await draw(<ResultsGrid cards={cards} mode="live" />, {
      fetch: fetches,
      Image: FakeImage,
      devicePixelRatio: 3,
    });
    onTestFinished(page.close);

    const grid = page.page
      .all()
      .find((n) => n.tagName === "DIV" && n.getAttribute("data-results") !== null)!;
    const links = page.page.all().filter((n) => n.tagName === "A");
    expect(links).toHaveLength(20);

    const over = grid.props.onPointerOver as unknown as (e: unknown) => void;
    const out = grid.props.onPointerOut as unknown as (e: unknown) => void;

    // Sweep across 20 tiles in 200 ms (10 ms per tile), then leave the grid.
    for (let i = 0; i < links.length; i++) {
      over({ target: links[i], pointerType: "mouse" });
      vi.advanceTimersByTime(10);
      out({ target: links[i], relatedTarget: links[i + 1] ?? null });
    }
    await page.wait(200);
    expect(fetches).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it("prefetches after 65 ms settled hover and warms only the needed hero image per DPR", async () => {
    const fetches = vi.fn(async (_url: string) => Response.json(found("print-0", ["print-0"])));
    const { FakeImage, created } = makeImageStub();
    const cards = makeCards(3);
    const page = await draw(<ResultsGrid cards={cards} mode="live" />, {
      fetch: fetches,
      Image: FakeImage,
      devicePixelRatio: 2,
    });
    onTestFinished(page.close);

    const grid = page.page
      .all()
      .find((n) => n.tagName === "DIV" && n.getAttribute("data-results") !== null)!;
    const links = page.page.all().filter((n) => n.tagName === "A");
    const imgs = page.page.all().filter((n) => n.tagName === "IMG");
    // Tile 0 already loaded grid.webp at 2x; Tile 1 has not finished yet; Tile 2 loaded thumb at 1x.
    Object.assign(imgs[0]!, {
      complete: true,
      naturalWidth: 488,
      src: cards[0]!.image,
      currentSrc: cards[0]!.image,
    });
    Object.assign(imgs[1]!, { complete: false, naturalWidth: 0, src: cards[1]!.image });
    Object.assign(imgs[2]!, {
      complete: true,
      naturalWidth: 146,
      src: cards[2]!.image,
      currentSrc: cards[2]!.thumb,
    });

    const over = grid.props.onPointerOver as unknown as (e: unknown) => void;

    // Before 65 ms: nothing prefetched yet.
    over({ target: links[0], pointerType: "mouse" });
    vi.advanceTimersByTime(60);
    expect(fetches).not.toHaveBeenCalled();

    // At 70 ms: /card-details prefetched; tile 0 already loaded grid at 2x so 0 image warms.
    vi.advanceTimersByTime(10);
    await page.wait();
    expect(fetches).toHaveBeenCalledTimes(1);
    expect(fetches.mock.calls[0]![0]).toBe("/card-details?card=card-0&mode=live&printing=print-0");
    expect(created).toHaveLength(0);

    // Tile 1 hasn't finished loading grid yet -> warms grid at 2x.
    over({ target: links[1], pointerType: "mouse" });
    vi.advanceTimersByTime(70);
    await page.wait();
    expect(fetches).toHaveBeenCalledTimes(2);
    expect(created.map((img) => img.src)).toEqual([cards[1]!.image]);

    // Tile 2 loaded thumb via 1x srcSet (currentSrc !== grid) -> warms grid on 1x hover.
    vi.stubGlobal("devicePixelRatio", 1);
    over({ target: links[2], pointerType: "mouse" });
    vi.advanceTimersByTime(70);
    await page.wait();
    expect(fetches).toHaveBeenCalledTimes(3);
    expect(created.map((img) => img.src)).toEqual([cards[1]!.image, cards[2]!.image]);

    // At 3x DPR -> warms display.webp even when grid is complete.
    vi.stubGlobal("devicePixelRatio", 3);
    over({ target: links[0], pointerType: "mouse" });
    vi.advanceTimersByTime(70);
    await page.wait();
    // /card-details for card-0 is already cached, so still only 3 network fetches total!
    expect(fetches).toHaveBeenCalledTimes(3);
    expect(created.map((img) => img.src)).toEqual([
      cards[1]!.image,
      cards[2]!.image,
      cards[0]!.displayImage,
    ]);
  });

  it("debounces keyboard focus with 65 ms dwell and cancels on blur", async () => {
    const fetches = vi.fn(async (_url: string) => Response.json(found("print-0", ["print-0"])));
    const page = await draw(<ResultsGrid cards={makeCards(2)} mode="live" />, { fetch: fetches });
    onTestFinished(page.close);

    const grid = page.page
      .all()
      .find((n) => n.tagName === "DIV" && n.getAttribute("data-results") !== null)!;
    const links = page.page.all().filter((n) => n.tagName === "A");
    const focus = grid.props.onFocus as unknown as (e: unknown) => void;
    const blur = grid.props.onBlur as unknown as (e: unknown) => void;

    // Quick focus + blur cancels before dwell expires.
    focus({ target: links[0] });
    vi.advanceTimersByTime(30);
    blur({ target: links[0], relatedTarget: null });
    await page.wait(120);
    expect(fetches).not.toHaveBeenCalled();

    // Settled focus triggers prefetch after 65 ms.
    focus({ target: links[1] });
    vi.advanceTimersByTime(70);
    await page.wait();
    expect(fetches).toHaveBeenCalledTimes(1);
    expect(fetches.mock.calls[0]![0]).toBe("/card-details?card=card-1&mode=live&printing=print-1");
  });

  it.each([
    { label: "saveData", connection: { saveData: true, effectiveType: "4g" } },
    { label: "2g", connection: { saveData: false, effectiveType: "2g" } },
    { label: "slow-2g", connection: { saveData: false, effectiveType: "slow-2g" } },
  ])("skips speculative hover/focus prefetch when connection is $label", async ({ connection }) => {
    const fetches = vi.fn(async (_url: string) => Response.json(found("print-0", ["print-0"])));
    const { FakeImage, created } = makeImageStub();
    const page = await draw(<ResultsGrid cards={makeCards(1)} mode="live" />, {
      fetch: fetches,
      Image: FakeImage,
      devicePixelRatio: 3,
      navigator: { connection },
    });
    onTestFinished(page.close);

    const grid = page.page
      .all()
      .find((n) => n.tagName === "DIV" && n.getAttribute("data-results") !== null)!;
    const link = page.page.all().find((n) => n.tagName === "A")!;
    (grid.props.onPointerOver as unknown as (e: unknown) => void)({
      target: link,
      pointerType: "mouse",
    });
    (grid.props.onFocus as unknown as (e: unknown) => void)({ target: link });
    await page.wait(200);
    expect(fetches).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it("prefetches immediately (0 ms) on primary mouse/pen pointerdown, never on touch contact", async () => {
    const fetches = vi.fn(async (_url: string) => Response.json(found("print-0", ["print-0"])));
    const { FakeImage, created } = makeImageStub();
    const page = await draw(<ResultsGrid cards={makeCards(3)} mode="live" />, {
      fetch: fetches,
      Image: FakeImage,
      devicePixelRatio: 3,
      navigator: { connection: { saveData: false, effectiveType: "4g" } },
    });
    onTestFinished(page.close);

    const grid = page.page
      .all()
      .find((n) => n.tagName === "DIV" && n.getAttribute("data-results") !== null)!;
    const links = page.page.all().filter((n) => n.tagName === "A");
    const pointerDown = grid.props.onPointerDown as unknown as (e: unknown) => void;
    const pointerOver = grid.props.onPointerOver as unknown as (e: unknown) => void;
    const touchStart = grid.props.onTouchStart as unknown as (e: unknown) => void;

    // Non-primary / modified pointerdown does not prefetch.
    pointerDown({ target: links[0], button: 2, pointerType: "mouse" });
    pointerDown({ target: links[0], button: 0, metaKey: true, pointerType: "mouse" });
    // Touch contact (touchstart, touch pointerdown, touch pointerover) must not fire speculative
    // /card-details or display image fetches before tap vs scroll is confirmed.
    touchStart({ target: links[2] });
    pointerDown({ target: links[2], button: 0, pointerType: "touch" });
    pointerOver({ target: links[2], pointerType: "touch" });
    await page.wait(200);
    expect(fetches).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);

    // Primary mouse pointerdown prefetches at 0 ms (no timer advance).
    pointerDown({ target: links[0], button: 0, pointerType: "mouse" });
    expect(fetches).toHaveBeenCalledTimes(1);
    expect(fetches.mock.calls[0]![0]).toBe("/card-details?card=card-0&mode=live&printing=print-0");

    // Primary pen pointerdown also prefetches immediately at 0 ms.
    pointerDown({ target: links[1], button: 0, pointerType: "pen" });
    expect(fetches).toHaveBeenCalledTimes(2);
    expect(fetches.mock.calls[1]![0]).toBe("/card-details?card=card-1&mode=live&printing=print-1");
  });

  it("aborts an unclaimed speculative flight when leaving a tile or hovering another, while keeping joined flights alive", async () => {
    const signals: AbortSignal[] = [];
    const fetches = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    });
    const pushState = vi.fn();
    const page = await draw(<ResultsGrid cards={makeCards(3)} mode="live" />, {
      fetch: fetches,
      history: { pushState },
    });
    onTestFinished(page.close);

    const grid = page.page
      .all()
      .find((n) => n.tagName === "DIV" && n.getAttribute("data-results") !== null)!;
    const links = page.page.all().filter((n) => n.tagName === "A");
    const over = grid.props.onPointerOver as unknown as (e: unknown) => void;
    const out = grid.props.onPointerOut as unknown as (e: unknown) => void;
    const down = grid.props.onPointerDown as unknown as (e: unknown) => void;
    const click = grid.props.onClick as unknown as (e: unknown) => void;

    // 1. Hover tile 0 past 65 ms dwell, then leave without clicking -> aborts tile 0's flight.
    over({ target: links[0], pointerType: "mouse" });
    vi.advanceTimersByTime(70);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);

    out({ target: links[0], relatedTarget: null });
    expect(signals[0]!.aborted).toBe(true);

    // 2. Hover tile 0 past 65 ms then move slowly to tile 1 past 65 ms -> tile 0 aborted, max 1 unclaimed flight.
    over({ target: links[0], pointerType: "mouse" });
    vi.advanceTimersByTime(70);
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(false);

    over({ target: links[1], pointerType: "mouse" });
    expect(signals[1]!.aborted).toBe(true);
    vi.advanceTimersByTime(70);
    expect(signals).toHaveLength(3);
    expect(signals[2]!.aborted).toBe(false);

    // Abandoned press (pointerdown -> pointerout without click) also aborts immediately.
    out({ target: links[1], relatedTarget: null });
    expect(signals[2]!.aborted).toBe(true);
    down({ target: links[1], button: 0, pointerType: "mouse" });
    expect(signals).toHaveLength(4);
    expect(signals[3]!.aborted).toBe(false);
    out({ target: links[1], relatedTarget: null });
    expect(signals[3]!.aborted).toBe(true);

    // 3. Click tile 0, modal joins its flight, then pointer leaves / hovers tile 2 -> tile 0's joined flight stays alive!
    over({ target: links[0], pointerType: "mouse" });
    vi.advanceTimersByTime(70);
    expect(signals).toHaveLength(5);
    const joinedSignal = signals[4]!;
    expect(joinedSignal.aborted).toBe(false);

    click({ preventDefault() {}, target: links[0], currentTarget: links[0], button: 0 });
    // Moving pointer off tile 0 before modal even finishes joining must not cancel the clicked flight.
    out({ target: links[0], relatedTarget: links[2] });
    expect(joinedSignal.aborted).toBe(false);

    // Modal joins flight 0; hovering tile 2 past 65 ms starts flight 2 without aborting flight 0.
    const modalStop = new AbortController();
    const pendingModal = fetchCardDetails(
      { card: "card-0", mode: "live", printing: "print-0" },
      { signal: modalStop.signal },
    );
    over({ target: links[2], pointerType: "mouse" });
    vi.advanceTimersByTime(70);
    expect(signals).toHaveLength(6);
    expect(joinedSignal.aborted).toBe(false);
    expect(signals[5]!.aborted).toBe(false);

    // Clean up pending modal promise.
    modalStop.abort();
    await pendingModal;
  });
});

describe("client /card-details LRU cache", () => {
  function setupBrowserScope() {
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 2, 12, 0, 0) });
    const events = new EventTarget();
    vi.stubGlobal("document", {});
    vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
    vi.stubGlobal("removeEventListener", events.removeEventListener.bind(events));
    vi.stubGlobal("dispatchEvent", events.dispatchEvent.bind(events));
    onTestFinished(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    return events;
  }

  it("deduplicates concurrent prefetch + fetch, serves cached hits for 30 s, and expires after 30 s", async () => {
    setupBrowserScope();
    let resolveFirst!: (reply: CardReply) => void;
    const fetches = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFirst = (reply) => resolve(Response.json(reply));
        }),
    );
    vi.stubGlobal("fetch", fetches);

    const params = { card: "bolt", mode: "live" as const, printing: "a" };
    // Prefetch starts request; concurrent fetchCardDetails joins the same single-flight request.
    prefetchCardDetails(params);
    const joined = fetchCardDetails(params);
    expect(fetches).toHaveBeenCalledTimes(1);

    const replyA = found("a", ["a"]);
    resolveFirst(replyA);
    expect(await joined).toEqual(replyA);
    expect(peekCardDetails(params)).toEqual(replyA);

    // 29.9 s later: still hits cache with 0 network calls.
    vi.advanceTimersByTime(29_900);
    expect(await fetchCardDetails(params)).toEqual(replyA);
    expect(fetches).toHaveBeenCalledTimes(1);

    // At 30.0 s: expired -> fetches fresh data.
    vi.advanceTimersByTime(100);
    expect(peekCardDetails(params)).toBeUndefined();
    const replyB = found("a", ["a", "b"]);
    fetches.mockResolvedValueOnce(Response.json(replyB));
    expect(await fetchCardDetails(params)).toEqual(replyB);
    expect(fetches).toHaveBeenCalledTimes(2);
  });

  it("bounds capacity to 24 entries using LRU eviction", async () => {
    setupBrowserScope();
    const fetches = vi.fn(async (url: string) => {
      const id = new URL(url, "https://web.test").searchParams.get("printing")!;
      return Response.json(found(id, [id]));
    });
    vi.stubGlobal("fetch", fetches);

    for (let i = 0; i < 24; i++) {
      await fetchCardDetails({ card: `c${i}`, mode: "live", printing: `p${i}` });
    }
    expect(fetches).toHaveBeenCalledTimes(24);

    // Touch c0 so it becomes MRU; c1 is now LRU.
    expect(peekCardDetails({ card: "c0", mode: "live", printing: "p0" })).toBeDefined();

    // Insert 25th entry -> evicts c1, keeps c0.
    await fetchCardDetails({ card: "c24", mode: "live", printing: "p24" });
    expect(peekCardDetails({ card: "c1", mode: "live", printing: "p1" })).toBeUndefined();
    expect(peekCardDetails({ card: "c0", mode: "live", printing: "p0" })).toBeDefined();
    expect(peekCardDetails({ card: "c24", mode: "live", printing: "p24" })).toBeDefined();
  });

  it("invalidates immediately on return and persisted pageshow events, ignoring non-persisted pageshow", async () => {
    const events = setupBrowserScope();
    const params = { card: "bolt", mode: "live" as const, printing: "a" };
    const fetches = vi.fn(async () => Response.json(found("a", ["a"])));
    vi.stubGlobal("fetch", fetches);

    await fetchCardDetails(params);
    expect(peekCardDetails(params)).toBeDefined();

    // Non-persisted pageshow leaves cache intact.
    events.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
    expect(peekCardDetails(params)).toBeDefined();

    // "return" event clears cache immediately.
    events.dispatchEvent(new Event("return"));
    expect(peekCardDetails(params)).toBeUndefined();

    // Re-populate, then persisted pageshow (bfcache) clears cache immediately.
    await fetchCardDetails(params);
    expect(peekCardDetails(params)).toBeDefined();
    events.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(peekCardDetails(params)).toBeUndefined();
  });

  it("never caches failed, aborted, gone, or missing responses, and bypasses cache on retry", async () => {
    setupBrowserScope();
    const params = { card: "bolt", mode: "live" as const, printing: "a" };
    const fetches = vi.fn<() => Promise<Response>>();
    vi.stubGlobal("fetch", fetches);

    // Network failure -> not cached.
    fetches.mockRejectedValueOnce(new Error("offline"));
    expect(await fetchCardDetails(params)).toEqual({ status: "failed" });
    expect(peekCardDetails(params)).toBeUndefined();

    // HTTP 503 -> not cached.
    fetches.mockResolvedValueOnce(new Response("busy", { status: 503 }));
    expect(await fetchCardDetails(params)).toEqual({ status: "failed" });
    expect(peekCardDetails(params)).toBeUndefined();

    // Gone / missing -> not cached.
    fetches.mockResolvedValueOnce(Response.json({ status: "missing" }));
    expect(await fetchCardDetails(params)).toEqual({ status: "missing" });
    expect(peekCardDetails(params)).toBeUndefined();

    // Aborted -> not cached.
    const stop = new AbortController();
    fetches.mockImplementationOnce(
      () =>
        new Promise((_, reject) =>
          stop.signal.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    );
    const pending = fetchCardDetails(params, { signal: stop.signal });
    stop.abort();
    expect(await pending).toEqual({ status: "failed" });
    expect(peekCardDetails(params)).toBeUndefined();

    // Successful reply IS cached, and explicit bypassCache ignores it and fetches fresh.
    const first = found("a", ["a"]);
    const second = found("a", ["a", "b"]);
    fetches.mockResolvedValueOnce(Response.json(first));
    expect(await fetchCardDetails(params)).toEqual(first);
    expect(peekCardDetails(params)).toEqual(first);

    fetches.mockResolvedValueOnce(Response.json(second));
    expect(await fetchCardDetails(params, { bypassCache: true })).toEqual(second);
    expect(peekCardDetails(params)).toEqual(second);
  });

  it("re-opens a recently closed card instantly from cache without refetching until return invalidates it", async () => {
    const fetches = vi.fn(async (url: string) => {
      if (url.startsWith("/shop-contacts")) return Response.json({});
      return Response.json(found("a", ["a"]));
    });
    let setSearch!: (query: string) => void;
    function Harness() {
      const [query, update] = useState("?card=bolt&printing=a");
      setSearch = update;
      const params = new URLSearchParams(query);
      return createElement(
        AppRouterContext,
        { value: { replace: vi.fn() } as never },
        createElement(
          SearchParamsContext,
          { value: params },
          createElement(OpenCard, { mode: "live" }),
        ),
      );
    }

    const page = await draw(<Harness />, {
      location: new URL("https://web.test/?card=bolt&printing=a"),
      history: { state: null, back: vi.fn(), replaceState: vi.fn() },
      fetch: fetches,
    });
    onTestFinished(page.close);

    await page.wait(80);
    const cardCalls = () =>
      fetches.mock.calls.filter(([url]) => String(url).startsWith("/card-details")).length;
    expect(cardCalls()).toBe(1);

    // Close modal (unmounts <Opened>), then re-open same card 1 s later.
    setSearch("?q=bolt");
    await page.wait(1000);
    setSearch("?card=bolt&printing=a");
    await page.wait();
    // Instant cache hit: 0 additional /card-details requests!
    expect(cardCalls()).toBe(1);

    // After "return" invalidation, closing and re-opening fetches fresh data.
    setSearch("?q=bolt");
    await page.wait();
    dispatchEvent(new Event("return"));
    setSearch("?card=bolt&printing=a");
    await page.wait(80);
    expect(cardCalls()).toBe(2);
  });

  it("caps concurrent unclaimed speculative flights to 1 without aborting modal-joined flights", async () => {
    setupBrowserScope();
    const signals: AbortSignal[] = [];
    const fetches = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetches);

    const a = { card: "a", mode: "live" as const, printing: "p1" };
    const b = { card: "b", mode: "live" as const, printing: "p2" };
    const c = { card: "c", mode: "live" as const, printing: "p3" };

    // Prefetching B aborts unclaimed speculative flight A.
    prefetchCardDetails(a);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);

    prefetchCardDetails(b);
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);

    // Once a foreground modal joins B, prefetching C does NOT abort B.
    const modalStop = new AbortController();
    const joined = fetchCardDetails(b, { signal: modalStop.signal });
    prefetchCardDetails(c);
    expect(signals).toHaveLength(3);
    expect(signals[1]!.aborted).toBe(false);
    expect(signals[2]!.aborted).toBe(false);

    modalStop.abort();
    await joined;
  });

  it("aborts and evicts a stalled unclaimed speculative flight after 10 s so a later open starts fresh", async () => {
    setupBrowserScope();
    const signals: AbortSignal[] = [];
    let resolveSecond!: (reply: CardReply) => void;
    const fetches = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      if (signals.length === 1) return new Promise<Response>(() => {});
      return new Promise<Response>((resolve) => {
        resolveSecond = (reply) => resolve(Response.json(reply));
      });
    });
    vi.stubGlobal("fetch", fetches);

    const params = { card: "bolt", mode: "live" as const, printing: "a" };
    prefetchCardDetails(params);
    expect(fetches).toHaveBeenCalledTimes(1);
    expect(signals[0]!.aborted).toBe(false);

    // Still active just before the 10 s deadline.
    vi.advanceTimersByTime(9_999);
    expect(signals[0]!.aborted).toBe(false);

    // At 10 s: stalled unclaimed speculative flight is aborted and evicted.
    vi.advanceTimersByTime(1);
    expect(signals[0]!.aborted).toBe(true);

    // A later foreground open starts a fresh request instead of joining the stalled one.
    const fresh = fetchCardDetails(params);
    expect(fetches).toHaveBeenCalledTimes(2);
    const reply = found("a", ["a"]);
    resolveSecond(reply);
    expect(await fresh).toEqual(reply);
  });

  it("clears the 10 s speculative deadline once a foreground modal joins the flight", async () => {
    setupBrowserScope();
    const signals: AbortSignal[] = [];
    let resolveFetch!: (reply: CardReply) => void;
    const fetches = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>((resolve) => {
        resolveFetch = (reply) => resolve(Response.json(reply));
      });
    });
    vi.stubGlobal("fetch", fetches);

    const params = { card: "bolt", mode: "live" as const, printing: "a" };
    prefetchCardDetails(params);
    vi.advanceTimersByTime(5_000);
    const modalStop = new AbortController();
    const joined = fetchCardDetails(params, { signal: modalStop.signal });

    // Advancing well past the original 10 s speculative deadline does not abort the joined flight.
    vi.advanceTimersByTime(15_000);
    expect(signals[0]!.aborted).toBe(false);

    const reply = found("a", ["a"]);
    resolveFetch(reply);
    expect(await joined).toEqual(reply);
  });
});

describe("Safari bfcache foreground tracking across prefetches and failed opens", () => {
  async function openBfcacheBrowser() {
    vi.resetModules();
    const events = new EventTarget();
    const reload = vi.fn<() => void>();
    const fetches = vi.fn();
    vi.stubGlobal("window", events);
    vi.stubGlobal("document", {});
    vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
    vi.stubGlobal("removeEventListener", events.removeEventListener.bind(events));
    vi.stubGlobal("dispatchEvent", events.dispatchEvent.bind(events));
    vi.stubGlobal("location", { reload });
    vi.stubGlobal("fetch", fetches);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.resetModules();
    });
    const cache = await import("../app/card-details/cache");
    const restore = () =>
      events.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    return { ...cache, reload, fetches, restore };
  }

  it("reloads on persisted pageshow when a modal joins a pending prefetch that is still in flight or drops", async () => {
    const { prefetchCardDetails, fetchCardDetails, reload, fetches, restore } =
      await openBfcacheBrowser();

    // Pure background prefetch (no modal joined) never triggers bfcache reload, even if dropped.
    let rejectBg!: (err: Error) => void;
    fetches.mockReturnValueOnce(new Promise((_, reject) => (rejectBg = reject)));
    prefetchCardDetails({ card: "bg", mode: "live", printing: "1" });
    restore();
    expect(reload).not.toHaveBeenCalled();
    rejectBg(new TypeError("Load failed"));
    await new Promise((r) => setImmediate(r));
    restore();
    expect(reload).not.toHaveBeenCalled();

    // Once a modal joins a pending prefetch, bfcache restore while pending triggers reload.
    let rejectJoined!: (err: Error) => void;
    fetches.mockReturnValueOnce(new Promise((_, reject) => (rejectJoined = reject)));
    const params = { card: "bolt", mode: "live" as const, printing: "a" };
    prefetchCardDetails(params);
    const modalStop = new AbortController();
    const joined = fetchCardDetails(params, { signal: modalStop.signal });
    expect(fetches).toHaveBeenCalledTimes(2);
    restore();
    expect(reload).toHaveBeenCalledTimes(1);

    // If Safari drops the joined prefetch while the modal stays open, bfcache restore still reloads.
    rejectJoined(new TypeError("Load failed"));
    expect(await joined).toEqual({ status: "failed" });
    restore();
    expect(reload).toHaveBeenCalledTimes(2);

    // Closing the failed modal aborts its signal and clears its lost-request record.
    modalStop.abort();
    restore();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("clears lost-request tracking when a failed foreground modal closes so later bfcache restores do not reload", async () => {
    const { fetchCardDetails, reload, fetches, restore } = await openBfcacheBrowser();

    const params = { card: "bolt", mode: "live" as const, printing: "a" };
    const modalStop = new AbortController();
    fetches.mockRejectedValueOnce(new TypeError("Load failed"));
    expect(await fetchCardDetails(params, { signal: modalStop.signal })).toEqual({
      status: "failed",
    });

    // While the failed modal is still open, bfcache restore reloads to recover it.
    restore();
    expect(reload).toHaveBeenCalledTimes(1);

    // Once the player closes the modal (or switches printing), its AbortSignal cleans up lostByPath.
    modalStop.abort();
    restore();
    expect(reload).toHaveBeenCalledTimes(1);

    // A second failed foreground request whose modal closes before any pageshow causes zero reloads.
    const modalStop2 = new AbortController();
    fetches.mockRejectedValueOnce(new TypeError("Load failed"));
    expect(await fetchCardDetails(params, { signal: modalStop2.signal })).toEqual({
      status: "failed",
    });
    modalStop2.abort();
    restore();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
