import { describe, expect, it } from "vitest";
import {
  distinctLabeller,
  labelOf,
  localClass,
  localSelector,
  moduleFile,
  selectorFile,
  selectorHook,
  type LabelParts,
} from "@/dev/motion-inspector/names";

const parts = (over: Partial<LabelParts>): LabelParts => ({
  key: "a",
  tag: "div",
  id: "",
  classes: [],
  text: "",
  nth: 1,
  ...over,
});

describe("localClass", () => {
  it("prints a CSS-module class as its local name", () => {
    expect(localClass("search-bar-module__BvPSCq__line")).toBe("line");
    expect(localClass("search-bar-module__BvPSCq__lineWords")).toBe("lineWords");
    expect(localClass("preview-module__x9_aQq__search-row")).toBe("search-row");
    expect(localClass("card-module__AbCdEf__card__title")).toBe("card__title");
    // The hash may start or end with an underscore.
    expect(localClass("preview-module___MLLqG__page")).toBe("page");
    expect(localClass("preview-module__MLLqG___page")).toBe("page");
  });

  it("leaves a plain class unchanged", () => {
    expect(localClass("card")).toBe("card");
    expect(localClass("hover-card__title")).toBe("hover-card__title");
  });
});

describe("labelOf", () => {
  it("is the tag and class, then the visible text in quotes", () => {
    expect(
      labelOf(parts({ tag: "span", classes: ["search-bar-module__BvPSCq__badge"], text: "5" })),
    ).toBe('span.badge "5"');
    expect(labelOf(parts({ tag: "button", classes: ["search-bar-module__BvPSCq__line"] }))).toBe(
      "button.line",
    );
  });

  it("never uses a number as the name: the tag comes first", () => {
    expect(labelOf(parts({ tag: "span", text: "5" }))).toBe('span "5"');
  });

  it("cuts the text at 40 characters", () => {
    const text = "The quick brown fox jumps over the lazy dog, twice";
    const label = labelOf(parts({ tag: "p", text }));
    expect(label).toBe('p "The quick brown fox jumps over the lazy…"');
    expect(label.slice(3, -1)).toHaveLength(40);
  });
});

describe("distinctLabeller", () => {
  const labelAll = (list: LabelParts[]) => list.map(distinctLabeller(list));

  it("gives five sibling div.card elements five different labels", () => {
    const cards = [1, 2, 3, 4, 5].map((nth) => parts({ key: `p:${nth}`, classes: ["card"], nth }));
    expect(labelAll(cards)).toEqual([1, 2, 3, 4, 5].map((n) => `div.card:nth-child(${n})`));
  });

  it("adds the next class before the position", () => {
    const labels = labelAll([
      parts({ key: "p:1", classes: ["card", "top"], nth: 1 }),
      parts({ key: "p:2", classes: ["card", "middle"], nth: 2 }),
    ]);
    expect(labels).toEqual(["div.card.top", "div.card.middle"]);
  });

  it("leaves labels that already differ alone, and one element keeps one label", () => {
    const labels = labelAll([
      parts({ key: "p:1", tag: "span", classes: ["badge"], text: "5", nth: 2 }),
      parts({ key: "p:1", tag: "span", classes: ["badge"], text: "5", nth: 2 }),
      parts({ key: "p:2", tag: "span", classes: ["badge"], text: "6", nth: 3 }),
    ]);
    expect(labels).toEqual(['span.badge "5"', 'span.badge "5"', 'span.badge "6"']);
  });

  it("keeps each moment's text, and what tells elements apart stays with the element", () => {
    const labels = labelAll([
      parts({ key: "p:1", tag: "span", classes: ["badge"], text: "5", nth: 1 }),
      parts({ key: "p:1", tag: "span", classes: ["badge"], text: "6", nth: 1 }),
      parts({ key: "p:2", tag: "span", classes: ["badge"], text: "6", nth: 2 }),
    ]);
    expect(labels).toEqual([
      'span.badge:nth-child(1) "5"',
      'span.badge:nth-child(1) "6"',
      'span.badge:nth-child(2) "6"',
    ]);
  });

  it("takes an element saved in an earlier page load for the same one when nothing differs", () => {
    const labels = labelAll([
      parts({ key: "old:1", classes: ["menu"], text: "Account menu", nth: 2 }),
      parts({ key: "new:9", classes: ["menu"], text: "Account menu", nth: 2 }),
    ]);
    expect(labels).toEqual(['div.menu "Account menu"', 'div.menu "Account menu"']);
  });

  it("numbers elements that nothing else tells apart", () => {
    const labels = labelAll([
      parts({ key: "p:1", classes: ["dot"], nth: 1 }),
      parts({ key: "p:2", classes: ["dot"], nth: 1 }),
    ]);
    expect(labels).toEqual(["div.dot (1)", "div.dot (2)"]);
  });

  // Ronny's paste of Nov 10, 2026: the search bar's placeholder is a new element each
  // time it comes back, and read `span.words:nth-child(3) "Search cards" (2)` before `(1)`.
  it("adds nothing that tells no two apart, and numbers in the order the page made them", () => {
    const words = (key: string) =>
      parts({ key, tag: "span", classes: ["words"], text: "Search cards", nth: 3 });
    // The one on the page now is listed first; it was made second.
    const labels = labelAll([words("p:9"), words("p:4")]);
    expect(labels).toEqual(['span.words "Search cards" (2)', 'span.words "Search cards" (1)']);
  });
});

