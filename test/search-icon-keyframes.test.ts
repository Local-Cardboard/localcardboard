import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STYLESHEET, keyframes, withBlock } from "../src/tools/search-icon-keyframes.mjs";

// The search icon's twelve shuffle animations keep the grey swap hidden only
// while every one changes at the same written percentage (Nov 11, 2026). They
// are written by a script, so a hand edit to one block shows up here.
describe("the search icon's shuffle keyframes", () => {
  const css = readFileSync(STYLESHEET, "utf8");

  it("are what src/tools/search-icon-keyframes.mjs writes", () => {
    expect(withBlock(css, keyframes())).toBe(css);
  });

  it("swap places and greys on the same three keyframes", () => {
    const stops = (name: string) => {
      const block = css.slice(css.indexOf(`@keyframes ${name} {`));
      return [...block.slice(0, block.indexOf("\n}")).matchAll(/([\d.]+)%/g)].map((m) => m[1]);
    };
    const swaps = ["12.51", "45.8433", "79.1767"];
    for (const card of ["L", "C", "R"]) {
      expect(stops(`cycle${card}`)).toEqual(expect.arrayContaining(swaps));
      for (const face of [0, 1, 2])
        expect(stops(`cycleFace${card}${face}`)).toEqual(["0", ...swaps, "100"]);
    }
  });
});
