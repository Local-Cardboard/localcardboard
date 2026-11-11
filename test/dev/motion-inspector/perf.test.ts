import { describe, expect, it } from "vitest";
import {
  costLabel,
  droppedClusters,
  estimateRefreshHz,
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
