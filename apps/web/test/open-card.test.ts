import type { CardFound } from "@localcardboard/contracts";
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
    expect(page.shown().printings[1]!.listings).toHaveLength(1);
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
