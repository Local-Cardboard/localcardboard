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
    frozenSpans: [],
    speeds: [],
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

  // Ronny, Nov 10, 2026: the range keeps what is moving inside it, wherever it started.
  it("a motion that started before the trim range and is still moving inside it is listed", () => {
    const inputs: InputEntry[] = [{ t: 300, kind: "click", target: undo, pointer: { x: 1, y: 1 } }];
    const anims = [rec(notice, 300, { timing: { duration: 300 } })]; // 300–600ms

    const groups = buildSequence(take(anims, inputs), { parts, range: { from: 400, to: 1200 } });

    expect(
      groups.map((g) => [inputOf(g), g.motions.map((m) => [m.element.text, m.start, m.end])]),
    ).toEqual([["click Undo", [["Notice", 300, 600]]]]);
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

  // The page-load check read "9 × section.section, 21ms apart" once in five runs:
  // the first gap came out a millisecond short, and siblings starting at once passed for evenly spaced.
  it("siblings that start at once don't join a stagger whose first gap is a little off", () => {
    const inputs: InputEntry[] = [{ t: 211, kind: "click", target: undo, pointer: { x: 1, y: 1 } }];
    const rows = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => el(`Row ${n}`, list));
    const timing = (delay: number) => ({ duration: 200, delay, iterations: 1, easing: "ease-out" });
    const anims = [
      rec(rows[0]!, 211, { timing: timing(0) }),
      rec(rows[1]!, 210, { timing: timing(40) }), // its start estimate a millisecond early
      ...[80, 120, 160, 160, 160, 160, 160].map((d, i) =>
        rec(rows[i + 2]!, 211, { timing: timing(d) }),
      ),
    ];

    const [group] = buildSequence(take(anims, inputs), { parts });

    expect(group!.motions.map((m) => [m.start, m.stagger])).toEqual([
      [211, { count: 5, spacing: 40 }],
      [371, { count: 4, spacing: 0 }],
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

  it("an animation that finished early and was played again was not interrupted", () => {
    const form = el("Form");
    // The page finished a 1000ms fade at 200ms (finish()), then played it again at 300ms:
    // the first record ends at the restart, which is no cut-off.
    const anims = [
      rec(form, 100, {
        timing: { duration: 1000, delay: 0, iterations: 1, easing: "linear", fill: "forwards" },
        finishedAt: 200,
        endedAt: 300,
      }),
    ];

    const [group] = buildSequence(take(anims), { parts });

    expect(group!.motions.map((m) => [m.start, m.end, m.interrupted])).toEqual([
      [100, 1100, undefined],
    ]);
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

// ---- script-driven motion, measured from the recorded frames (#265) ----

type StyleOp = Extract<Take["ops"][number], { type: "attr" }>;

/**
 * The style attribute as a script wrote it, one entry per frame: [take time,
 * the attribute after that frame's writes]. Each is one recorded change, as the
 * recorder logs it, with the properties that changed.
 */
function styleFrames(target: Element, frames: [number, string][], before: string | null = null) {
  const props = (text: string | null) =>
    new Map(
      (text ?? "")
        .split(";")
        .filter((p) => p.includes(":"))
        .map((p) => [p.split(":")[0]!.trim(), p.slice(p.indexOf(":") + 1).trim()]),
    );
  let old = before;
  return frames.map(([t, next]): StyleOp => {
    const a = props(old);
    const b = props(next);
    const styleProps = [...new Set([...a.keys(), ...b.keys()])].filter(
      (k) => a.get(k) !== b.get(k),
    );
    const op: StyleOp = {
      t,
      type: "attr",
      el: target,
      name: "style",
      ns: null,
      old,
      next,
      styleProps,
    };
    old = next;
    return op;
  });
}

/** A take with no recorded animations, only these page changes. */
const scriptTake = (ops: Take["ops"], inputs: InputEntry[] = [], duration = 2000): Take => ({
  ...take([], inputs, duration),
  ops,
});

/** An rAF box moving 200px over 1000ms from a click at 200ms, written each 60Hz frame: the first a frame in. */
function rafFrames(): [number, string][] {
  const frames: [number, string][] = [];
  for (let i = 1; i <= 60; i++) {
    const t = 200 + (i * 1000) / 60;
    const p = (t - 200) / 1000;
    frames.push([t, `transform: translateX(${(200 * (1 - (1 - p) ** 3)).toFixed(3)}px);`]);
  }
  return frames;
}

describe("buildSequence: script-driven motion", () => {
  const run = el("Run rAF box");
  const box = el("Box");
  const click: InputEntry = { t: 200, kind: "click", target: run, pointer: { x: 5, y: 5 } };

  it("a script-driven property is one motion: first and last value, start, end and duration, marked measured", () => {
    const frames = rafFrames();
    const groups = buildSequence(scriptTake(styleFrames(box, frames), [click]), { parts });

    expect(groups.map(inputOf)).toEqual(["click Run rAF box"]);
    const [motion] = groups[0]!.motions;
    expect(groups[0]!.motions).toHaveLength(1);
    expect(motion).toMatchObject({
      element: { text: "Box" },
      kind: "js",
      measured: true,
      properties: [
        {
          property: "transform",
          from: "translateX(9.834px)",
          to: "translateX(200.000px)",
          path: null,
        },
      ],
      running: false,
    });
    expect(motion!.start).toBeCloseTo(216.7, 1);
    expect(motion!.end).toBeCloseTo(1200, 1);
    expect(motion!.duration).toBeCloseTo(983.3, 1);
  });

  it("a script-driven property that never changes in the take gives no motion", () => {
    const card = el("Card");
    // Motion writes each border-radius longhand in its own step, so the attribute
    // changes several times within a frame, and every frame ends at 12px again.
    const ops: Take["ops"] = [];
    let old: string | null = "border-radius: 12px;";
    for (let i = 1; i <= 20; i++) {
      const t = 300 + (i * 1000) / 60;
      const steps = [
        `border-radius: 9% 12px 12px / 22% 12px 12px; transform-origin: 50% 50% 0px;`,
        `border-radius: 12px; transform-origin: 50% 50% 0px;`,
      ];
      const frame = styleFrames(
        card,
        steps.map((next) => [t, next]),
        old,
      );
      ops.push(...frame);
      old = steps[steps.length - 1]!;
    }

    expect(buildSequence(scriptTake(ops), { parts })).toEqual([]);
  });

  it("a property that rests longer than 150ms and moves again is two motions, each under its own input", () => {
    const back: InputEntry = { t: 1500, kind: "click", target: run, pointer: { x: 5, y: 5 } };
    const frames = (at: number, xs: number[]): [number, string][] =>
      xs.map((x, i) => [at + i * 16, `transform: translateX(${x}px);`]);
    const ops = styleFrames(box, [...frames(216, [10, 100, 200]), ...frames(1516, [190, 100, 0])]);

    const groups = buildSequence(scriptTake(ops, [click, back]), { parts });

    expect(
      groups.map((g) =>
        g.motions.map((m) => [m.start, m.end, m.properties[0]!.from, m.properties[0]!.to]),
      ),
    ).toEqual([
      [[216, 248, "translateX(10px)", "translateX(200px)"]],
      [[1516, 1548, "translateX(190px)", "translateX(0px)"]],
    ]);
  });

  it("a value that ends where it began still moved: the furthest value goes between", () => {
    // A hop: the script's first frame writes the rest value, its last goes back to it.
    const ops = styleFrames(
      box,
      [0, 6, 9, 6, 0].map((y, i) => [216 + i * 16, `transform: translateY(${-y}px);`]),
    );

    const [motion] = buildSequence(scriptTake(ops, [click]), { parts })[0]!.motions;

    expect(motion!.properties).toEqual([
      {
        property: "transform",
        from: "translateY(0px)",
        to: "translateY(0px)",
        path: ["translateY(0px)", "translateY(-9px)", "translateY(0px)"],
      },
    ]);
  });

  it("properties of one script-driven change on one element, ending a frame apart, are one motion", () => {
    const feedback = el("Feedback");
    // Motion's layout morph: a scale and the corner radius that keeps it round.
    const ops = styleFrames(feedback, [
      [320, "border-radius: 11% / 29%; transform: scale(0.34, 0.31);"],
      [336, "border-radius: 9% / 22%; transform: scale(0.43, 0.41);"],
      [352, "border-radius: 4% / 9%; transform: scale(0.9, 0.9);"],
      [368, "border-radius: 12px; transform: scale(1.001, 1.001);"],
      [384, "border-radius: 12px; transform: none;"],
      [400, "border-radius: 12px; transform: none; transform-origin: 50% 50%;"],
    ]);

    const [motion, ...rest] = buildSequence(scriptTake(ops, [click]), { parts })[0]!.motions;

    expect(rest).toEqual([]);
    expect(motion!.properties.map((p) => [p.property, p.from, p.to])).toEqual([
      ["border-radius", "11% / 29%", "12px"],
      ["transform", "scale(0.34, 0.31)", "none"],
    ]);
    expect([motion!.start, motion!.end, motion!.duration]).toEqual([320, 384, 64]);
  });
});

// Greptile's findings on the Sequence (#267).
describe("buildSequence: Greptile's cases", () => {
  const then = (e: Element, text: string): LabelParts => ({ ...parts(e), text });

  it("names an input and a motion as they were when they happened, not at the playhead", () => {
    // A button that reads "Show" when clicked and "Hide" by the time of the copy.
    const toggle = el("Hide");
    const click: InputEntry = {
      t: 100,
      kind: "click",
      target: toggle,
      pointer: { x: 1, y: 1 },
      parts: then(toggle, "Show"),
    };
    const anims = [rec(toggle, 100, { parts: then(toggle, "Show") })];

    const [group] = buildSequence(take(anims, [click]), { parts });

    expect(group!.input!.element.text).toBe("Show");
    expect(group!.motions[0]!.element.text).toBe("Show");
  });

  it("script-driven siblings that end together but last differently are not one stagger", () => {
    const [a, b] = [el("A", list), el("B", list)];
    const long: [number, string][] = [100, 200, 300, 400, 500].map((t, i) => [
      t,
      `opacity: ${[0.1, 0.5, 0.7, 0.9, 1][i]};`,
    ]);
    const short: [number, string][] = [
      [400, "opacity: 0.1;"],
      [450, "opacity: 0.5;"],
      [500, "opacity: 1;"],
    ];
    const ops = [...styleFrames(a, long), ...styleFrames(b, short)].sort((x, y) => x.t - y.t);

    const motions = buildSequence(scriptTake(ops), { parts }).flatMap((g) => g.motions);

    expect(motions.map((m) => [m.element.text, m.duration, m.stagger])).toEqual([
      ["A", 400, undefined],
      ["B", 100, undefined],
    ]);
  });

  it("a scoped take keeps a script-driven element that is off the page at the playhead", () => {
    // Recorded inside the scope; at 0ms, where the playhead rests, it isn't mounted yet.
    const scope = el("Panel");
    const child = el("Late child");
    const frames: [number, string][] = [
      [300, "opacity: 0.2;"],
      [320, "opacity: 0.6;"],
      [340, "opacity: 1;"],
    ];
    const inside = styleFrames(child, frames).map((op) => ({ ...op, inScope: true }));
    const outside = styleFrames(el("Elsewhere"), frames).map((op) => ({ ...op, inScope: false }));
    const scoped = { ...scriptTake([...inside, ...outside]), scope: [scope] };

    const motions = buildSequence(scoped, { parts }).flatMap((g) => g.motions);

    expect(motions.map((m) => m.element.text)).toEqual(["Late child"]);
  });
});

// Ronny's first paste of a slice 3 copy (Nov 10, 2026): one click on the search
// bar read as two inputs, a pointerdown and then a click, each with its motions.
describe("buildSequence: one press, one input", () => {
  it("what a click's release starts joins the group its press already has", () => {
    const press: InputEntry = {
      t: 100,
      kind: "pointerdown",
      target: undo,
      pointer: { x: 1, y: 1 },
    };
    const click: InputEntry = { t: 260, kind: "click", target: undo, pointer: { x: 1, y: 1 } };
    const anims = [rec(notice, 105), rec(badge, 400)]; // one starts at the press, one after the release

    const groups = buildSequence(take(anims, [press, click]), { parts });

    expect(groups.map((g) => [inputOf(g), g.at, g.motions.map((m) => m.element.text)])).toEqual([
      ["pointerdown Undo", 100, ["Notice", "Badge"]],
    ]);
  });

  it("a click whose press started nothing is still the click", () => {
    const press: InputEntry = {
      t: 100,
      kind: "pointerdown",
      target: undo,
      pointer: { x: 1, y: 1 },
    };
    const click: InputEntry = { t: 260, kind: "click", target: undo, pointer: { x: 1, y: 1 } };

    const groups = buildSequence(take([rec(badge, 262)], [press, click]), { parts });

    expect(groups.map(inputOf)).toEqual(["click Undo"]);
  });
  // Greptile on #267: a click the keyboard fires has no press of its own.
  it("Enter on a button just pressed with the pointer is an input of its own", () => {
    const press: InputEntry = {
      t: 100,
      kind: "pointerdown",
      target: undo,
      pointer: { x: 1, y: 1 },
    };
    const click: InputEntry = { t: 180, kind: "click", target: undo, pointer: { x: 1, y: 1 } };
    const byKey: InputEntry = { t: 700, kind: "click", target: undo };
    const anims = [rec(notice, 105), rec(badge, 702)];

    const groups = buildSequence(take(anims, [press, click, byKey]), { parts });

    expect(groups.map((g) => [inputOf(g), g.at])).toEqual([
      ["pointerdown Undo", 100],
      ["click Undo", 700],
    ]);
  });
});
