import { afterEach, describe, expect, it, vi } from "vitest";
import { selectorList, specificity, styleRuleOf } from "@/dev/motion-inspector/rule";

describe("selectorList", () => {
  it("splits a selector list at its top-level commas only", () => {
    expect(selectorList('.a, :is(.b, .c) > p,[data-x=","] , .d')).toEqual([
      ".a",
      ":is(.b, .c) > p",
      '[data-x=","]',
      ".d",
    ]);
  });
});

describe("specificity", () => {
  it("counts ids, then classes, attributes and pseudo-classes, then types and pseudo-elements", () => {
    expect(specificity(".card")).toEqual([0, 1, 0]);
    expect(specificity(".card:hover")).toEqual([0, 2, 0]);
    expect(specificity("#nav .item > a")).toEqual([1, 1, 1]);
    expect(specificity('.menu[data-state="open"]')).toEqual([0, 2, 0]);
    expect(specificity("section.section:nth-child(2)")).toEqual([0, 2, 1]);
    expect(specificity("*")).toEqual([0, 0, 0]);
  });

  it("counts a pseudo-element, written either way, as a type", () => {
    expect(specificity(".badge::before")).toEqual([0, 1, 1]);
    expect(specificity(".badge:after")).toEqual([0, 1, 1]);
  });

  it("takes :is, :not and :has as their most specific argument, and :where as nothing", () => {
    expect(specificity(":is(#a, .b) p")).toEqual([1, 0, 1]);
    expect(specificity(".x:not(.a.b)")).toEqual([0, 3, 0]);
    expect(specificity(":where(#a .b) .c")).toEqual([0, 1, 0]);
    expect(specificity("li:nth-child(2 of .row)")).toEqual([0, 2, 1]);
  });

  it("reads an escaped character as part of its name", () => {
    expect(specificity(".hover\\:lift:hover")).toEqual([0, 2, 0]);
  });
});

// Greptile on #267: a page-load take can hold an animation whose element left
// the page before the inspector started.
describe("styleRuleOf", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("finds no rule, and doesn't throw, for an element that is off the page", () => {
    class CSSTransition {}
    vi.stubGlobal("CSSTransition", CSSTransition);
    vi.stubGlobal("Document", class {});
    vi.stubGlobal("ShadowRoot", class {});
    // A detached element's root is the top of its own subtree: no stylesheets.
    const detachedTop = {};
    const target = { getRootNode: () => detachedTop };
    const anim = Object.assign(new CSSTransition(), { effect: { target, pseudoElement: null } });

    expect(styleRuleOf(anim as unknown as Animation)).toBeNull();
  });
});
