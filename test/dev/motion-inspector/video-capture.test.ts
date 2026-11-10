import { afterEach, describe, expect, it, vi } from "vitest";

// video.ts keeps the page's real timers (realtime.ts), read from `window` on import.
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  g.requestAnimationFrame ??= () => 0;
  g.cancelAnimationFrame ??= () => {};
  g.window ??= globalThis;
});

import { VideoCapture } from "@/dev/motion-inspector/video";

afterEach(() => vi.unstubAllGlobals());

describe("VideoCapture.start", () => {
  it("stops sharing the tab when the recorder can't start", async () => {
    const stop = vi.fn();
    const track = { stop, addEventListener: () => {} };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: async () => stream } });
    vi.stubGlobal(
      "MediaRecorder",
      class {
        static isTypeSupported = () => true;
        constructor() {
          throw new Error("no encoder");
        }
      },
    );
    await expect(VideoCapture.start()).rejects.toThrow("no encoder");
    expect(stop).toHaveBeenCalled();
  });
});
