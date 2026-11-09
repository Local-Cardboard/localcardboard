import { describe, expect, it } from "vitest";
import {
  chromeLiftSample,
  MAX_CHROME_LIFT,
  stickyLift,
} from "@/dev/motion-inspector/panel/viewport";

describe("chromeLiftSample", () => {
  it("is 0 when the visible area reaches the fixed layout's bottom", () => {
    expect(chromeLiftSample(760, { height: 760, scale: 1 }, false)).toBe(0);
  });
  it("measures the part of the fixed layout under Safari's toolbar", () => {
    // iOS 26: fixed layout runs to the screen bottom, the visible area stops 90px above.
    expect(chromeLiftSample(852, { height: 762, scale: 1 }, false)).toBe(90);
  });
  it("drops samples it can't trust: zoom, typing, negative, implausibly large", () => {
    expect(chromeLiftSample(852, { height: 300, scale: 2 }, false)).toBeNull();
    expect(chromeLiftSample(852, { height: 500, scale: 1 }, true)).toBeNull();
    expect(chromeLiftSample(700, { height: 760, scale: 1 }, false)).toBeNull();
    expect(
      chromeLiftSample(852, { height: 852 - MAX_CHROME_LIFT - 1, scale: 1 }, false),
    ).toBeNull();
  });
  it("is 0 without visualViewport", () => {
    expect(chromeLiftSample(852, null, false)).toBe(0);
  });
});

describe("stickyLift", () => {
  it("only grows, so the bar stays put while the toolbar collapses", () => {
    let lift = 0;
    for (const sample of [90, 40, null, 0, 95]) lift = stickyLift(lift, sample);
    expect(lift).toBe(95);
  });
});
