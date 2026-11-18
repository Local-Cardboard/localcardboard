import { describe, expect, it } from "vitest";
import { parseCopy } from "../src/tools/motion-copy";

// motion:copy (src/tools/motion-copy.ts) prints the inspector's copy of a
// scripted take; a wrong option should say so, not print the wrong take's copy.
describe("motion:copy's command line", () => {
  it("reads steps and options", () => {
    expect(
      parseCopy([
        "/motion-test",
        "click:input",
        "type:b",
        "press:Enter",
        "wait:600",
        "--at=900",
        "--filter=all",
        "--reduced-motion",
        "--engine=webkit",
        "--detail=detailed",
        "--trim=200-900",
        "--settle=400",
        "--density=1",
      ]),
    ).toEqual({
      path: "/motion-test",
      steps: [
        { kind: "click", value: "input" },
        { kind: "type", value: "b" },
        { kind: "press", value: "Enter" },
        { kind: "wait", value: "600" },
      ],
      at: 900,
      filter: "all",
      reducedMotion: true,
      engine: "webkit",
      detail: "detailed",
      trim: { in: 200, out: 900 },
      settle: 400,
      density: 1,
    });
  });

  it("leaves the page's own choices when not asked", () => {
    expect(parseCopy(["/motion-test"])).toEqual({
      path: "/motion-test",
      steps: [],
      at: null,
      filter: null,
      reducedMotion: false,
      engine: "chromium",
      detail: null,
      trim: null,
      settle: null,
      density: 2,
    });
  });

  it("says what's wrong instead of guessing", () => {
    expect(parseCopy([])).toContain("page's path");
    expect(parseCopy(["/p", "--filter=loops"])).toContain("--filter=loops");
    expect(parseCopy(["/p", "--engine=firefox"])).toContain("--engine=firefox");
    expect(parseCopy(["/p", "--detail=full"])).toContain("--detail=full");
    expect(parseCopy(["/p", "--trim=200"])).toContain("--trim");
    expect(parseCopy(["/p", "--trim=900-200"])).toContain("--trim");
    expect(parseCopy(["/p", "--trim=0-500", "--density=3"])).toMatchObject({
      trim: { in: 0, out: 500 },
      density: 3,
    });
    expect(parseCopy(["/p", "--density=4"])).toContain("--density=4");
    expect(parseCopy(["/p", "--at=soon"])).toContain("--at=soon");
    expect(parseCopy(["/p", "--reduced-motion=yes"])).toContain("--reduced-motion=yes");
    expect(parseCopy(["/p", "tap:input"])).toContain("Not a step");
  });
});
