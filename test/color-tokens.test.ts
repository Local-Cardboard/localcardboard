import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const GLOBALS = "src/app/globals.css";
const RADIX_IMPORT = /^@import "@radix-ui\/colors\/([a-z-]+\.css)"$/;

type Declaration = { block: string; nested: boolean; name: string; value: string };

// Every custom property in globals.css and the Radix scales it imports, with the block
// that sets it. A nested one sits inside an @supports or @media test.
function read(file: string): Declaration[] {
  const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Declaration[] = [];
  const open: string[] = [];
  let piece = "";
  for (const char of text) {
    if (char === "{") open.push(piece.trim());
    if (char === "{" || (char !== "}" && char !== ";")) {
      piece = char === "{" ? "" : piece + char;
      continue;
    }
    const statement = piece.trim();
    piece = "";
    const imported = RADIX_IMPORT.exec(statement)?.[1];
    if (imported && open.length === 0) {
      out.push(...read(`node_modules/@radix-ui/colors/${imported}`));
    } else if (statement.startsWith("--") && open.length > 0) {
      const colon = statement.indexOf(":");
      const [name, value] = [statement.slice(0, colon).trim(), statement.slice(colon + 1).trim()];
      out.push({ block: open.at(-1)!, nested: open.length > 1, name, value });
    }
    if (char === "}") open.pop();
  }
  return out;
}

const declarations = read(GLOBALS);

// The sRGB value of each token in light or dark mode, as the cascade leaves it.
function tokens(dark: boolean): Map<string, string> {
  const winners = new Map<string, string>();
  for (const { block, nested, name, value } of declarations) {
    const selectors = block.split(",").map((selector) => selector.trim());
    if (nested || !(selectors.includes(":root") || (dark && selectors.includes(".dark")))) continue;
    winners.set(name, value);
  }
  return winners;
}

function rgb(winners: Map<string, string>, name: string): [number, number, number] {
  const value = winners.get(name);
  const reference = /^var\((--[a-z0-9-]+)\)$/.exec(value ?? "")?.[1];
  if (reference) return rgb(winners, reference);
  const hex = /^#([0-9a-f]{6})$/i.exec(value ?? "")?.[1];
  if (!hex) throw new Error(`${name} is ${value}, not an opaque hex colour`);
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
}

// WCAG 2.1's contrast ratio.
function contrast(one: [number, number, number], other: [number, number, number]): number {
  const luminance = (channels: number[]) =>
    channels
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at]!, 0);
  const [light, dark] = [luminance(one), luminance(other)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

// Text on its surface, with WCAG 2.1 AA's 4.5:1 minimum for text (SC 1.4.3).
const TEXT_PAIRS = [
  ["--foreground", "--background"],
  ["--card-foreground", "--card"],
  ["--popover-foreground", "--popover"],
  ["--muted-foreground", "--background"],
  ["--muted-foreground", "--card"],
  ["--primary-foreground", "--primary"],
  ["--link", "--background"],
  ["--accent-foreground", "--accent"],
  ["--destructive", "--destructive-subtle"],
  ["--danger-solid-foreground", "--danger-solid"],
  ["--success-foreground", "--success"],
  ["--success-text", "--success-subtle"],
  ["--warning-foreground", "--warning"],
  ["--warning-text", "--warning-subtle"],
  ["--out-of-stock-text", "--out-of-stock-bg"],
] as const;

describe.each([
  { mode: "light", dark: false },
  { mode: "dark", dark: true },
])("$mode", ({ dark }) => {
  const winners = tokens(dark);

  it("resolves every --color-* token in @theme inline to an sRGB colour", () => {
    const colours = declarations.filter(
      ({ block, name }) => block === "@theme inline" && name.startsWith("--color-"),
    );
    const unresolved = colours.filter(({ value }) => {
      const reference = /^var\((--[a-z0-9-]+)\)$/.exec(value)?.[1];
      return reference !== undefined && !winners.has(reference);
    });
    expect(colours.length).toBeGreaterThan(0);
    expect(unresolved.map(({ name }) => name)).toEqual([]);
  });

  it.each(TEXT_PAIRS)("%s on %s clears 4.5:1 (WCAG 2.1 AA)", (text, surface) => {
    expect(contrast(rgb(winners, text), rgb(winners, surface))).toBeGreaterThanOrEqual(4.5);
  });
});
