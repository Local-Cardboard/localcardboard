import { describe, expect, it } from "vitest";
import {
  findTriggers,
  pruneCutoff,
  type ChangeEntry,
  type InputEntry,
  type StartedAnimation,
} from "@/dev/motion-inspector/triggers";

// Made-up elements, no DOM: an aria-label names them, `contains` walks parents.
function el(name: string, parent?: Element): Element {
  const self = {
    parent,
    getAttribute: (attr: string) => (attr === "aria-label" ? name : null),
    contains: (other: Element) => {
      for (let e: Element | undefined = other; e; e = (e as unknown as { parent?: Element }).parent)
        if (e === (self as unknown as Element)) return true;
      return false;
    },
  };
  return self as unknown as Element;
}

const panel = el("Panel");
const button = el("Feedback", panel);
const form = el("Form", panel);
const textarea = el("Note", form);

describe("findTriggers", () => {
  it("a click that changes the page under a still pointer is the one trigger", () => {
    // Chrome reports a click at whole pixels and pointer events at fractions.
    const click: InputEntry = { t: 1, kind: "click", target: button, pointer: { x: 599, y: 449 } };
    const inputs: InputEntry[] = [
      { t: -300, kind: "hover", target: button, pointer: { x: 599.99, y: 449.5 } },
      { t: 0, kind: "pointerdown", target: button, pointer: { x: 599.99, y: 449.5 } },
      click,
      { t: 3, kind: "focus", target: textarea },
      // The form now sits under the pointer, which hasn't moved.
      { t: 12, kind: "unhover", target: button, pointer: { x: 599.99, y: 449.5 } },
      { t: 12, kind: "hover", target: textarea, pointer: { x: 599.99, y: 449.5 } },
    ];
    const changes: ChangeEntry[] = [
      {
        t: 11,
        kind: "attr",
        el: panel,
        name: "data-stage",
        old: "closed",
        next: "open",
        sameTaskAs: click,
      },
      { t: 11, kind: "mount", el: form, sameTaskAs: click },
      {
        t: 11,
        kind: "attr",
        el: button,
        name: "data-pop",
        old: null,
        next: "1",
        sameTaskAs: click,
      },
    ];
    const started: StartedAnimation[] = [
      { el: button, name: "opacity", startedAt: 12 },
      { el: form, name: "opacity", startedAt: 12 },
      { el: panel, name: "transform", startedAt: 12 },
    ];

    const triggers = findTriggers(started, { inputs, changes }, 0);

    expect(triggers.map((t) => t.input)).toEqual(['click on "Feedback"']);
    expect(triggers[0]!.links.map((l) => [l.on, l.grade])).toEqual([
      ["Feedback", "handler"],
      ["Form", "handler"],
      ["Panel", "handler"],
    ]);
  });

  it("a hover after the pointer moved is still a trigger, and so is leaving", () => {
    const card = el("Card");
    const inputs: InputEntry[] = [
      { t: 0, kind: "click", target: button, pointer: { x: 40, y: 20 } },
      { t: 500, kind: "unhover", target: button, pointer: { x: 300, y: 200 } },
      { t: 500, kind: "hover", target: card, pointer: { x: 300, y: 200 } },
      { t: 900, kind: "unhover", target: card, pointer: { x: 600, y: 200 } },
      { t: 900, kind: "hover", target: panel, pointer: { x: 600, y: 200 } },
    ];
    const started: StartedAnimation[] = [
      { el: card, name: "transform", startedAt: 502 },
      { el: card, name: "transform", startedAt: 903 },
    ];

    const triggers = findTriggers(started, { inputs, changes: [] }, 0);

    expect(triggers.map((t) => [t.input, t.at])).toEqual([
      ['hover on "Card"', 500],
      ['pointer left "Card"', 900],
    ]);
  });

  it("a hover a scroll brought under the still pointer is a trigger", () => {
    const card = el("Card");
    const inputs: InputEntry[] = [
      { t: 0, kind: "click", target: panel, pointer: { x: 300, y: 200 } },
      { t: 300, kind: "hover", target: card, pointer: { x: 300, y: 200 }, scrolled: true },
    ];
    const started: StartedAnimation[] = [{ el: card, name: "transform", startedAt: 302 }];

    const triggers = findTriggers(started, { inputs, changes: [] }, 0);

    expect(triggers.map((t) => t.input)).toEqual(['hover on "Card"']);
  });

  it("a take that starts with the pointer resting knows where it was", () => {
    // Enter on the button: the key and the click it fires carry no position, and
    // the pointer's last one is older than the take's window.
    const key: InputEntry = { t: 0, kind: "keydown", target: button, key: "Enter" };
    const inputs: InputEntry[] = [
      key,
      { t: 1, kind: "click", target: button },
      { t: 12, kind: "unhover", target: button, pointer: { x: 599.99, y: 449.5 } },
      { t: 12, kind: "hover", target: textarea, pointer: { x: 599.99, y: 449.5 } },
    ];
    const changes: ChangeEntry[] = [{ t: 11, kind: "mount", el: form, sameTaskAs: key }];
    const started: StartedAnimation[] = [{ el: form, name: "opacity", startedAt: 12 }];
    const log = { inputs, changes, pointerBefore: { x: 599.99, y: 449.5 } };

    const triggers = findTriggers(started, log, 0);

    expect(triggers.map((t) => t.input)).toEqual(['click on "Feedback"']);
  });
  // Greptile on #267. The log holds a position only where the pointer crossed
  // into an element, so comparing those misses moves inside one. The log now
  // notes, as it records a hover, whether the pointer had moved to get there.
  it("a pointer that moved inside an element and left where it came in did leave", () => {
    const card = el("Card");
    const inputs: InputEntry[] = [
      { t: 0, kind: "hover", target: card, pointer: { x: 100.4, y: 50 }, moved: true },
      { t: 500, kind: "unhover", target: card, pointer: { x: 99.6, y: 50 }, moved: true },
      { t: 500, kind: "hover", target: panel, pointer: { x: 99.6, y: 50 }, moved: true },
    ];
    const started: StartedAnimation[] = [{ el: card, name: "transform", startedAt: 502 }];

    const triggers = findTriggers(started, { inputs, changes: [] }, 0);

    expect(triggers.map((t) => t.input)).toEqual(['pointer left "Card"']);
  });

  it("a hover the page made is dropped wherever the pointer last crossed into an element", () => {
    // The pointer came in at the button's edge, moved to its middle and rested
    // (longer than the log is kept, even); Enter then opens the form under it.
    const key: InputEntry = { t: 0, kind: "keydown", target: button, key: "Enter" };
    const inputs: InputEntry[] = [
      { t: -900, kind: "hover", target: button, pointer: { x: 550.4, y: 385.5 }, moved: true },
      key,
      { t: 1, kind: "click", target: button },
      { t: 12, kind: "unhover", target: button, pointer: { x: 600.3, y: 400.1 }, moved: false },
      { t: 12, kind: "hover", target: textarea, pointer: { x: 600.3, y: 400.1 }, moved: false },
    ];
    const changes: ChangeEntry[] = [{ t: 11, kind: "mount", el: form, sameTaskAs: key }];
    const started: StartedAnimation[] = [{ el: form, name: "opacity", startedAt: 12 }];

    const triggers = findTriggers(started, { inputs, changes }, 0);

    expect(triggers.map((t) => t.input)).toEqual(['click on "Feedback"']);
  });
});

// Greptile on #267: a take can run two minutes, and its Sequence needs every input in it.
describe("pruneCutoff", () => {
  it("keeps 30 seconds of the log when nothing is recording", () => {
    expect(pruneCutoff(100_000, null)).toBe(70_000);
  });

  it("keeps everything a take that is recording will need, look-back included", () => {
    expect(pruneCutoff(100_000, 10_000)).toBe(8_500);
    // A take younger than the log's own reach changes nothing.
    expect(pruneCutoff(100_000, 95_000)).toBe(70_000);
  });
});
