import { describe, expect, it } from "vitest";
import {
  animActiveAt,
  currentTimeAt,
  startAtFirstPaint,
  jsMotionAt,
  markerTimes,
  markHolds,
  shownAt,
  startTimeOf,
  type AnimRecord,
  type Op,
  type Take,
} from "@/dev/motion-inspector/recorder";

const el = (name: string, isConnected = true) => ({ name, isConnected }) as unknown as Element;

function rec(over: Partial<AnimRecord>): AnimRecord {
  return {
    seq: 0,
    anim: {} as Animation,
    target: el("target"),
    pseudo: null,
    kind: "css-transition",
    name: "opacity",
    keyframes: [],
    timing: { duration: 500, iterations: 1, fill: "backwards" },
    bornAt: 100,
    finishedAt: null,
    endedAt: null,
    heldUntil: null,
    segments: [{ t: 100, ct: 0, rate: 1 }],
    rule: null,
    ...over,
  };
}

function take(over: Partial<Take>): Take {
  return {
    id: 1,
    pageLoad: false,
    framesReal: [],
    frozenSpans: [],
    speeds: [],
    startedAt: 0,
    triggers: { inputs: [], changes: [] },
    scope: [],
    duration: 2000,
    ops: [],
    anims: [],
    frames: [0],
    interactions: [],
    truncated: false,
    ...over,
  };
}

describe("currentTimeAt", () => {
  it("follows the animation's clock, including a pause and a slow-down", () => {
    const r = rec({
      segments: [
        { t: 100, ct: 0, rate: 1 },
        { t: 300, ct: 200, rate: 0 }, // paused by the app
        { t: 500, ct: 200, rate: 0.5 },
      ],
    });
    expect(currentTimeAt(r, 200)).toBe(100);
    expect(currentTimeAt(r, 400)).toBe(200);
    expect(currentTimeAt(r, 700)).toBe(300);
  });

  it("extrapolates backwards for animations already running at the start", () => {
    const r = rec({ bornAt: -Infinity, segments: [{ t: 0, ct: 900, rate: 1 }] });
    expect(currentTimeAt(r, 50)).toBe(950);
    expect(startTimeOf(r)).toBe(-900);
  });
});

describe("startAtFirstPaint", () => {
  // A page-load intro whose clock began 2ms after first paint (its first sample: 17ms in at 19ms).
  const intro = () =>
    rec({
      kind: "css-animation",
      bornAt: 2,
      timing: { duration: 700, iterations: 1, fill: "none" },
      segments: [{ t: 19, ct: 17, rate: 1 }],
    });

  it("starts it at 0ms on its first keyframe, with or without backwards fill", () => {
    const r = intro();
    startAtFirstPaint(r);
    expect(r.bornAt).toBe(0);
    expect(animActiveAt(r, 0)).toBe(true);
    expect(currentTimeAt(r, 0)).toBe(0);
    expect(currentTimeAt(r, 19)).toBe(17);
  });

  it("runs from its real start, not from a first sample taken late (found when the engine started)", () => {
    // Began 5ms after first paint; the engine booted 300ms after it and read it 295ms in.
    const r = rec({ kind: "css-animation", bornAt: 5, segments: [{ t: 300, ct: 295, rate: 1 }] });
    startAtFirstPaint(r);
    expect(currentTimeAt(r, 0)).toBe(0);
    expect(currentTimeAt(r, 100)).toBe(95);
    expect(currentTimeAt(r, 300)).toBe(295);
    expect(startTimeOf(r)).toBe(5);
  });

  it("leaves an animation that started a frame or more after first paint as it was", () => {
    const r = rec({ bornAt: 40, segments: [{ t: 40, ct: 0, rate: 1 }] });
    startAtFirstPaint(r);
    expect(r.bornAt).toBe(40);
    expect(r.segments).toEqual([{ t: 40, ct: 0, rate: 1 }]);
  });
});

describe("animActiveAt", () => {
  it("covers birth until cancel", () => {
    const r = rec({ endedAt: 400 });
    expect(animActiveAt(r, 50)).toBe(false);
    expect(animActiveAt(r, 100)).toBe(true);
    expect(animActiveAt(r, 399)).toBe(true);
    expect(animActiveAt(r, 400)).toBe(false);
  });

  it("keeps a finished animation for 1s (shown @ done), forever if it fills forwards", () => {
    expect(animActiveAt(rec({ finishedAt: 600 }), 1500)).toBe(true);
    expect(animActiveAt(rec({ finishedAt: 600 }), 1700)).toBe(false);
    expect(
      animActiveAt(rec({ finishedAt: 600, timing: { duration: 500, fill: "forwards" } }), 1700),
    ).toBe(true);
  });
});

