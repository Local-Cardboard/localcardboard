import type { CardFound } from "@localcardboard/contracts";
import { NextRequest } from "next/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { CardReply } from "../app/card-details/load";
import { clearPrefetchedCardDetails, prefetchCardDetails } from "../app/card-details/prefetch";
import { askApi } from "./ask-api";
import { found, gone, matchList, openCard, openCardOnce } from "./tiny-browser";

describe("a card opened from a link", () => {
  // Search syntax has no escape for a quote mark. A reversible printing's name repeats a face, so
  // the card's other printings don't have it. Search leaves extras out unless asked. For most other
  // cards, asking would add art cards with their name.
  it("closes to a search that finds it by name, with extras when no format allows it or it's a collector's reprint", async () => {
    const opened = (name: string, printing?: Partial<CardFound["printing"]>) =>
      found("a", ["a"], { name, ...printing });
    const names = [
      "Bolt",
      "Fire // Ice",
      "Smuggler's Copter",
      'Henzie "Toolbox" Torre',
      "Henzie “Toolbox” Torre",
      "Erase (Not the Urza's Legacy One)",
    ];
    const ring = "Sol Ring // Sol Ring";
    const regent = "Bloomvine Regent // Claim Territory // Bloomvine Regent";
    // A card of its own. Lightning Bolt is another.
    const art = "Lightning Bolt // Lightning Bolt";
    const legalities = { modern: "not_legal", commander: "not_legal" };
    const closed: [reply: CardReply, searched: string, extras?: boolean][] = [
      ...names.map((name): [CardReply, string] => [opened(name), name]),
      [opened(ring, { layout: "reversible_card" }), "Sol Ring"],
      [opened(regent, { layout: "reversible_card" }), "Bloomvine Regent"],
      [
        opened("Ancestral Recall", { legalities: { ...legalities, vintage: "restricted" } }),
        "Ancestral Recall",
      ],
      [opened("Soldier", { layout: "token", setType: "token", legalities }), "Soldier", true],
      [
        opened("Monster // Virtuous", { layout: "double_faced_token", legalities }),
        "Monster // Virtuous",
        true,
      ],
      [opened("All in Good Time", { layout: "scheme", legalities }), "All in Good Time", true],
      [opened(art, { layout: "art_series", legalities }), art, true],
      // A playtest card and a gold-bordered copy have an ordinary layout.
      [opened("Mox Poison", { setType: "funny", legalities }), "Mox Poison", true],
      [opened("Lhurgoyf", { setType: "memorabilia" }), "Lhurgoyf", true],
      // An Un-set's card isn't an extra.
      [opened('"Ach! Hans, Run!"', { setType: "funny", legalities }), '"Ach! Hans, Run!"', true],
      // Only the name is known when the link's printing is missing, so it could be an extra.
      [gone(["b"], null, ring), "Sol Ring", true],
    ];
    const searches: (string | null)[] = [];
    for (const [reply] of closed) {
      const page = await openCardOnce("/?card=one&printing=a");
      page.asked[0]!.answer(reply);
      await page.wait();
      page.shown().onClose();
      const { searchParams } = new URL(page.replace.mock.calls[0]![0], page.location);
      searches.push(searchParams.get("q"));
      await page.close();
    }
    const terms =
      "input.map((q) => api.readSearch(q).terms.map(({ exact, value }) => [exact, value]))";
    expect(askApi("search/reader", terms, searches)).toEqual(
      closed.map(([, name, extras]) => [
        [true, name],
        [false, "prints"],
        [false, "unstocked"],
        ...(extras ? [[false, "extras"]] : []),
      ]),
    );
  });

  it("closes to the search in the link when it has one", async () => {
    const page = await openCardOnce("/?q=t%3Atoken+include%3Aextras&card=one&printing=a");
    page.asked[0]!.answer(found("a", ["a"], { name: "Soldier", legalities: {} }));
    await page.wait();
    page.shown().onClose();
    expect(page.replace.mock.calls).toEqual([
      ["/?q=t%3Atoken+include%3Aextras", { scroll: false }],
    ]);
  });

  // Every JavaScript object has a "constructor".
  it("asks for a printing with any ID", async () => {
    const page = await openCardOnce("/?card=bolt&printing=constructor");
    expect(page.asked.map(({ printing }) => printing)).toEqual(["constructor"]);
  });
});

