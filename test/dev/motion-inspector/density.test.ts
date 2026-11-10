import { describe, expect, it } from "vitest";
import { correctTransformList } from "@/dev/motion-inspector/density";

describe("correctTransformList", () => {
  it("divides lengths only: percentages, scale factors and angles stay", () => {
    expect(correctTransformList("translate(8px, 10%) scale(0.5)", 2)).toBe(
      "translate(4px, 10%) scale(0.5)",
    );
    expect(correctTransformList("translateY(-8px) rotate(10deg)", 2)).toBe(
      "translateY(-4px) rotate(10deg)",
    );
    expect(correctTransformList("translate3d(20px, 40px, 60px) perspective(200px)", 2)).toBe(
      "translate3d(10px, 20px, 30px) perspective(100px)",
    );
    expect(correctTransformList("translateX(calc(10% + 16px))", 2)).toBe(
      "translateX(calc(10% + 8px))",
    );
  });

  it("divides a matrix's translation, not its scale and skew", () => {
    expect(correctTransformList("matrix(1, 0, 0, 1, 60, 80)", 2)).toBe(
      "matrix(1, 0, 0, 1, 30, 40)",
    );
    expect(
      correctTransformList("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 60, 80, 20, 1)", 2),
    ).toBe("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 30, 40, 10, 1)");
  });

  it("keeps a value interrupted mid-way readable (no float noise)", () => {
    expect(correctTransformList("translateX(56.6654px)", 2)).toBe("translateX(28.3327px)");
    expect(correctTransformList("translateY(-8px)", 3)).toBe("translateY(-2.6667px)");
  });

  it("changes nothing at factor 1, or where there is no length", () => {
    expect(correctTransformList("translate(8px, 10%) scale(0.5)", 1)).toBe(
      "translate(8px, 10%) scale(0.5)",
    );
    expect(correctTransformList("none", 2)).toBe("none");
    expect(correctTransformList("scale(0.98) rotate(45deg)", 2)).toBe("scale(0.98) rotate(45deg)");
  });
});
