import type { CardFound } from "@localcardboard/contracts";
import { NextRequest } from "next/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { CardReply } from "../app/card-details/load";
import { askApi } from "./ask-api";
import { found, gone, openCard, openCardOnce } from "./tiny-browser";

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
  // Result tiles link to a printing, so a wait there would slow down every card opened.
  it("is asked for at once when a card opens, and once the player stops when they step", async () => {
    const page = await openCard("/?card=bolt&printing=a");
    onTestFinished(page.close);
    await page.wait(40);
    expect(page.asked.map(({ printing }) => printing)).toEqual(["a"]);
    page.asked[0]!.answer(found("a", ["a", "b", "c", "d"]));
    await page.wait();
    for (const id of ["b", "c", "d"]) {
      page.shown().onPrintingChange(id);
      await page.wait(40);
    }
    await page.wait(80);
    expect(page.asked.map(({ printing }) => printing)).toEqual(["a", "d"]);
  });

  // React stops the last request only after it has drawn the new choice.
  it("stays chosen when the last one's reply arrives as they swipe on", async () => {
    const page = await openCardOnce("/?card=bolt&printing=a", { strip: true });
    page.asked[0]!.answer(found("a", ["a", "b", "c"]));
    await page.wait();
    page.shown().onPrintingChange("b");
    await page.wait(80);

    const strip = page.strip();
    strip.props.onTouchStart!();
    strip.scrollLeft = strip.children[2]!.offsetLeft;
    strip.props.onScroll!();
    vi.advanceTimersByTime(120);
    page.asked.at(-1)!.answer(found("b", ["b"]));
    await page.wait(400);
    const middle = page.shown().printings[strip.scrollLeft / strip.clientWidth]!.scryfallId;
    expect({ middle, chosen: page.shown().printing }).toEqual({ middle: "c", chosen: "c" });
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
    first.details.printings[0]!.shopCount = 1;
    first.details.printings[1]!.shopCount = 1;
    first.details.printings[0]!.setName = first.details.printing.setName;
    first.details.printings[1]!.setName = first.details.printing.setName;
    first.details.printings[0]!.setCode = first.details.printing.setCode;
    first.details.printings[1]!.setCode = first.details.printing.setCode;
    first.details.printings[0]!.collectorNumber = first.details.printing.collectorNumber;
    first.details.printings[1]!.collectorNumber = first.details.printing.collectorNumber;
    first.details.printings[0]!.releasedAt = first.details.printing.releasedAt;
    first.details.printings[1]!.releasedAt = first.details.printing.releasedAt;
    first.details.printings[0]!.thumbnail = first.details.printing.images[0]?.urls.thumb ?? null;
    first.details.printings[1]!.thumbnail = first.details.printing.images[0]?.urls.thumb ?? null;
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
  const page = await openCardOnce("/?card=bolt&printing=a", { strip: true });
  page.asked[0]!.answer(found("a", ["a", "b"], { nextCursor: "b" }));
  await page.wait();
  page.asked[1]!.answer(found("a", ["a"], { nextCursor: "a" }));
  await page.wait(1000);
  expect(page.asked.map(({ cursor }) => cursor)).toEqual([null, "b", "a"]);
});