describe("the printing a player chose", () => {
  // Opening a card, clicking a printing, and retrying ask right away; only rapid steps debounce.
  it("is asked for at once on open, click, and retry, and debounced during rapid stepping", async () => {
    const page = await openCard("/?card=bolt&printing=a");
    onTestFinished(page.close);
    await page.wait();
    expect(page.asked.map(({ printing }) => printing)).toEqual(["a"]);
    page.asked[0]!.answer(found("a", ["a", "b", "c", "d"]));
    await page.wait();

    // First click asks immediately without an 80 ms wait.
    page.shown().onPrintingChange("b");
    await page.wait();
    expect(page.asked.map(({ printing }) => printing)).toEqual(["a", "b"]);

    // Rapid steps within 80 ms abort b, skip c, and ask only for d once stepping stops.
    for (const id of ["c", "d"]) {
      await page.wait(40);
      page.shown().onPrintingChange(id);
    }
    expect(page.asked[1]!.over).toBe(true);
    await page.wait(80);
    expect(page.asked.map(({ printing }) => printing)).toEqual(["a", "b", "d"]);

    // Clicking "Try again" asks immediately without waiting 80 ms.
    page.asked[2]!.drop();
    await page.wait();
    page.shown().onRetry();
    await page.wait();
    expect(page.asked.map(({ printing }) => printing)).toEqual(["a", "b", "d", "d"]);
  });

  // React stops the last request only after it has drawn the new choice.
  it("stays chosen when the last one's reply arrives as they choose another", async () => {
    const page = await openCardOnce("/?card=bolt&printing=a");
    page.asked[0]!.answer(found("a", ["a", "b", "c"]));
    await page.wait();
    page.shown().onPrintingChange("b");
    await page.wait(80);

    page.shown().onPrintingChange("c");
    page.asked.at(-1)!.answer(found("b", ["b"]));
    await page.wait(400);
    expect(page.shown().printing).toBe("c");
    expect(page.asked.at(-1)!.printing).toBe("c");
  });

  // The button on the page for a missing printing chooses the first one in the list.
  it("is one that still exists when an import removed the first in the list", async () => {
    const page = await openCardOnce("/?card=bolt&printing=b");
    page.asked[0]!.answer(found("b", ["a", "b"]));
    await page.wait();
    page.shown().onPrintingChange("a");
    await page.wait(80);
    page.asked[1]!.answer(gone(["b"]));
    await page.wait();
    expect(page.shown().printings.map(({ scryfallId }) => scryfallId)).toEqual(["b"]);
    page.shown().onPrintingChange("b");
    await page.wait(80);
    expect(page.shown()).toMatchObject({ status: "ready", printing: "b" });
  });

  it("is asked for again when the button offers the same one", async () => {
    const page = await openCardOnce("/?card=bolt&printing=b");
    page.asked[0]!.answer(found("b", ["a", "b"]));
    await page.wait();
    page.shown().onPrintingChange("a");
    await page.wait(80);
    page.asked[1]!.answer({ status: "missing" });
    await page.wait();
    page.shown().onPrintingChange("a");
    await page.wait(80);
    expect(page.asked.map(({ printing }) => printing)).toEqual(["b", "a", "a"]);
  });

  // The API refuses any request that names a missing printing.
  it("doesn't stop the list from loading on when an import removes it", async () => {
    const page = await openCardOnce("/?card=bolt&printing=a");
    page.asked[0]!.answer(found("a", ["a", "b"], { nextCursor: "b" }));
    await page.wait();
    page.shown().onMore!();
    const { cursor, printing, answer } = page.asked[1]!;
    expect(cursor).toBe("b");
    answer(printing === "a" ? gone(["c"]) : found("b", ["c"]));
    await page.wait();
    const { status, printings, more } = page.shown();
    expect({ status, more }).toEqual({ status: "ready", more: false });
    expect(printings.map(({ scryfallId }) => scryfallId)).toEqual(["a", "b", "c"]);
  });

  it("has the shops in the list that the modal shows beside it, in the same place", async () => {
    const page = await openCardOnce("/?card=bolt&printing=a");
    page.asked[0]!.answer(found("a", ["a", "b", "c"]));
    await page.wait();
    const counts = () =>
      page.shown().printings.map(({ scryfallId, shopCount }) => [scryfallId, shopCount]);
    expect(counts()).toEqual([
      ["a", 1],
      ["b", 0],
      ["c", 0],
    ]);
    page.shown().onPrintingChange("b");
    await page.wait(80);
    // A shop has reported b since the list loaded.
    page.asked[1]!.answer(found("b", ["a"]));
    await page.wait();
    expect(counts()).toEqual([
      ["a", 1],
      ["b", 1],
      ["c", 0],
    ]);
  });

  it("keeps the printings list identity when stepping to a printing whose summary didn't change", async () => {
    const page = await openCardOnce("/?card=bolt&printing=a");
    const first = found("a", ["a", "b"]);
    matchList(first.details);
    page.asked[0]!.answer(first);
    await page.wait();
    const before = page.shown().printings;

    page.shown().onPrintingChange("b");
    await page.wait(80);
    page.asked[1]!.answer(found("b", ["b"]));
    await page.wait();
    expect(page.shown().printings).toBe(before);
  });
});

