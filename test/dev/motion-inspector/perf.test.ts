import { describe, expect, it } from "vitest";
import {
  costLabel,
  droppedClusters,
  estimateRefreshHz,
  FrozenSpans,
  longFramesToKeep,
  propertyCost,
  realToRecording,
} from "@/dev/motion-inspector/perf";

describe("propertyCost", () => {
  it("classifies what animating a property costs", () => {
    expect(propertyCost("transform")).toBe("composite");
    expect(propertyCost("opacity")).toBe("composite");
    expect(propertyCost("box-shadow")).toBe("paint");
    expect(propertyCost("background-color")).toBe("paint");
    expect(propertyCost("height")).toBe("layout");
    expect(propertyCost("margin-top")).toBe("layout");
    expect(propertyCost("--progress")).toBe("custom");
    expect(costLabel("transform", true)).toBe("composite, JS-driven on the main thread");
  });
});

const frames = (hz: number, n: number, start = 0) =>
  Array.from({ length: n }, (_, i) => start + (i * 1000) / hz);

describe("refresh rate and dropped frames", () => {
  it("snaps the median frame interval to a common rate", () => {
    expect(estimateRefreshHz(frames(120, 60))).toBe(120);
    expect(estimateRefreshHz(frames(59.94, 60))).toBe(60);
    expect(estimateRefreshHz([0, 16])).toBe(null);
  });

  it("finds clusters of dropped frames, ignoring single drops and pauses", () => {
    const f = frames(60, 60);
    // One dropped frame at ~33ms (on its own: ignored), a jank of 4 frames at ~667ms, then a 2s pause.
    const janky = [
      ...f.slice(0, 2),
      ...f.slice(3, 40),
      f[40]! + 66.7,
      ...f.slice(41).map((x) => x + 66.7),
    ];
    const withPause = [...janky, janky[janky.length - 1]! + 2000];
    expect(droppedClusters(withPause, 60, (r) => r)).toEqual([{ at: 650, frames: 4, span: 83 }]);
  });

  it("maps real time to recording time through frame pairs (slowed take)", () => {
    const real = [1000, 1100, 1200];
    const rec = [0, 25, 50]; // recorded at 0.25×
    expect(realToRecording(real, rec, 1150)).toBe(37.5);
    expect(realToRecording(real, rec, 900)).toBe(-100); // before the take: 1:1
  });
});

// ---- a freeze in a take (#270) ----

describe("a freeze in a take is not a dropped-frame cluster", () => {
  // 60Hz frames; a freeze of 700ms after the 21st (the recorder keeps no frames while frozen), then frames again.
  const before = frames(60, 21);
  const freezeFrom = before[20]! + 4; // seen frozen a few ms after the last frame
  const freezeTo = before[20]! + 700;
  const real = [...before, ...frames(60, 21, freezeTo)];
  const spans = [{ from: freezeFrom, to: freezeTo }];

  it("counts the gap as dropped frames when the freeze isn't told (the bug)", () => {
    expect(droppedClusters(real, 60, (r) => r)).toEqual([{ at: 333, frames: 41, span: 700 }]);
  });

  it("leaves a frozen span out of the count", () => {
    expect(droppedClusters(real, 60, (r) => r, spans)).toEqual([]);
  });

  it("still finds real jank on either side of the freeze, at the right time", () => {
    // 4 dropped frames just after the freeze ends.
    const janky = [...before, ...frames(60, 5, freezeTo), freezeTo + 150];
    const found = droppedClusters(janky, 60, (r) => r, spans);
    expect(found.map((c) => c.frames)).toEqual([4]);
  });

  it("jank before a freeze and jank after it are two clusters, not one", () => {
    // 4 dropped frames, then a freeze of 5s, then 4 more 100ms of live time later.
    const a = [...frames(60, 3), 33.3 + 16.67 * 5, 33.3 + 16.67 * 5 + 16.67];
    const end = a[a.length - 1]!;
    const resume = end + 5000;
    const b = [resume, resume + 16.67, resume + 16.67 * 6, resume + 16.67 * 7];
    const found = droppedClusters([...a, ...b], 60, (r) => r, [{ from: end + 4, to: resume }]);
    expect(found.map((c) => c.frames)).toEqual([4, 4]);
  });

  it("two spans, and a take whose first frames are frozen", () => {
    const f = frames(60, 6);
    const series = [...f, f[5]! + 500, f[5]! + 516.67, f[5]! + 1100, f[5]! + 1116.67];
    const two = [
      { from: f[5]! + 3, to: f[5]! + 500 },
      { from: f[5]! + 520, to: f[5]! + 1100 },
    ];
    expect(droppedClusters(series, 60, (r) => r, two)).toEqual([]);
  });
});

