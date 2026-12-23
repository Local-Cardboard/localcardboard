import { describe, expect, it, vi } from "vitest";
import type { CardReply } from "../app/card-details/load";
import { askApi } from "./ask-api";
import { found, gone, openCardOnce } from "./tiny-browser";

describe("a card opened from a link", () => {
  // Search syntax has no escape for a quote mark. A reversible printing's name repeats a face, so
  // the card's other printings don't have it.
  it("closes to a search that finds it by name", async () => {
    const opened = (name: string, layout?: string) => found("a", ["a"], { name, layout });
    const names = [
      "Bolt",
      "Fire // Ice",
      "Smuggler's Copter",
      'Henzie "Toolbox" Torre',
      "Henzie “Toolbox” Torre",
      '"Ach! Hans, Run!"',
    ];
    const ring = "Sol Ring // Sol Ring";
    const regent = "Bloomvine Regent // Claim Territory // Bloomvine Regent";
    // A card of its own. Lightning Bolt is another.
    const art = "Lightning Bolt // Lightning Bolt";
    const closed: [reply: CardReply, searched: string][] = [
      ...names.map((name): [CardReply, string] => [opened(name), name]),
      [opened(ring, "reversible_card"), "Sol Ring"],
      [opened(regent, "reversible_card"), "Bloomvine Regent"],
      // Only the name is known when the link's printing is missing.
      [gone(["b"], null, ring), "Sol Ring"],
      [opened(art, "art_series"), art],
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
      closed.map(([, name]) => [
        [true, name],
        [false, "prints"],
        [false, "unstocked"],
      ]),
    );
  });

  // Every JavaScript object has a "constructor".
  it("asks for a printing with any ID", async () => {
    const page = await openCardOnce("/?card=bolt&printing=constructor");
    expect(page.asked.map(({ printing }) => printing)).toEqual(["constructor"]);
  });
});

describe("the printing a player chose", () => {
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