// Stock moves printings between pages, so a page can hold only ones already in the list.
it("loads on through a page of printings already in the list", async () => {
  const page = await openCardOnce("/?card=bolt&printing=a", { card: true });
  page.asked[0]!.answer(found("a", ["a", "b"], { nextCursor: "b" }));
  await page.wait();
  page.page.all().find(({ tagName }) => tagName === "BUTTON")!.props.onPointerEnter!();
  await page.wait();
  page.asked[1]!.answer(found("a", ["a"], { nextCursor: "a" }));
  await page.wait(1000);
  expect(page.asked.map(({ cursor }) => cursor)).toEqual([null, "b", "a"]);
});

it("says when more printings didn't load, until asking again works", async () => {
  const page = await openCardOnce("/?card=bolt&printing=a");
  page.asked[0]!.answer(found("a", ["a", "b"], { nextCursor: "b" }));
  await page.wait();
  expect(page.shown().moreFailed).toBe(false);
  page.shown().onMore!();
  page.asked[1]!.drop();
  await page.wait();
  expect(page.shown()).toMatchObject({ status: "ready", more: true, moreFailed: true });
  page.shown().onMore!();
  await page.wait();
  expect(page.shown().moreFailed).toBe(false);
  page.asked[2]!.answer(found("a", ["c"]));
  await page.wait();
  expect(page.shown()).toMatchObject({ more: false, moreFailed: false });
  expect(page.shown().printings.map(({ scryfallId }) => scryfallId)).toEqual(["a", "b", "c"]);
});

