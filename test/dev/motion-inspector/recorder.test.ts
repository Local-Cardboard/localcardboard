import { describe, expect, it } from "vitest";
import {
  animActiveAt,
  currentTimeAt,
  jsMotionAt,
  markerTimes,
  startTimeOf,
  type AnimRecord,
  type Op,
  type Take,
} from "@/dev/motion-inspector/recorder";

const el = (name: string) => ({ name }) as unknown as Element;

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
    segments: [{ t: 100, ct: 0, rate: 1 }],
    ...over,
  };
}

function take(over: Partial<Take>): Take {
  return {
    id: 1,
    pageLoad: false,
    framesReal: [],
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

describe("markers and JS motion", () => {
  const styleOps = (target: Element, times: number[]): Op[] =>
    times.map((t) => ({
      t,
      type: "attr",
      el: target,
      name: "style",
      ns: null,
      old: null,
      next: null,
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
