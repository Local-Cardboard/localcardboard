import { describe, expect, it } from "vitest";
import {
  distinctLabels,
  labelOf,
  localClass,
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

describe("distinctLabels", () => {
  it("gives five sibling div.card elements five different labels", () => {
    const cards = [1, 2, 3, 4, 5].map((nth) =>
      parts({ key: `card${nth}`, classes: ["card"], nth }),
    );
    const labels = distinctLabels(cards);
    expect(new Set(labels.values()).size).toBe(5);
    expect(labels.get("card1")).toBe("div.card:nth-child(1)");
    expect(labels.get("card5")).toBe("div.card:nth-child(5)");
  });

  it("adds the next class before the position", () => {
    const labels = distinctLabels([
      parts({ key: "a", classes: ["card", "top"], nth: 1 }),
      parts({ key: "b", classes: ["card", "middle"], nth: 2 }),
    ]);
    expect(labels.get("a")).toBe("div.card.top");
    expect(labels.get("b")).toBe("div.card.middle");
  });

  it("leaves labels that already differ alone, and one element keeps one label", () => {
    const labels = distinctLabels([
      parts({ key: "a", tag: "span", classes: ["badge"], text: "5", nth: 2 }),
      parts({ key: "a", tag: "span", classes: ["badge"], text: "5", nth: 2 }),
      parts({ key: "b", tag: "span", classes: ["badge"], text: "6", nth: 3 }),
    ]);
    expect(labels.get("a")).toBe('span.badge "5"');
    expect(labels.get("b")).toBe('span.badge "6"');
  });

  it("numbers elements that nothing else tells apart", () => {
    const labels = distinctLabels([
      parts({ key: "a", classes: ["dot"], nth: 1 }),
      parts({ key: "b", classes: ["dot"], nth: 1 }),
    ]);
    expect(labels.get("a")).toBe("div.dot:nth-child(1) (1)");
    expect(labels.get("b")).toBe("div.dot:nth-child(1) (2)");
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