describe("distinctLabeller, cases Greptile raised on #267", () => {
  const badge = (key: string, text = "") => parts({ key, tag: "span", classes: ["badge"], text });

  it("matches saved elements to current ones one to one", () => {
    // Two alike badges now (in different parents), and both saved in an earlier page load.
    const list = [badge("now:1"), badge("now:2"), badge("old:1"), badge("old:2")];
    const label = distinctLabeller(list);
    expect(label(list[2]!)).toBe(label(list[0]!));
    expect(label(list[3]!)).toBe(label(list[1]!));
    expect(label(list[2]!)).not.toBe(label(list[3]!));
  });

  it("numbers overlapping clashes in the order the page made the elements", () => {
    // Listed newest first: p:9 and p:4 both read "5", then p:4 and p:1 both read "6".
    const list = [badge("p:9", "5"), badge("p:4", "5"), badge("p:4", "6"), badge("p:1", "6")];
    const label = distinctLabeller(list);
    expect(list.map(label)).toEqual([
      'span.badge "5" (3)',
      'span.badge "5" (2)',
      'span.badge "6" (2)',
      'span.badge "6" (1)',
    ]);
  });

  it("numbers overlapping clashes without repeating a number", () => {
    // B reads "5" beside A, then "6" beside C: three elements, three labels at each moment.
    const a = badge("x:1", "5");
    const b5 = badge("x:2", "5");
    const b6 = badge("x:2", "6");
    const c = badge("x:3", "6");
    const label = distinctLabeller([a, b5, b6, c]);
    expect(label(a)).not.toBe(label(b5));
    expect(label(b6)).not.toBe(label(c));
    expect(new Set([label(a), label(b6), label(c)].map((l) => l.replace(/"\d"/, ""))).size).toBe(3);
  });
});

describe("selectorHook", () => {
  it("keeps the data attribute, id or role in the selector", () => {
    expect(selectorHook([{ name: "data-account-menu", value: "" }], "", null)).toBe(
      "[data-account-menu]",
    );
    expect(selectorHook([{ name: "data-animate", value: "bell" }], "", null)).toBe(
      '[data-animate="bell"]',
    );
    expect(selectorHook([{ name: "data-feedback", value: "true" }], "", null)).toBe(
      "[data-feedback]",
    );
    expect(selectorHook([{ name: "class", value: "x" }], "root", null)).toBe("#root");
    expect(selectorHook([], "", "dialog")).toBe("[role=dialog]");
  });

  it("skips state and library bookkeeping attributes", () => {
    expect(
      selectorHook(
        [
          { name: "data-state", value: "open" },
          { name: "data-motion-pop-id", value: "1" },
          { name: "data-agentation-x", value: "" },
        ],
        "",
        null,
      ),
    ).toBeNull();
  });
});

// ---- the stylesheet rule's file and selector (#260) ----
describe("moduleFile", () => {
  it("names the CSS module a class comes from", () => {
    expect(moduleFile("search-bar-module__BvPSCq__line")).toBe("search-bar.module.css");
    expect(moduleFile("HoverCards-module__x9_aQq__nudge")).toBe("HoverCards.module.css");
    expect(moduleFile("preview-module___MLLqG__page")).toBe("preview.module.css");
  });

  it("is null for a global class", () => {
    expect(moduleFile("card")).toBeNull();
    expect(moduleFile("hover-card__title")).toBeNull();
  });
});

describe("localSelector", () => {
  it("prints each CSS-module class in a selector by its local name", () => {
    expect(localSelector(".search-bar-module__BvPSCq__line")).toBe(".line");
    expect(
      localSelector(
        ".search-bar-module__BvPSCq__bar:hover > .search-bar-module__BvPSCq__line[data-on]",
      ),
    ).toBe(".bar:hover > .line[data-on]");
  });

  it("leaves a global selector as it is", () => {
    expect(localSelector('.menu[data-state="open"]')).toBe('.menu[data-state="open"]');
    expect(localSelector(".card:hover")).toBe(".card:hover");
  });
});

describe("selectorFile", () => {
  it("is the file of the selector's CSS-module classes, or null for a global selector", () => {
    expect(
      selectorFile(".search-bar-module__BvPSCq__bar:hover > .search-bar-module__BvPSCq__line"),
    ).toBe("search-bar.module.css");
    expect(selectorFile(".card:hover")).toBeNull();
  });
});