describe("an open card when the player comes back to the page", () => {
  const comeBack = async (page: Awaited<ReturnType<typeof openCardOnce>>) => {
    dispatchEvent(new Event("return"));
    await page.wait(80);
  };
  const priced = (id: string, shopPrice: string) => {
    const reply = found(id, ["a", "b"]);
    reply.details.shops[0]!.lines[0]!.shopPrice = shopPrice;
    return reply;
  };
  const price = (page: Awaited<ReturnType<typeof openCardOnce>>) =>
    page.shown().details?.shops[0]?.lines[0]?.shopPrice;

  it("shows the new price without a loading view, and keeps the old one if it can't load", async () => {
    const page = await openCardOnce("/?card=one&printing=a");
    page.asked[0]!.answer(priced("a", "1.00"));
    await page.wait(80);
    expect(page.asked).toHaveLength(1);

    for (const fail of [
      () => page.asked.at(-1)!.drop(),
      () => page.asked.at(-1)!.answer({ status: "failed" }),
      () => page.asked.at(-1)!.answer({ status: "missing" }, false),
    ]) {
      await comeBack(page);
      fail();
      await page.wait(80);
      expect([page.shown().status, price(page)]).toEqual(["ready", "1.00"]);
    }

    await comeBack(page);
    expect(page.asked).toHaveLength(5);
    expect(page.shown().status).toBe("ready");
    const changed = priced("a", "2.00");
    changed.details.printings[1]!.shopCount = 3;
    page.asked[4]!.answer(changed);
    await page.wait(80);
    expect([page.shown().status, price(page)]).toEqual(["ready", "2.00"]);
    const [own, other] = page.shown().printings;
    expect([own!.shopCount, other!.shopCount]).toEqual([1, 3]);
    expect(page.asked).toHaveLength(5);
  });

  it("says when the printing is gone, and never shows its old price if that takes another try", async () => {
    const page = await openCardOnce("/?card=one&printing=a");
    page.asked[0]!.answer(priced("a", "1.00"));
    await comeBack(page);
    page.asked[1]!.answer(gone(["b"]));
    await page.wait(80);
    expect(page.shown()).toMatchObject({ status: "loading", details: undefined });
    page.asked[2]!.drop();
    await page.wait();
    expect(page.shown()).toMatchObject({ status: "failed", details: undefined });
    page.shown().onRetry();
    await page.wait(80);
    page.asked[3]!.answer(gone(["b"]));
    await page.wait(80);
    expect(page.shown().status).toBe("gone");
    expect(page.shown().printings.map(({ scryfallId }) => scryfallId)).toEqual(["b"]);
    expect(page.asked).toHaveLength(4);
  });

  it("doesn't bring a gone printing's old price back when the player chooses it again", async () => {
    const page = await openCardOnce("/?card=one&printing=a");
    page.asked[0]!.answer(found("a", ["a", "b", "c"]));
    await page.wait();
    page.shown().onPrintingChange("b");
    await page.wait(80);
    page.asked[1]!.answer(found("b", ["a"]));
    await page.wait();
    page.shown().onPrintingChange("c");
    await page.wait(80);
    page.asked[2]!.answer(priced("c", "1.00"));
    await page.wait();
    expect([page.shown().status, price(page)]).toEqual(["ready", "1.00"]);

    await comeBack(page);
    page.asked[3]!.answer(gone(["a", "b"]));
    await page.wait(80);
    page.asked[4]!.drop();
    await page.wait();
    page.shown().onPrintingChange("b");
    await page.wait(80);
    page.shown().onPrintingChange("c");
    await page.wait(80);
    expect(page.shown()).toMatchObject({ status: "loading", printing: "c" });
    expect(page.asked.at(-1)).toMatchObject({ printing: "c", over: false });
  });

  it("shows the shops' new contacts, and keeps the old ones if none come", async () => {
    const page = await openCardOnce("/?card=one&printing=a");
    page.asked[0]!.answer(priced("a", "1.00"));
    const before = { a: { phone: "555-0100", address: "1 Old St" } };
    const after = { a: { phone: "555-0199", address: "2 New St" } };
    page.contacts[0]!(before);
    await page.wait();
    for (const [reply, shown] of [
      [{}, before],
      [after, after],
    ]) {
      await comeBack(page);
      page.contacts.at(-1)!(reply);
      await page.wait();
      expect(page.shown().contacts).toEqual(shown);
    }
    expect(page.contacts).toHaveLength(3);
  });

  it("follows a player who steps while it refreshes, and refreshes a printing from before when they step to it", async () => {
    const page = await openCardOnce("/?card=one&printing=a");
    page.asked[0]!.answer(priced("a", "1.00"));
    await page.wait();
    page.shown().onPrintingChange("b");
    await page.wait(80);
    page.asked[1]!.answer(priced("b", "1.00"));
    await page.wait(80);
    await comeBack(page);
    expect(page.asked.at(-1)).toMatchObject({ printing: "b", over: false });

    page.shown().onPrintingChange("a");
    await page.wait(80);
    expect(page.asked[2]!.over).toBe(true);
    // The old price shows at once, and the new one follows.
    expect([page.shown().status, price(page)]).toEqual(["ready", "1.00"]);
    expect(page.asked).toHaveLength(4);
    page.asked[3]!.answer(priced("a", "2.00"));
    await page.wait(80);
    expect([page.shown().printing, price(page)]).toEqual(["a", "2.00"]);
  });
});

it("aborts an in-flight loadMore request when the card modal closes", async () => {
  const page = await openCard("/?card=bolt&printing=a");
  await page.wait(80);
  page.asked[0]!.answer(found("a", ["a", "b"], { nextCursor: "b" }));
  await page.wait();
  page.shown().onMore!();
  expect(page.asked[1]).toMatchObject({ cursor: "b", over: false });
  await page.close();
  expect(page.asked[1]!.over).toBe(true);
});

it("shows SSR-loaded initial card details and contacts immediately with no client fetch", async () => {
  const initialReply = found("a", ["a", "b"]);
  const initialContacts = { a: { phone: "555-0100", address: "1 Main St" } };
  const page = await openCardOnce("/?card=bolt&printing=a", {
    initialCard: { card: "bolt", printing: "a", mode: "live", reply: initialReply },
    initialContacts,
  });
  expect(page.asked).toHaveLength(0);
  expect(page.contacts).toHaveLength(0);
  expect(page.shown()).toMatchObject({
    status: "ready",
    printing: "a",
    contacts: initialContacts,
  });
});

