import { describe, expect, it } from "vitest";
import type { LabelParts } from "@/dev/motion-inspector/names";
import type { AnimRecord, Take } from "@/dev/motion-inspector/recorder";
import { buildSequence } from "@/dev/motion-inspector/sequence";
import type { ChangeEntry, InputEntry } from "@/dev/motion-inspector/triggers";
import type { SequenceGroup } from "@/dev/motion-inspector/types";

// Made-up elements, no DOM: an aria-label names them, `contains` walks parents.
function el(name: string, parent?: Element): Element {
  const self = {
    name,
    parentElement: parent ?? null,
    getAttribute: (attr: string) => (attr === "aria-label" ? name : null),
    contains: (other: Element) => {
      for (let e: Element | null = other; e; e = e.parentElement)
        if (e === (self as unknown as Element)) return true;
      return false;
    },
  };
  return self as unknown as Element;
}

const parts = (e: Element): LabelParts => ({
  key: (e as unknown as { name: string }).name,
  tag: "div",
  id: "",
  classes: [],
  text: (e as unknown as { name: string }).name,
  nth: 1,
});

let seq = 0;
/** A recorded transition that started at `at` (recording time) and ran forwards. */
function rec(
  target: Element,
  at: number,
  over: Partial<AnimRecord> = {},
  values: Record<string, [string, string]> = { opacity: ["0", "1"] },
): AnimRecord {
  const duration = typeof over.timing?.duration === "number" ? over.timing.duration : 200;
  return {
    seq: seq++,
    anim: {} as Animation,
    target,
    pseudo: null,
    kind: "css-transition",
    name: Object.keys(values).join(", "),
    keyframes: [
      {
        offset: 0,
        easing: "linear",
        ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v[0]])),
      },
      {
        offset: 1,
        easing: "linear",
        ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v[1]])),
      },
    ],
    timing: { duration, delay: 0, iterations: 1, easing: "ease-out", fill: "backwards" },
    bornAt: at,
    finishedAt: at + duration,
    endedAt: null,
    heldUntil: null,
    segments: [{ t: at, ct: 0, rate: 1 }],
    rule: null,
    ...over,
  };
}

function take(
  anims: AnimRecord[],
  inputs: InputEntry[] = [],
  duration = 2000,
  changes: ChangeEntry[] = [],
): Take {
  return {
    id: 1,
    pageLoad: false,
    framesReal: [],
    startedAt: 0,
    triggers: { inputs, changes },
    scope: [],
    duration,
    ops: [],
    anims,
    frames: [0],
    interactions: [],
    truncated: false,
  };
}

const list = el("List");
const undo = el("Undo");
const save = el("Save");
const notice = el("Notice");
const badge = el("Badge");

/** The input a group is under, as `click Undo`; null for no input. */
const inputOf = (g: SequenceGroup) => (g.input ? `${g.input.kind} ${g.input.element.text}` : null);

