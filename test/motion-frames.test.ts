import { describe, expect, it } from "vitest";
import { parseStep } from "../src/tools/browser";
import { parseFrames } from "../src/tools/motion-frames";

// motion:frames (src/tools/motion-frames.ts) is the agent's one tool for still
// frames of an animation; a wrong option should say so, not draw the wrong thing.
describe("motion:frames' command line", () => {
  it("reads steps and options", () => {
    const o = parseFrames([
      "/preview",
      "click:input",
      "type:sol ring",
      "press:Enter",
      "--at=0,80,160",
      "--selector=form [data-state]",
      "--scale=4",
      "--engine=webkit",
      "--reduced-motion",
      "--own-clock",
      "--density=3",
      "--width=375",
      "--out=/tmp/x.png",
    ]);
    expect(o).toMatchObject({
      path: "/preview",
      steps: [
        { kind: "click", value: "input" },
        { kind: "type", value: "sol ring" },
        { kind: "press", value: "Enter" },
      ],
      at: [0, 80, 160],
      selector: "form [data-state]",
      scale: 4,
      engine: "webkit",
      reducedMotion: true,
      ownClock: true,
      density: 3,
      width: 375,
      out: "/tmp/x.png",
    });
  });

  it("has defaults for everything but the page", () => {
    expect(parseFrames(["/preview"])).toMatchObject({
      steps: [],
      at: [0, 100, 200, 300],
      selector: null,
      engine: "chromium",
      reducedMotion: false,
      density: 2,
    });
  });

  it("says what's wrong instead of guessing", () => {
    expect(parseFrames([])).toContain("page's path");
    expect(parseFrames(["/p", "--at=0,x"])).toContain("--at");
    expect(parseFrames(["/p", "--at=0,,200"])).toContain("--at");
    expect(parseFrames(["/p", "--at="])).toContain("--at");
    expect(parseFrames(["/p", "--engine=firefox"])).toContain("--engine=firefox");
    expect(parseFrames(["/p", "--out=x.jpg"])).toContain("--out");
    expect(parseFrames(["/p", "tap:input"])).toContain("Not a step");
  });

  it("takes motion:copy's steps", () => {
    expect(parseStep("wait:400")).toEqual({ kind: "wait", value: "400" });
    expect(parseStep("hover:a:b")).toEqual({ kind: "hover", value: "a:b" });
    expect(parseStep("--at=1")).toBeNull();
    expect(parseStep("wait:4oo")).toBeNull();
  });
});