describe("the next printing the way the player is stepping", () => {
  const opened = async () => {
    const page = await openCardOnce("/?card=bolt&printing=b");
    page.asked[0]!.answer(found("b", ["a", "b", "c", "d", "e"]));
    await page.wait(400);
    return page;
  };
  type Page = Awaited<ReturnType<typeof opened>>;
  type Asked = Page["asked"][number];
  const ids = ({ asked }: Page) => asked.map(({ printing }) => printing);
  const stepTo = async (page: Page, id: string) => {
    page.shown().onPrintingChange(id);
    await page.wait(160);
  };
  /** Steps to c, which loads, so d is on its way. */
  const onC = async () => {
    const page = await opened();
    await stepTo(page, "c");
    page.asked[1]!.answer(found("c", ["a"]));
    await page.wait(160);
    return page;
  };

  it("is loaded only after a step has loaded, once each, and shows without a wait", async () => {
    const page = await opened();
    expect(ids(page)).toEqual(["b"]);
    await stepTo(page, "c");
    expect(ids(page)).toEqual(["b", "c"]);
    page.asked[1]!.answer(found("c", ["a"]));
    await page.wait(160);
    expect(ids(page)).toEqual(["b", "c", "d"]);
    page.asked[2]!.answer(found("d", ["a"]));
    await page.wait(400);
    // Its shops join the list only when the player gets there.
    expect(page.shown().printings[3]!.shopCount).toBe(0);
    page.shown().onPrintingChange("d");
    await page.wait();
    expect(page.shown()).toMatchObject({ status: "ready", printing: "d" });
    expect(page.shown().details!.printing.scryfallId).toBe("d");
    expect(page.shown().printings[3]!.shopCount).toBe(1);
    await page.wait(160);
    page.asked[3]!.answer(found("e", ["a"]));
    // The other way now. Nothing here is asked for twice.
    for (const id of ["c", "b", "c", "b", "c", "d", "e"]) {
      await stepTo(page, id);
      if (page.asked.length === 5 && !page.asked[4]!.over) {
        page.asked[4]!.answer(found("a", ["a"]));
        await page.wait();
      }
    }
    expect(ids(page)).toEqual(["b", "c", "d", "e", "a"]);
  });

  it("isn't asked for beside every printing passed quickly", async () => {
    const page = await onC();
    page.asked[2]!.answer(found("d", ["a"]));
    await page.wait();
    for (const id of ["d", "c", "b", "c", "d"]) {
      page.shown().onPrintingChange(id);
      await page.wait(40);
    }
    expect(ids(page)).toEqual(["b", "c", "d"]);
    await page.wait(80);
    expect(ids(page)).toEqual(["b", "c", "d", "e"]);
  });

  it("isn't asked for twice when the player gets there first", async () => {
    const page = await onC();
    await stepTo(page, "d");
    expect(page.shown().status).toBe("loading");
    page.asked[2]!.answer(found("d", ["a"]));
    await page.wait();
    expect(page.shown()).toMatchObject({ status: "ready", printing: "d" });
    await page.wait(160);
    expect(ids(page)).toEqual(["b", "c", "d", "e"]);
  });

  it("is dropped when the player goes elsewhere or closes the card", async () => {
    const page = await onC();
    expect(page.asked[2]!.over).toBe(false);
    page.shown().onPrintingChange("b");
    expect(page.asked[2]!.over).toBe(true);
    await page.wait(160);
    expect(ids(page)).toEqual(["b", "c", "d", "a"]);
    expect(page.asked[3]!.over).toBe(false);
    await page.close();
    expect(page.asked[3]!.over).toBe(true);
  });

  it.each([
    ["it's gone", (asked: Asked) => asked.answer(gone(["a"]))],
    ["the connection drops", (asked: Asked) => asked.drop()],
  ])("says nothing when %s, until the player steps there", async (_, fail) => {
    const page = await onC();
    const before = page.shown();
    fail(page.asked[2]!);
    await page.wait(400);
    expect(page.shown()).toMatchObject({ status: "ready", printing: "c" });
    expect(page.shown().printings).toBe(before.printings);
    await stepTo(page, "d");
    expect(ids(page)).toEqual(["b", "c", "d", "d"]);
    fail(page.asked[3]!);
    await page.wait();
    expect(page.shown().status).not.toMatch(/ready|loading/);
  });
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

  // It loaded before the player stepped to it, so its old details are here twice.
  it("doesn't bring a gone printing's old price back when the player steps back to it", async () => {
    const page = await openCardOnce("/?card=one&printing=a");
    page.asked[0]!.answer(found("a", ["a", "b", "c"]));
    await page.wait();
    page.shown().onPrintingChange("b");
    await page.wait(80);
    page.asked[1]!.answer(found("b", ["a"]));
    await page.wait(80);
    page.asked[2]!.answer(priced("c", "1.00"));
    await page.wait();
    page.shown().onPrintingChange("c");
    await page.wait(80);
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