it("reuses a /card-details prefetch started on tile click without fetching twice, and aborts it on close", async () => {
  let aborted = false;
  let resolveFetch!: (reply: CardReply) => void;
  const fetchSpy = vi.fn((_input: string, init?: { signal?: AbortSignal }) => {
    init?.signal?.addEventListener("abort", () => {
      aborted = true;
    });
    return new Promise((resolve) => {
      resolveFetch = (reply) => resolve({ ok: true, json: () => Promise.resolve(reply) });
    });
  });
  vi.stubGlobal("location", new URL("https://web.test/?q=bolt"));
  vi.stubGlobal("fetch", fetchSpy);
  prefetchCardDetails("/?q=bolt&mode=live&card=bolt&printing=a");
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(fetchSpy.mock.calls[0]![0]).toBe("/card-details?card=bolt&mode=live&printing=a");
  vi.unstubAllGlobals();

  const page = await openCard("/?card=bolt&printing=a");
  await page.wait();
  // OpenCard consumed the in-flight prefetch instead of starting a second /card-details request.
  expect(page.asked).toHaveLength(0);
  resolveFetch(found("a", ["a", "b"]));
  await page.wait();
  expect(page.shown()).toMatchObject({ status: "ready", printing: "a" });
  expect(aborted).toBe(false);
  await page.close();

  // Closing while a consumed prefetch is still in flight aborts it.
  vi.stubGlobal("location", new URL("https://web.test/?q=bolt"));
  vi.stubGlobal("fetch", fetchSpy);
  prefetchCardDetails("/?q=bolt&mode=live&card=bolt&printing=b");
  vi.unstubAllGlobals();
  const second = await openCard("/?card=bolt&printing=b");
  await second.wait();
  expect(second.asked).toHaveLength(0);
  await second.close();
  expect(aborted).toBe(true);
});

it("drops stale, mismatched, settled, or pre-return /card-details prefetches cleanly", async () => {
  const signals: AbortSignal[] = [];
  const fetchSpy = vi.fn((_input: string, init?: { signal?: AbortSignal }) => {
    if (init?.signal) signals.push(init.signal);
    return Promise.resolve({ ok: false, json: () => Promise.resolve({ status: "failed" }) });
  });

  // 1. A settled (failed) unconsumed prefetch is NOT reused on a second click for the same card.
  vi.stubGlobal("location", new URL("https://web.test/?q=bolt"));
  vi.stubGlobal("fetch", fetchSpy);
  prefetchCardDetails("/?q=bolt&mode=live&card=bolt&printing=a");
  await new Promise((resolve) => setImmediate(resolve));
  prefetchCardDetails("/?q=bolt&mode=live&card=bolt&printing=a");
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  clearPrefetchedCardDetails();

  // 2. Mismatched mode/card/printing aborts the old prefetch and lets OpenCard fetch fresh.
  const slowFetch = vi.fn((_input: string, init?: { signal?: AbortSignal }) => {
    if (init?.signal) signals.push(init.signal);
    return new Promise(() => {});
  });
  vi.stubGlobal("fetch", slowFetch);
  prefetchCardDetails("/?q=bolt&mode=mock&card=bolt&printing=a");
  vi.unstubAllGlobals();

  const page = await openCard("/?card=bolt&printing=a"); // mode=live != mode=mock
  await page.wait();
  expect(signals.at(-1)!.aborted).toBe(true);
  expect(page.asked).toHaveLength(1);
  await page.close();

  // 3. Clearing on navigation / return aborts an unconsumed prefetch.
  vi.stubGlobal("location", new URL("https://web.test/?q=bolt"));
  vi.stubGlobal("fetch", slowFetch);
  prefetchCardDetails("/?q=bolt&mode=live&card=bolt&printing=c");
  clearPrefetchedCardDetails();
  expect(signals.at(-1)!.aborted).toBe(true);
  vi.unstubAllGlobals();
});

