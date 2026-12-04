import { globSync, readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

// The colour, token and card-shape rules (DESIGN.md, design-system skill) for every
// stylesheet but src/app/globals.css, which defines the tokens: components read semantic
// tokens, never a colour scale step; only globals.css and the prototypes' own stylesheet
// declare custom properties; and a card's shape is --card-aspect-ratio, never its numbers.

const GLOBALS = "src/app/globals.css";
const PROTOTYPE = "src/app/prototypes/prototype.css";
const SCALE_STEP = /--(?:sand|green|amber|red|black|white|broadwater)-a?\d{1,2}\b/;
const CARD_RATIO = /\b(?:63\s*\/\s*88|488\s*\/\s*680)\b/;

const where = (file: string, node: postcss.Node, text: string) =>
  `${file}:${node.source?.start?.line}: ${text}`;

// Each declaration value or at-rule condition that names a scale step.
function scaleSteps(file: string, css: string): string[] {
  const found: string[] = [];
  postcss.parse(css, { from: file }).walk((node) => {
    const text = node.type === "decl" ? node.value : node.type === "atrule" ? node.params : "";
    if (SCALE_STEP.test(text)) found.push(where(file, node, text));
  });
  return found;
}

// Each custom property the stylesheet declares.
function customProperties(file: string, css: string): string[] {
  const found: string[] = [];
  postcss.parse(css, { from: file }).walkDecls(/^--/, (decl) => {
    found.push(where(file, decl, decl.prop));
  });
  return found;
}

// Each declaration that writes a card's shape as numbers.
function cardRatios(file: string, css: string): string[] {
  const found: string[] = [];
  postcss.parse(css, { from: file }).walkDecls((decl) => {
    if (CARD_RATIO.test(decl.value)) found.push(where(file, decl, `${decl.prop}: ${decl.value}`));
  });
  return found;
}

const stylesheets = globSync("src/**/*.css").filter((file) => file !== GLOBALS);
const read = (file: string) => readFileSync(file, "utf8");

describe("the token checks", () => {
  const css = `/* --sand-3 in a comment is fine */
.a {
  color: var(--sand-11);
  background: var(--black-a8);
  --own-token: 1px;
  aspect-ratio: 63 / 88;
}
@media (min-width: 1px) {
  .b {
    border-color: var(--broadwater-9);
    aspect-ratio: 488/680;
    color: var(--muted-foreground);
    padding: var(--space-4);
  }
}`;

  it("find a scale step in a value, and nothing in a comment or a semantic token", () => {
    expect(scaleSteps("x.css", css)).toEqual([
      "x.css:3: var(--sand-11)",
      "x.css:4: var(--black-a8)",
      "x.css:10: var(--broadwater-9)",
    ]);
  });

  it("find a custom property declared outside the token files", () => {
    expect(customProperties("x.css", css)).toEqual(["x.css:5: --own-token"]);
  });

  it("find a card's shape written as numbers, spaced or not", () => {
    expect(cardRatios("x.css", css)).toEqual([
      "x.css:6: aspect-ratio: 63 / 88",
      "x.css:11: aspect-ratio: 488/680",
    ]);
  });
});

describe("the stylesheets besides globals.css", () => {
  it("are read here", () => {
    expect(stylesheets).toEqual(expect.arrayContaining([PROTOTYPE]));
  });

  it("read no colour scale step", () => {
    expect(stylesheets.flatMap((file) => scaleSteps(file, read(file)))).toEqual([]);
  });

  it("declare no custom property, but for the prototypes' own stylesheet", () => {
    const others = stylesheets.filter((file) => file !== PROTOTYPE);
    expect(others.flatMap((file) => customProperties(file, read(file)))).toEqual([]);
  });

  it("write no card shape as numbers", () => {
    expect(stylesheets.flatMap((file) => cardRatios(file, read(file)))).toEqual([]);
  });
});
