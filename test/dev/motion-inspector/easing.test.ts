import { describe, expect, it } from "vitest";
import { parseEasing } from "@/dev/motion-inspector/easing";

describe("parseEasing", () => {
  it("matches Lapse's example: cubic-bezier(0.7, 0, 0.84, 0) is ~9% done at 328/500ms", () => {
    expect(parseEasing("cubic-bezier(0.7, 0, 0.84, 0)")(328 / 500)).toBeCloseTo(0.09, 2);
  });

  it("handles keywords and endpoints", () => {
    for (const name of ["linear", "ease", "ease-in", "ease-out", "ease-in-out"]) {
      const f = parseEasing(name);
      expect(f(0)).toBeCloseTo(0, 5);
      expect(f(1)).toBeCloseTo(1, 5);
    }
    expect(parseEasing("ease-out")(0.5)).toBeGreaterThan(0.5);
    expect(parseEasing("ease-in")(0.5)).toBeLessThan(0.5);
  });

  it("handles steps()", () => {
    expect(parseEasing("steps(4)")(0.3)).toBe(0.25);
    expect(parseEasing("steps(4, jump-start)")(0.3)).toBe(0.5);
    expect(parseEasing("step-end")(0.99)).toBe(0);
    expect(parseEasing("step-start")(0.01)).toBe(1);
  });

  it("steps() jumps at the start and on each boundary, as CSS does", () => {
    expect(parseEasing("step-start")(0)).toBe(1);
    expect(parseEasing("steps(4, jump-start)")(0)).toBe(0.25);
    expect(parseEasing("steps(4, jump-start)")(0.25)).toBe(0.5);
    expect(parseEasing("steps(4)")(0.25)).toBe(0.25);
    expect(parseEasing("steps(4, jump-both)")(0)).toBe(0.2);
    expect(parseEasing("steps(4, jump-both)")(0.5)).toBe(0.6);
    expect(parseEasing("steps(5, jump-none)")(0.2)).toBe(0.25);
    expect(parseEasing("steps(5, jump-none)")(0)).toBe(0);
  });

  it("handles linear() with and without stops", () => {
    expect(parseEasing("linear(0, 1)")(0.25)).toBeCloseTo(0.25);
    expect(parseEasing("linear(0, 0.5 80%, 1)")(0.4)).toBeCloseTo(0.25);
    expect(parseEasing("linear(0, 0.25, 1)")(0.75)).toBeCloseTo(0.625);
  });

  it("falls back to linear for unknown syntax", () => {
    expect(parseEasing("spring(1, 2)")(0.3)).toBe(0.3);
  });
});
