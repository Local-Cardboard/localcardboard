import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { correctTransformList } from "@/dev/motion-inspector/density";
import { roundFontValue, trueFontKeyframes } from "@/dev/motion-inspector/fonts";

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

// ---- font properties (#268) ----

describe("roundFontValue", () => {
  it("rounds to two decimals and drops trailing zeros", () => {
    expect(roundFontValue("16.0001px")).toBe("16px");
    expect(roundFontValue("699.9921875")).toBe("699.99");
    expect(roundFontValue('"wght" 699.992')).toBe('"wght" 699.99');
    expect(roundFontValue('"XT01" 400.004, "opsz" 12.5')).toBe('"XT01" 400, "opsz" 12.5');
    expect(roundFontValue("20px")).toBe("20px");
    expect(roundFontValue("normal")).toBe("normal");
  });
});

describe("trueFontKeyframes", () => {
  /** A CSSTransition on `fontSize` whose computed style follows `currentTime` (20px → 16px over 400ms). */
  class FakeTransition {
    currentTime: number | null = 150;
    seeks: number[] = [];
    constructor(private readonly delay = 0) {}
    effect = {
      getComputedTiming: () => ({ endTime: this.delay + 400 }),
      getTiming: () => ({ delay: this.delay }),
      pseudoElement: null,
    };
    readSize(): string {
      this.seeks.push(this.currentTime ?? -1);
      // Before the delay ends the start value shows (a transition fills backwards).
      const active = Math.min(400, Math.max(0, (this.currentTime ?? 0) - this.delay));
      return `${(20 - (4 * active) / 400).toFixed(4)}px`;
    }
  }
  const reported = (): Keyframe[] => [
    { offset: 0, fontSize: "0px", computedOffset: 0 },
    { offset: 1, fontSize: "0px", computedOffset: 1 },
  ];

  beforeEach(() => {
    vi.stubGlobal("CSSTransition", FakeTransition);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubStyle(anim: FakeTransition) {
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: (name: string) => (name === "font-size" ? anim.readSize() : ""),
    }));
  }

  it("reads from and to by seeking to 0 and to the end, then puts the time back", () => {
    const anim = new FakeTransition();
    stubStyle(anim);
    const result = trueFontKeyframes(anim as unknown as Animation, {} as Element, reported());
    expect(result.map((kf) => kf.fontSize)).toEqual(["20px", "16px"]);
    expect(result[0]).toMatchObject({ offset: 0, computedOffset: 0 });
    expect(anim.seeks).toEqual([0, 400]);
    expect(anim.currentTime).toBe(150);
  });

  it("reads a negative delay's start at the delay, not at 0, where it is already partway (Greptile, #267)", () => {
    const anim = new FakeTransition(-200);
    stubStyle(anim);
    const result = trueFontKeyframes(anim as unknown as Animation, {} as Element, reported());
    expect(result.map((kf) => kf.fontSize)).toEqual(["20px", "16px"]);
    expect(anim.seeks).toEqual([-200, 200]);
  });

  it("reads a transition once", () => {
    const anim = new FakeTransition();
    stubStyle(anim);
    trueFontKeyframes(anim as unknown as Animation, {} as Element, reported());
    trueFontKeyframes(anim as unknown as Animation, {} as Element, reported());
    expect(anim.seeks).toEqual([0, 400]);
  });

  it("leaves other properties, other animations and an idle transition as they are", () => {
    const anim = new FakeTransition();
    stubStyle(anim);
    const opacity: Keyframe[] = [
      { offset: 0, opacity: "0" },
      { offset: 1, opacity: "1" },
    ];
    expect(trueFontKeyframes(anim as unknown as Animation, {} as Element, opacity)).toBe(opacity);
    const plain = reported();
    expect(trueFontKeyframes({} as Animation, {} as Element, plain)).toBe(plain);
    const idle = new FakeTransition();
    idle.currentTime = null;
    expect(trueFontKeyframes(idle as unknown as Animation, {} as Element, plain)).toBe(plain);
  });

  it("keeps the reported keyframes where the browser gives no value", () => {
    const anim = new FakeTransition();
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    const plain = reported();
    expect(trueFontKeyframes(anim as unknown as Animation, {} as Element, plain)).toBe(plain);
    expect(anim.currentTime).toBe(150);
  });

  it("puts the time back when reading throws", () => {
    const anim = new FakeTransition();
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: () => {
        throw new Error("no style");
      },
    }));
    const plain = reported();
    expect(trueFontKeyframes(anim as unknown as Animation, {} as Element, plain)).toBe(plain);
    expect(anim.currentTime).toBe(150);
  });
});
