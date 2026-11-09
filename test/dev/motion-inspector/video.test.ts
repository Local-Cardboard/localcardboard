import { describe, expect, it } from "vitest";
import { realToRecording, recordingToReal } from "@/dev/motion-inspector/perf";

describe("recordingToReal", () => {
  // A take recorded at 0.5×: 10ms of animation time per 20ms of real time.
  const frames = [0, 10, 20, 30];
  const real = [1000, 1020, 1040, 1060];

  it("maps take time onto real time through the recorded frames", () => {
    expect(recordingToReal(real, frames, 0)).toBe(1000);
    expect(recordingToReal(real, frames, 15)).toBe(1030);
    expect(recordingToReal(real, frames, 30)).toBe(1060);
  });
  it("is the inverse of realToRecording", () => {
    for (const t of [0, 3, 12.5, 29])
      expect(realToRecording(real, frames, recordingToReal(real, frames, t))).toBeCloseTo(t);
  });
  it("extrapolates at 1:1 outside the frames, and passes through with none", () => {
    expect(recordingToReal(real, frames, -5)).toBe(995);
    expect(recordingToReal(real, frames, 40)).toBe(1070);
    expect(recordingToReal([], [], 42)).toBe(42);
  });
});
