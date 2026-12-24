// Laws the website should keep and doesn't yet. Each test states the right behaviour, so it turns
// red when someone fixes it. Then drop its `.fails`.
import { execFileSync } from "node:child_process";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { sampleCard } from "../../app/card-details/samples";
import { label } from "../../components/ui/card-modal/listings";
import { found, gone, openCardOnce } from "../tiny-browser";

/** What the API's own code gives. It has its own import paths, so it runs in its own folder. */
function askApi(module: string, value: string, input: unknown = null): unknown {
  const read = `import * as api from "@/lib/${module}"; const input = JSON.parse(process.argv[1]);
    console.log(JSON.stringify(${value}));`;
  const args = ["--import", "tsx", "--input-type=module", "-e", read, "--", JSON.stringify(input)];
  return JSON.parse(execFileSync(process.execPath, args, { cwd: "../api", encoding: "utf8" }));
}

describe("a card opened from a link", () => {
  // Search syntax has no escape, so a name with " in it needs ' around it.
  it.fails("searches for the card's whole name when it closes", async () => {
    const name = 'Henzie "Toolbox" Torre';
    const page = await openCardOnce("/?card=henzie&printing=a");
    page.asked[0]!.answer(found("a", ["a"], { name }));
    await page.wait();
    page.shown().onClose();
    const { searchParams } = new URL(page.replace.mock.calls[0]![0], page.location);
    const terms = "api.readSearch(input).terms.map(({ exact, value }) => [exact, value])";
    expect(askApi("search/reader", terms, searchParams.get("q"))).toEqual([
      [true, name],
      [false, "prints"],
      [false, "unstocked"],
    ]);
  });

  it.fails("asks for a printing with any ID", async () => {
    const page = await openCardOnce("/?card=bolt&printing=constructor");
    expect(page.asked.map(({ printing }) => printing)).toEqual(["constructor"]);
  });

  it.fails("finds no sample card for an ID that isn't one", () => {
    expect(sampleCard("constructor")).toEqual({ status: "missing" });
  });
});

describe("the printing a player chose", () => {
  // The last request is stopped only after React has drawn the new choice.
  it.fails("stays chosen when the last one's reply arrives as they swipe on", async () => {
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
  });

  // An import can remove a printing that is still first in the list, and the button for a missing
  // printing chooses the first one (Problem in card-modal.tsx). Offering another printing is as
  // good as asking for this one again.
  it.fails("doesn't load forever when it is the one a missing printing's button offers", async () => {
    const page = await openCardOnce("/?card=bolt&printing=b");
    page.asked[0]!.answer(found("b", ["a", "b"]));
    await page.wait();
    page.shown().onPrintingChange("a");
    await page.wait(80);
    page.asked[1]!.answer(gone(["b"]));
    await page.wait();
    page.shown().onPrintingChange(page.shown().printings[0]!.scryfallId);
    await page.wait(1000);
    const waiting = page.asked.some(({ over }) => !over);
    expect({ status: page.shown().status, waiting }).not.toEqual({
      status: "loading",
      waiting: false,
    });
  });
});

// Stock moves printings between pages, so a page can hold only ones already in the list.
it.fails("loads on through a page of printings already in the list", async () => {
  const page = await openCardOnce("/?card=bolt&printing=a", { strip: true });
  page.asked[0]!.answer(found("a", ["a", "b"], { nextCursor: "b" }));
  await page.wait();
  page.asked[1]!.answer(found("a", ["a"], { nextCursor: "a" }));
  await page.wait(1000);
  expect(page.asked.map(({ cursor }) => cursor)).toEqual([null, "b", "a"]);
});

// Chrome knows fewer languages than Node. Chromium 159 gives these codes back as they are.
it.fails("names every language a card can be printed in, in Chrome too", () => {
  const unknown = new Set(["grc", "qya", "dw", "tlh"]);
  const { of } = Intl.DisplayNames.prototype;
  const names = vi.spyOn(Intl.DisplayNames.prototype, "of");
  onTestFinished(() => names.mockRestore());
  names.mockImplementation(function (this: Intl.DisplayNames, code) {
    return unknown.has(code) ? code : of.call(this, code);
  });
  const languages = askApi("scryfall/languages", "api.scryfallLanguages") as string[];
  expect(languages.filter((code) => label("language", code) === code)).toEqual([]);
});

// A search can have 1,000 characters, and the link to matches nobody has in stock adds 18. A page
// without that link is right too.
it.fails("links only to searches the API takes", async () => {
  const query = "bolt ".repeat(198).trim();
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  vi.stubEnv("API_BASE_URL", "https://api.test");
  const reply = { ok: true, total: 0, leftOut: 3, cards: [], warnings: [] };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply)));
  // Loaded late, as it brings its own card modal.
  const { default: Home } = await import("../../app/page");
  const html = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({ q: query }) }));
  const linked = [...html.matchAll(/href="([^"]*)"/g)].flatMap(([, href]) => {
    const { searchParams } = new URL(href!.replaceAll("&amp;", "&"), "https://web.test");
    return searchParams.get("q") ?? [];
  });
  const refused = "input.filter((text) => !api.readSearch(text).ok)";
  expect(askApi("search/reader", refused, [query, ...linked])).toEqual([]);
});