describe("realToRecording across steps of a frozen page", () => {
  // Two live frames, then three steps of a frozen page: each step is a frame, and a frozen span runs up to it.
  const real = [0, 16, 300, 900, 1500];
  const rec = [0, 16, 32, 48, 64];
  const spans = [
    { from: 30, to: 300 },
    { from: 300, to: 900 },
    { from: 900, to: 1500 },
  ];

  it("puts each step at its own frame", () => {
    expect([300, 900, 1500].map((r) => realToRecording(real, rec, r, spans))).toEqual([32, 48, 64]);
  });

  it("puts a moment between two steps at the step before it", () => {
    expect(realToRecording(real, rec, 600, spans)).toBe(32);
    expect(realToRecording(real, rec, 1200, spans)).toBe(48);
  });

  it("goes on after the last step", () => {
    expect(realToRecording(real, rec, 1600, spans)).toBe(164);
  });

  it("puts a moment before the first step at the last frame before the freeze", () => {
    expect(realToRecording(real, rec, 100, spans)).toBe(16);
  });

  it("maps the spans the recorder keeps: a freeze no frame was kept at, two steps, an unfreeze", () => {
    const kept = new FrozenSpans();
    kept.note(false, 0, true);
    kept.note(false, 16, true);
    kept.note(true, 32, false);
    kept.note(true, 300, true); // →
    kept.note(true, 900, true); // →
    kept.note(false, 1500, true);
    const frames = [0, 16, 300, 900, 1500];
    const recorded = [0, 16, 32, 48, 64];
    const at = (r: number) => realToRecording(frames, recorded, r, kept.spans);
    expect([100, 300, 600, 900, 1200, 1500, 1600].map(at)).toEqual([16, 32, 32, 48, 48, 64, 164]);
  });
});

describe("realToRecording across a freeze", () => {
  // Frames 100ms apart in real time and in the recording, then a freeze of 590ms that moved the recording by 16ms.
  const real = [1000, 1100, 1200, 1800];
  const rec = [0, 100, 200, 216];
  const spans = [{ from: 1210, to: 1800 }];

  it("spreads the frozen 590ms over 16ms of the recording when it isn't told", () => {
    expect(realToRecording(real, rec, 1300)).toBeCloseTo(200 + (100 / 600) * 16, 5);
  });

  it("puts every moment inside a frozen span at the same moment of the recording", () => {
    expect(realToRecording(real, rec, 1300, spans)).toBe(realToRecording(real, rec, 1700, spans));
  });

  it("goes on after the span as if it had not happened", () => {
    expect(realToRecording(real, rec, 1900, spans)).toBe(316);
    expect(realToRecording(real, rec, 1100, spans)).toBe(100);
  });
});

describe("longFramesToKeep", () => {
  const frames = [10, 50_000, 130_000, 250_000].map((startTime) => ({
    startTime,
    duration: 80,
    blocking: 30,
    script: null,
  }));
  const starts = (now: number, takeStart?: number) =>
    longFramesToKeep(frames, now, takeStart).map((f) => f.startTime);

  it("keeps the last two real minutes when there is no take", () => {
    expect(starts(260_000)).toEqual([250_000]);
  });

  it("keeps everything since a take began, however long ago in real time", () => {
    // A take at 0.1× can run twenty real minutes inside its two-minute limit.
    expect(starts(260_000, 40_000)).toEqual([50_000, 130_000, 250_000]);
  });

  it("keeps a long frame still under way when the take began", () => {
    expect(longFramesToKeep(frames, 260_000, 50)).toHaveLength(4);
  });
});

describe("FrozenSpans", () => {
  it("keeps one span from the first frame that saw the page frozen to the first after it", () => {
    const f = new FrozenSpans();
    f.note(false, 0, true);
    f.note(true, 20, false);
    f.note(true, 36, false);
    f.note(false, 740, true);
    f.note(false, 756, true);
    expect(f.spans).toEqual([{ from: 20, to: 740 }]);
  });

  it("a frame pushed while frozen (a step) ends one span and starts the next", () => {
    const f = new FrozenSpans();
    f.note(true, 20, false);
    f.note(true, 300, true); // →
    f.note(true, 316, false);
    f.note(true, 900, true); // →
    f.note(false, 1200, true);
    expect(f.spans).toEqual([
      { from: 20, to: 300 },
      { from: 300, to: 900 },
      { from: 900, to: 1200 },
    ]);
  });

  it("closes the span at the stop of a take that stopped frozen, and never twice", () => {
    const f = new FrozenSpans();
    f.note(true, 20, false);
    f.end(500);
    f.end(600);
    expect(f.spans).toEqual([{ from: 20, to: 500 }]);
  });

  it("a stepped frame stays near where its step put it, not at the start of the freeze", () => {
    // Frames: 0, 16, then a freeze from 30 with a step at 300 (recording +16) and one at 900 (+16).
    const real = [0, 16, 300, 900];
    const rec = [0, 16, 32, 48];
    const spans = [
      { from: 30, to: 300 },
      { from: 300, to: 900 },
    ];
    // Within one step of the frame it follows (before: every step mapped to the freeze's start, 16).
    const second = realToRecording(real, rec, 899, spans);
    expect(second).toBeGreaterThanOrEqual(32);
    expect(second).toBeLessThanOrEqual(48);
  });
});