describe("held end values", () => {
  // A hover lift: a transition on `transform`, born at 100, finished at 250.
  const card = el("card");
  const lift = (over: Partial<AnimRecord> = {}) =>
    rec({ target: card, name: "transform", bornAt: 100, finishedAt: 250, ...over });
  const shown = (anims: AnimRecord[], t: number) => {
    markHolds(anims);
    return shownAt(take({ anims }), t).map((s) => [s.rec.seq, s.held]);
  };

  it("a finished transition holds its end value until the take ends", () => {
    expect(shown([lift()], 200)).toEqual([[0, true]]);
    expect(shown([lift()], 500)).toEqual([[0, true]]);
    expect(shown([lift()], 2000)).toEqual([[0, true]]); // long past the 1s it stays listed
  });

  it("…or until the next transition on the same element and property starts", () => {
    const drop = lift({
      seq: 1,
      bornAt: 600,
      finishedAt: 750,
      segments: [{ t: 600, ct: 0, rate: 1 }],
    });
    expect(shown([lift(), drop], 599)).toEqual([[0, true]]);
    // The lift stays for its second of "@ done", but no longer holds; the drop takes over.
    expect(shown([lift(), drop], 600)).toEqual([
      [0, false],
      [1, true],
    ]);
    expect(shown([lift(), drop], 1900)).toEqual([[1, true]]);
  });

  it("a transition on another property, or on another element, ends no hold", () => {
    const shadow = lift({ seq: 1, name: "box-shadow", bornAt: 600, finishedAt: null });
    const other = lift({ seq: 2, target: el("other"), bornAt: 600, finishedAt: null });
    expect(shown([lift(), shadow, other], 1900)).toEqual([
      [0, true],
      [1, false],
      [2, false],
    ]);
  });

  it("…or until the element leaves the page", () => {
    const gone = el("gone", false);
    expect(shown([lift({ target: gone })], 500)).toEqual([]);
  });

  it("a cancelled transition, a CSS animation and a script animation hold nothing", () => {
    expect(shown([lift({ finishedAt: null, endedAt: 180 })], 500)).toEqual([]);
    expect(shown([lift({ kind: "css-animation" })], 2000)).toEqual([]);
    expect(shown([lift({ kind: "waapi" })], 500)).toEqual([[0, false]]);
  });
});

describe("markers and JS motion", () => {
  // A script moving `target` 1px a frame, as the recorder logs it.
  const styleOps = (target: Element, times: number[]): Op[] =>
    times.map((t, i) => ({
      t,
      type: "attr",
      el: target,
      name: "style",
      ns: null,
      old: i ? `transform: translateX(${i - 1}px);` : null,
      next: `transform: translateX(${i}px);`,
      styleProps: ["transform"],
    }));

  it("marks where finite animations and JS bursts start, merging close ones", () => {
    const box = el("box");
    const t = take({
      anims: [
        rec({ bornAt: 100 }),
        rec({ seq: 1, bornAt: 110 }), // merged with 100
        rec({ seq: 2, bornAt: 900, timing: { iterations: Infinity } }), // loops aren't markers
        rec({ seq: 3, bornAt: -Infinity }), // was already running
      ],
      ops: styleOps(box, [1200, 1216, 1232, 1248]),
    });
    expect(markerTimes(t, 40)).toEqual([100, 1200]);
  });

  it("finds JS-driven motion at a time from inline style bursts", () => {
    const box = el("box");
    const t = take({
      ops: [...styleOps(box, [1000, 1016, 1032, 1048]), ...styleOps(el("once"), [500])],
    });
    expect(jsMotionAt(t, 1020)).toEqual([
      { el: box, props: [{ property: "transform", startedAt: 1000 }] },
    ]);
    expect(jsMotionAt(t, 1300)).toEqual([
      { el: box, props: [{ property: "transform", startedAt: 1000 }] },
    ]);
    expect(jsMotionAt(t, 1400)).toEqual([]);
    expect(jsMotionAt(t, 500)).toEqual([]);
  });
});
