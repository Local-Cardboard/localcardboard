import { describe, expect, it } from "vitest";
import {
  barPlacement,
  chromeLiftSample,
  MAX_CHROME_LIFT,
  settledLift,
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

describe("settledLift", () => {
  it("follows each sample it can trust, down as well as up", () => {
    // Ronny's iPhone, Nov 10, 2026: a lift of 93 was kept while the sample was 0,
    // and the bar floated mid-screen.
    expect(settledLift(93, 0)).toBe(0);
    expect(settledLift(0, 93)).toBe(93);
  });
  it("keeps the lift when a sample can't be trusted", () => {
    expect(settledLift(93, null)).toBe(93);
  });
});

describe("barPlacement", () => {
  const layout = { width: 1200, height: 900 };
  // Pinch-zoomed 3× and panned: a 400×300 piece of the 1200×900 layout is on screen.
  const zoomed = { left: 100, top: 67, width: 400, height: 300, scale: 3 };

  it("leaves the bar where CSS anchors it when nothing is zoomed", () => {
    const whole = { left: 0, top: 0, width: 1200, height: 900, scale: 1 };
    expect(barPlacement(layout, whole, "bottom")).toEqual({ x: 0, y: 0, scale: 1 });
    expect(barPlacement(layout, whole, "top")).toEqual({ x: 0, y: 0, scale: 1 });
  });
  it("bottom slot: centred in the visible area, 16 on-screen px above its bottom, at 1/3 size", () => {
    const p = barPlacement(layout, zoomed, "bottom");
    // Anchored at x 600, bottom 884. Wanted: x 300 (100 + 400/2), bottom 361.67 (367 − 16/3).
    expect(p.x).toBeCloseTo(-300, 5);
    expect(p.y).toBeCloseTo(361.6667 - 884, 3);
    expect(p.scale).toBeCloseTo(1 / 3, 5);
  });
  it("a phone's safe area moves the anchor, not the 16 on-screen px under zoom", () => {
    // Anchored at bottom 850 (16 + a 34px safe area). Wanted: bottom 361.67, as above.
    const p = barPlacement(layout, zoomed, "bottom", 16, 50);
    expect(p.y).toBeCloseTo(361.6667 - 850, 3);
  });
  it("top slot: 16 on-screen px below the visible area's top", () => {
    const p = barPlacement(layout, zoomed, "top");
    // Anchored at top 16. Wanted: top 72.33 (67 + 16/3).
    expect(p.x).toBeCloseTo(-300, 5);
    expect(p.y).toBeCloseTo(72.3333 - 16, 3);
    expect(p.scale).toBeCloseTo(1 / 3, 5);
  });
});
