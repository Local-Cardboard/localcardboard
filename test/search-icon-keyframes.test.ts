import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  RUNS,
  RUN_MS,
  STYLESHEET,
  SWAPS,
  SWAP_AT,
  keyframes,
  withBlock,
} from "../src/tools/search-icon-keyframes";

// The search icon's twelve shuffle animations keep the grey swap hidden only
// while every one changes at the same written percentage on one clock (Nov 11,
// 2026), and a card's grey fades in step with its movement only on the same
// keyframes (Nov 13). A script writes them, so a hand edit to one block shows
// up here.
describe("the search icon's shuffle keyframes", () => {
  const css = readFileSync(STYLESHEET, "utf8");
  const block = (name: string) => {
    const from = css.slice(css.indexOf(`@keyframes ${name} {`));
    return from.slice(0, from.indexOf("\n}"));
  };

  it("are what src/tools/search-icon-keyframes.ts writes", () => {
    expect(withBlock(css, keyframes())).toBe(css);
  });

  it("swap places right after a held pose, on the keyframes the greys step on", () => {
    for (const card of ["L", "C", "R"]) {
      // The keyframe after each step-end hold: where the element jumps.
      const afterHolds = [
        ...block(`cycle${card}`).matchAll(/step-end;\n {2}\}\n {2}([\d.]+%)/g),
      ].map((m) => m[1]);
      expect(afterHolds).toEqual(SWAPS);
      // Each grey changes on its card's own keyframes: the swap, and the fade
      // landing as the card does.
      const moves = [...block(`cycle${card}`).matchAll(/([\d.]+%)/g)].map((m) => m[1]);
      for (const face of [0, 1, 2]) {
        const stops = [...block(`cycleFace${card}${face}`).matchAll(/([\d.]+%)/g)].map((m) => m[1]);
        expect(stops).toEqual(moves);
      }
    }
  });

  it("run on one clock as long as RUNS runs, which SearchIcon.tsx snaps to", () => {
    const durations = [...css.matchAll(/animation: cycle\w+ (\d+)ms/g)].map((m) => Number(m[1]));
    expect(durations).toHaveLength(12);
    expect(new Set(durations)).toEqual(new Set([RUNS * RUN_MS]));
    const icon = readFileSync("src/components/search-icon/SearchIcon.tsx", "utf8");
    expect(icon).toContain(`const RUN_MS = ${RUN_MS};`);
    // SearchIcon.tsx waits for the swap before opening the fan over a run.
    expect(icon).toContain(`const SWAP_MS = ${SWAP_AT * RUN_MS};`);
  });
});