it("expires an unconsumed settled /card-details prefetch after its TTL while keeping fresh ones", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const { takePrefetchedCardDetails } = await import("../app/card-details/prefetch");
  const fetchSpy = vi.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve(found("a", ["a"])) }),
  );
  vi.stubGlobal("location", new URL("https://web.test/?q=bolt"));
  vi.stubGlobal("fetch", fetchSpy);

  // Fresh settled prefetch (< 10 s) is consumed normally.
  prefetchCardDetails("/?q=bolt&mode=live&card=bolt&printing=a");
  await vi.advanceTimersByTimeAsync(100);
  const fresh = takePrefetchedCardDetails(
    { card: "bolt", mode: "live", printing: "a" },
    new AbortController().signal,
  );
  expect(fresh).toBeDefined();
  expect(await fresh).toMatchObject({ status: "found" });

  // A 60-second-old settled prefetch is expired and ignored.
  prefetchCardDetails("/?q=bolt&mode=live&card=bolt&printing=a");
  await vi.advanceTimersByTimeAsync(60_000);
  const stale = takePrefetchedCardDetails(
    { card: "bolt", mode: "live", printing: "a" },
    new AbortController().signal,
  );
  expect(stale).toBeUndefined();
});

it("asks for the sample contacts when it shows sample cards", async () => {
  const page = await openCardOnce("/?card=bolt&printing=a&mode=mock");
  expect(page.contacts).toHaveLength(1);
});

// The server keeps the contacts for a minute and tells the browser what is left of it. The page
// can stay open far longer, and shows many cards.
it.each([
  { how: "loaded after it opened", sent: false },
  { how: "sent with the page", sent: true },
])("shows a new phone number a minute later, after contacts $how", async ({ sent }) => {
  let seconds = 0;
  let phone = "old";
  vi.spyOn(performance, "now").mockImplementation(() => seconds * 1_000);
  vi.stubEnv("API_BASE_URL", "https://api.test");
  onTestFinished(() => void vi.unstubAllEnvs().restoreAllMocks());
  vi.resetModules();
  const { GET } = await import("../app/shop-contacts/route");
  const address = { street: "1 Main St", city: "Tulsa", state: "OK", postalCode: "74103" };
  const api = async () => Response.json({ ok: true, shops: [{ slug: "a", phone, ...address }] });

  let kept = { until: 0, contacts: {} };
  /** What the browser answers /shop-contacts with: its own copy, or the server's. */
  const askContacts = async () => {
    if (seconds < kept.until) return kept.contacts;
    vi.stubGlobal("fetch", api);
    const reply = await GET(new NextRequest("https://web.test/shop-contacts?mode=live"));
    const maxAge = /max-age=(\d+)/.exec(reply.headers.get("Cache-Control")!)![1];
    kept = { until: seconds + Number(maxAge), contacts: await reply.json() };
    return kept.contacts;
  };
  const phoneAt = async (time: number, initial = false) => {
    seconds = time;
    const contacts = await askContacts();
    const options = initial ? { initialContacts: contacts } : {};
    const page = await openCard(`/?card=opened-at-${time}&printing=a`, options);
    await page.wait(80);
    page.contacts[0]?.(contacts);
    await page.wait();
    const shown = page.shown().contacts?.a?.phone;
    await page.close();
    return shown;
  };

  await askContacts();
  kept.until = 0; // That was another player's browser.
  phone = "new";
  expect([await phoneAt(59, sent), await phoneAt(61)]).toEqual(["old", "new"]);
});

it("clears a dropped loadMore failure from bfcache tracking when the card modal closes", async () => {
  const browserWindow = new EventTarget();
  const reload = vi.fn();
  vi.stubGlobal("window", browserWindow);
  vi.stubGlobal("addEventListener", browserWindow.addEventListener.bind(browserWindow));
  vi.stubGlobal("removeEventListener", browserWindow.removeEventListener.bind(browserWindow));
  vi.stubGlobal("location", { reload });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  vi.resetModules();

  const { openCard: freshOpenCard } = await import("./tiny-browser");
  const page = await freshOpenCard("/?card=bolt&printing=a", {
    initialContacts: { a: { phone: null, address: "1 Main St" } },
  });
  await page.wait(80);
  page.asked[0]!.answer(found("a", ["a", "b"], { nextCursor: "b" }));
  await page.wait();

  // Drop the cursor fetch so request.ts records it in lostByPath.
  page.shown().onMore!();
  page.asked[1]!.drop();
  await page.wait();
  expect(page.shown().moreFailed).toBe(true);

  // While the modal is still open with missing printings, a bfcache restore would reload.
  vi.stubGlobal("location", { reload });
  browserWindow.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  expect(reload).toHaveBeenCalledTimes(1);

  // Closing the modal aborts the failed pagination controller, clearing lostByPath.
  await page.close();
  vi.stubGlobal("location", { reload });
  browserWindow.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  expect(reload).toHaveBeenCalledTimes(1);
});