describe("buildSequence", () => {
  it("two inputs give two groups in time order, each motion under the input that set it off", () => {
    const inputs: InputEntry[] = [
      { t: 211, kind: "click", target: undo, pointer: { x: 10, y: 10 } },
      { t: 900, kind: "click", target: save, pointer: { x: 90, y: 10 } },
    ];
    const anims = [
      rec(badge, 905, {}, { transform: ["scale(0.6)", "none"] }),
      rec(notice, 211, {}, { opacity: ["1", "0"] }),
    ];

    const groups = buildSequence(take(anims, inputs), { parts });

    expect(groups.map((g) => [g.at, inputOf(g), g.input?.grade])).toEqual([
      [211, "click Undo", "handler"],
      [900, "click Save", "handler"],
    ]);
    expect(groups.map((g) => g.motions.map((m) => m.element.text))).toEqual([
      ["Notice"],
      ["Badge"],
    ]);
  });

  it("a motion with no input sits in a no-input group, kept in time order around the inputs", () => {
    const inputs: InputEntry[] = [{ t: 500, kind: "click", target: undo, pointer: { x: 1, y: 1 } }];
    // A timer's toast at 100ms, the click's notice, and a toast 2.5s after the click.
    const anims = [rec(badge, 100), rec(notice, 505), rec(save, 3000)];

    const groups = buildSequence(take(anims, inputs, 4000), { parts });

    expect(groups.map((g) => [g.at, inputOf(g), g.motions.map((m) => m.element.text)])).toEqual([
      [100, null, ["Badge"]],
      [500, "click Undo", ["Notice"]],
      [3000, null, ["Save"]],
    ]);
  });

  it("each motion carries its values, times and timing; finished and running both listed", () => {
    const line = el("Line");
    const inputs: InputEntry[] = [{ t: 211, kind: "click", target: undo, pointer: { x: 1, y: 1 } }];
    const lineTiming = {
      duration: 200,
      delay: 50,
      iterations: 1,
      easing: "linear",
      fill: "backwards" as const,
    };
    // CSS puts the transition's easing on the keyframes: the line's is there.
    const kf = (offset: number, values: Record<string, string>) => ({
      offset,
      easing: offset === 0 ? "cubic-bezier(0.2, 0, 0, 1)" : "linear",
      ...values,
    });
    const anims = [
      rec(
        notice,
        211,
        { timing: { duration: 120, delay: 0, iterations: 1, easing: "ease-out" } },
        {
          opacity: ["1", "0"],
        },
      ),
      // Two transitions that start together on the line: one motion, still running when the take ends.
      rec(line, 211, {
        name: "opacity",
        keyframes: [kf(0, { opacity: "0" }), kf(1, { opacity: "1" })],
        timing: lineTiming,
        finishedAt: null,
      }),
      rec(line, 212, {
        name: "transform",
        keyframes: [kf(0, { transform: "translateY(-4px)" }), kf(1, { transform: "none" })],
        timing: lineTiming,
        finishedAt: null,
        segments: [{ t: 212, ct: 0, rate: 1 }],
      }),
    ];

    const [group] = buildSequence(take(anims, inputs, 400), { parts });

    expect(group!.motions).toEqual([
      {
        element: parts(notice),
        kind: "css-transition",
        properties: [{ property: "opacity", from: "1", to: "0", path: null }],
        start: 211,
        end: 331,
        duration: 120,
        easing: "ease-out",
        delay: 0,
        running: false,
      },
      {
        element: parts(line),
        kind: "css-transition",
        properties: [
          { property: "opacity", from: "0", to: "1", path: null },
          { property: "transform", from: "translateY(-4px)", to: "none", path: null },
        ],
        start: 261,
        end: 461,
        duration: 200,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
        delay: 50,
        running: true,
      },
    ]);
  });

  it("six siblings with the same motion, 30ms apart, are one entry; a different motion stays apart", () => {
    const inputs: InputEntry[] = [{ t: 211, kind: "click", target: undo, pointer: { x: 1, y: 1 } }];
    const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => el(`Row ${n}`, list));
    const timing = (delay: number) => ({ duration: 200, delay, iterations: 1, easing: "ease-out" });
    // A CSS stagger: one class change, each row's transition-delay 30ms more.
    const anims = [
      ...rows.slice(0, 6).map((row, i) => rec(row, 211, { timing: timing(i * 30) })),
      rec(rows[6]!, 211, { timing: timing(180) }, { transform: ["translateY(4px)", "none"] }),
    ];

    const [group] = buildSequence(take(anims, inputs), { parts });

    expect(group!.motions).toEqual([
      {
        element: parts(rows[0]!),
        kind: "css-transition",
        properties: [{ property: "opacity", from: "0", to: "1", path: null }],
        start: 211,
        end: 561,
        duration: 200,
        easing: "ease-out",
        delay: 0,
        running: false,
        stagger: { count: 6, spacing: 30 },
      },
      expect.objectContaining({ element: parts(rows[6]!), start: 391 }),
    ]);
  });

  it("a looping ambient animation is in no group", () => {
    const spinner = el("Spinner");
    const anims = [
      rec(spinner, -Infinity, {
        kind: "css-animation",
        name: "spin",
        timing: { duration: 1000, iterations: Infinity },
        finishedAt: null,
        segments: [{ t: 0, ct: 400, rate: 1 }],
      }),
      rec(notice, 300),
    ];

    const groups = buildSequence(take(anims), { parts });

    expect(groups.flatMap((g) => g.motions.map((m) => m.element.text))).toEqual(["Notice"]);
  });

  it("with a trim range, only motions moving inside it are listed", () => {
    const inputs: InputEntry[] = [
      { t: 100, kind: "click", target: undo, pointer: { x: 1, y: 1 } },
      { t: 1000, kind: "click", target: save, pointer: { x: 9, y: 1 } },
    ];
    const anims = [
      rec(notice, 100), // 100–300ms: before the range
      rec(badge, 1000, { timing: { duration: 600 } }), // 1000–1600ms: still running at its end
      rec(save, 1500), // 1500–1700ms: after the range
    ];

    const groups = buildSequence(take(anims, inputs), { parts, range: { from: 400, to: 1200 } });

    expect(
      groups.map((g) => [inputOf(g), g.motions.map((m) => [m.element.text, m.running])]),
    ).toEqual([["click Save", [["Badge", true]]]]);
  });

  it("a motion on an element the change added to the page is marked mounted", () => {
    const form = el("Form");
    const field = el("Field", form);
    const click: InputEntry = { t: 211, kind: "click", target: undo, pointer: { x: 1, y: 1 } };
    const changes: ChangeEntry[] = [
      { t: 212, kind: "mount", el: form, sameTaskAs: click },
      { t: 212, kind: "attr", el: notice, name: "data-state", old: "open", next: "closed" },
    ];
    const anims = [rec(field, 214), rec(notice, 214, {}, { opacity: ["1", "0"] })];

    const [group] = buildSequence(take(anims, [click], 2000, changes), { parts });

    expect(group!.motions.map((m) => [m.element.text, m.mounted])).toEqual([
      ["Field", true],
      ["Notice", undefined],
    ]);
  });

  it("a hover cut during its delay never moved and is not listed; one cut half-way is marked", () => {
    const card = el("Card");
    const inputs: InputEntry[] = [
      { t: 100, kind: "hover", target: card, pointer: { x: 1, y: 1 } },
      { t: 150, kind: "unhover", target: card, pointer: { x: 90, y: 90 } },
      { t: 600, kind: "hover", target: card, pointer: { x: 3, y: 3 } },
      { t: 700, kind: "unhover", target: card, pointer: { x: 90, y: 90 } },
    ];
    const hover = { duration: 200, delay: 100, iterations: 1, easing: "ease-out" };
    const anims = [
      rec(card, 100, { timing: hover, finishedAt: null, endedAt: 150 }), // left before it moved
      rec(card, 600, { timing: hover, finishedAt: null, endedAt: 750 }), // left half-way
    ];

    const groups = buildSequence(take(anims, inputs), { parts });

    expect(
      groups.map((g) => [inputOf(g), g.motions.map((m) => [m.start, m.end, m.interrupted])]),
    ).toEqual([["hover Card", [[700, 750, true]]]]);
  });

  it("motions are listed by when they start moving, and only evenly spaced siblings make a stagger", () => {
    const inputs: InputEntry[] = [{ t: 211, kind: "click", target: undo, pointer: { x: 1, y: 1 } }];
    const rows = [1, 2, 3, 4].map((n) => el(`Row ${n}`, list));
    const timing = (delay: number) => ({ duration: 200, delay, iterations: 1, easing: "ease-out" });
    const anims = [
      rec(notice, 211, { timing: timing(300) }, { opacity: ["1", "0"] }), // made first, moves at 511
      ...[0, 30, 60].map((d, i) => rec(rows[i]!, 212, { timing: timing(d) })),
      rec(rows[3]!, 212, { timing: timing(600) }), // the same motion, but long after the others
    ];

    const [group] = buildSequence(take(anims, inputs), { parts });

    expect(group!.motions.map((m) => [m.element.text, m.start, m.stagger])).toEqual([
      ["Row 1", 212, { count: 3, spacing: 30 }],
      ["Notice", 511, undefined],
      ["Row 4", 812, undefined],
    ]);
  });

  it("an animation the page plays at half speed takes twice as long in the take", () => {
    const anims = [
      rec(notice, 100, {
        timing: { duration: 200, delay: 50, iterations: 1 },
        segments: [{ t: 100, ct: 0, rate: 0.5 }],
      }),
    ];

    const [group] = buildSequence(take(anims), { parts });

    expect(group!.motions.map((m) => [m.start, m.end, m.duration, m.delay])).toEqual([
      [200, 600, 200, 50],
    ]);
  });

  it("a motion names the stylesheet rule that set it, and a CSS animation its keyframes", () => {
    const deck = el("Deck");
    const rule = { selector: ".deck", file: "search-bar.module.css" };
    const anims = [
      rec(deck, 100, { kind: "css-animation", name: "search-bar-module__BvPSCq__deckIn", rule }),
      rec(notice, 100, { rule: { selector: ".notice", file: null } }),
    ];

    const [group] = buildSequence(take(anims), { parts });

    expect(group!.motions.map((m) => [m.element.text, m.animation, m.rule])).toEqual([
      ["Deck", "search-bar-module__BvPSCq__deckIn", rule],
      ["Notice", undefined, { selector: ".notice", file: null }],
    ]);
  });

  it("a key press names its key", () => {
    const field = el("Field");
    const inputs: InputEntry[] = [{ t: 50, kind: "keydown", target: field, key: "Escape" }];

    const [group] = buildSequence(take([rec(notice, 52)], inputs), { parts });

    expect(group!.input).toEqual({
      kind: "keydown",
      key: "Escape",
      element: parts(field),
      grade: "handler",
    });
  });

  it("an animation cancelled and started again on the same element is two motions", () => {
    const form = el("Form");
    // A library starts the form's fade, cancels it 11ms in, and starts it again.
    const anims = [rec(form, 100, { finishedAt: null, endedAt: 111 }), rec(form, 105)];

    const [group] = buildSequence(take(anims), { parts });

    expect(group!.motions.map((m) => [m.start, m.end, m.properties.length, m.interrupted])).toEqual(
      [
        [100, 111, 1, true],
        [105, 305, 1, undefined],
      ],
    );
  });
});
