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
