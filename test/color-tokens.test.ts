import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The colour tokens (DESIGN.md, "Colour") as a browser's cascade applies them to <html>:
// src/app/globals.css, with each @radix-ui/colors file it imports read in place from
// node_modules, so no colour is copied here. Every rule that sets a token has the
// specificity of one class, so the last declaration in source order wins.

const GLOBALS = "src/app/globals.css";
const RADIX = "node_modules/@radix-ui/colors";
const RADIX_IMPORT = /^@import "@radix-ui\/colors\/([a-z-]+\.css)"$/;
const P3_SUPPORTS = "@supports (color: color(display-p3 1 1 1))";
const P3_MEDIA = "@media (color-gamut: p3)";
const MORE_CONTRAST = "@media (prefers-contrast: more)";
const P3_VALUE = /^color\(display-p3 [\d.]+ [\d.]+ [\d.]+( \/ [\d.]+)?\)$/;
// A colour scale step: --sand-11, --broadwater-9, --black-a8 (excludes length tokens like --space-4).
const STEP = /^--(?!space-)([a-z]+-a?)(\d+)$/;

type Declaration = { file: string; block: string; at: string[]; name: string; value: string };

// Every custom property a file declares, in source order, with the block it sits in and
// the at-rules around that block. A Radix import is read where it stands.
function read(file: string, imports: string[]): Declaration[] {
  const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Declaration[] = [];
  const open: string[] = [];
  let piece = "";
  for (const char of text) {
    if (char === "{") {
      open.push(piece.trim().replace(/\s+/g, " "));
      piece = "";
      continue;
    }
    if (char !== "}" && char !== ";") {
      piece += char;
      continue;
    }
    const statement = piece.trim();
    piece = "";
    const imported = RADIX_IMPORT.exec(statement)?.[1];
    if (imported && open.length === 0) {
      imports.push(imported);
      out.push(...read(`${RADIX}/${imported}`, imports));
    } else if (statement.startsWith("--") && open.length > 0) {
      const colon = statement.indexOf(":");
      const name = statement.slice(0, colon).trim();
      const value = statement
        .slice(colon + 1)
        .trim()
        .replace(/\s+/g, " ");
      out.push({ file, block: open.at(-1)!, at: open.slice(0, -1), name, value });
    }
    if (char === "}") open.pop();
  }
  return out;
}

const imports: string[] = [];
const declarations = read(GLOBALS, imports);

type Mode = { name: string; dark: boolean; moreContrast: boolean; p3: boolean };
const MODES: Mode[] = [
  { name: "light", dark: false, moreContrast: false, p3: false },
  { name: "dark", dark: true, moreContrast: false, p3: false },
  { name: "light, more contrast", dark: false, moreContrast: true, p3: false },
  { name: "dark, more contrast", dark: true, moreContrast: true, p3: false },
];
const DARK_P3: Mode = { name: "dark, P3 screen", dark: true, moreContrast: false, p3: true };

const selectors = (block: string) => block.split(",").map((selector) => selector.trim());

// Whether a declaration reaches <html> in a mode. A wrapper this file doesn't know fails
// the run, so a new kind of override can't slip past the checks.
function applies({ block, at }: Declaration, mode: Mode): boolean {
  const met = new Map([
    [P3_SUPPORTS, mode.p3],
    [P3_MEDIA, mode.p3],
    [MORE_CONTRAST, mode.moreContrast],
  ]);
  const unknown = at.find((wrapper) => !met.has(wrapper));
  if (unknown) throw new Error(`${GLOBALS}: no mode for ${unknown}`);
  const matched = selectors(block);
  const matches = matched.includes(":root") || (mode.dark && matched.includes(".dark"));
  return matches && at.every((wrapper) => met.get(wrapper));
}

// The declaration that wins for each custom property in a mode.
function cascade(mode: Mode): Map<string, Declaration> {
  const winners = new Map<string, Declaration>();
  for (const one of declarations) if (applies(one, mode)) winners.set(one.name, one);
  return winners;
}

type Colour = { r: number; g: number; b: number; alpha: number };

// A value with every var() followed, as an sRGB colour with channels 0 to 1. The path
// holds the custom properties followed so far, for the error.
function resolve(winners: Map<string, Declaration>, value: string, path: string[]): Colour {
  const trail = path.join(" -> ");
  const reference = /^var\((--[a-z0-9-]+)\)$/.exec(value)?.[1];
  if (reference) {
    if (path.includes(reference)) throw new Error(`${trail} refers back to ${reference}`);
    const next = winners.get(reference)?.value;
    if (next === undefined) throw new Error(`${trail} -> ${reference} is never set`);
    return resolve(winners, next, [...path, reference]);
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex) {
    const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
    return { r: r!, g: g!, b: b!, alpha: 1 };
  }
  const rgba =
    /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value) ??
    /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(value);
  if (rgba) {
    const [r, g, b] = rgba.slice(1, 4).map((channel) => Number(channel) / 255);
    return { r: r!, g: g!, b: b!, alpha: Number(rgba[4]) };
  }
  throw new Error(`${trail} is ${value}, not a hex, rgba() or rgb() sRGB colour`);
}

function opaque(winners: Map<string, Declaration>, name: string): Colour {
  const colour = resolve(winners, `var(${name})`, []);
  if (colour.alpha !== 1) throw new Error(`${name} is translucent; compare it over a surface`);
  return colour;
}

// A shadow's layers, split at the commas outside brackets.
function layers(shadow: string): string[] {
  const found = [""];
  let depth = 0;
  for (const char of shadow) {
    depth += char === "(" ? 1 : char === ")" ? -1 : 0;
    if (char === "," && depth === 0) found.push("");
    else found[found.length - 1] += char;
  }
  return found.map((layer) => layer.trim());
}

// The colour of a raised edge: a ring token's own colour, or a shadow token's first layer
// when that is a 1px ring.
function ringColour(winners: Map<string, Declaration>, name: string): Colour {
  const [first = ""] = layers(winners.get(name)?.value ?? "");
  const ring = /^(?:inset )?0 0 0 1px (.+)$/.exec(first)?.[1] ?? first;
  return resolve(winners, ring, [name]);
}

// A translucent colour painted over an opaque one, blended as browsers blend, in sRGB.
function over(top: Colour, bottom: Colour): Colour {
  const blend = (above: number, below: number) => above * top.alpha + below * (1 - top.alpha);
  return {
    r: blend(top.r, bottom.r),
    g: blend(top.g, bottom.g),
    b: blend(top.b, bottom.b),
    alpha: 1,
  };
}

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

// CIELAB L*, 0 for black to 100 for white, from sRGB's relative luminance (D65).
function lightness({ r, g, b }: Colour): number {
  const y = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
}

const lightnessGap = (one: Colour, other: Colour) => Math.abs(lightness(one) - lightness(other));

// WCAG 2.1's contrast ratio.
function wcag(one: Colour, other: Colour): number {
  const luminance = ({ r, g, b }: Colour) =>
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  const [light, dark] = [luminance(one), luminance(other)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

// APCA's Lc (APCA-W3 0.0.98G-4g): positive for dark text on a light surface, negative
// for light text on a dark one.
function apca(text: Colour, surface: Colour): number {
  const y = ({ r, g, b }: Colour) => {
    const raw = 0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.072175 * b ** 2.4;
    return raw < 0.022 ? raw + (0.022 - raw) ** 1.414 : raw;
  };
  const [t, s] = [y(text), y(surface)];
  if (Math.abs(s - t) < 0.0005) return 0;
  if (s > t) {
    const lc = (s ** 0.56 - t ** 0.57) * 1.14;
    return lc < 0.1 ? 0 : (lc - 0.027) * 100;
  }
  const lc = (s ** 0.65 - t ** 0.62) * 1.14;
  return lc > -0.1 ? 0 : (lc + 0.027) * 100;
}

// The colour's hue in OKLCH, in degrees (Björn Ottosson's OKLab matrices).
function hue({ r, g, b }: Colour): number {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return ((Math.atan2(bAxis, a) * 180) / Math.PI + 360) % 360;
}

// The pairs the components draw, text or control part first, with WCAG 2.1 AA's
// minimum: 4.5:1 for text (SC 1.4.3), 3:1 for a control's outline or focus ring (SC 1.4.11).
const WCAG_PAIRS: [string, string, number][] = [
  ["--foreground", "--background", 4.5],
  ["--card-foreground", "--card", 4.5],
  ["--popover-foreground", "--popover", 4.5],
  ["--secondary-foreground", "--secondary", 4.5],
  ["--muted-foreground", "--muted", 4.5],
  ["--muted-foreground", "--background", 4.5],
  ["--muted-foreground", "--card", 4.5],
  ["--primary-foreground", "--primary", 4.5],
  ["--primary-foreground", "--primary-hover", 4.5],
  ["--link", "--background", 4.5],
  ["--link", "--card", 4.5],
  ["--accent-foreground", "--accent", 4.5],
  ["--destructive", "--destructive-subtle", 4.5],
  ["--destructive", "--destructive-subtle-hover", 4.5],
  ["--danger-solid-foreground", "--danger-solid", 4.5],
  ["--success-foreground", "--success", 4.5],
  ["--success-text", "--success-subtle", 4.5],
  ["--warning-foreground", "--warning", 4.5],
  ["--warning-text", "--warning-subtle", 4.5],
  ["--out-of-stock-text", "--out-of-stock-bg", 4.5],
  ["--ring", "--background", 3],
  ["--ring", "--card", 3],
  ["--input", "--card", 3],
  ["--accent-border", "--accent", 3],
];

// APCA's floors, as |Lc|: 75 for body text, 60 for labels, buttons, badges, banners and
// links, 30 for a control's outline or focus ring. Left out: --muted-foreground on
// --muted. Dark, that is sand-11 on sand-4: 6.86:1 by WCAG but Lc -57.4, as Radix
// guarantees step 11 text Lc 60 only on step 2 of its scale (understanding-the-scale).
const APCA_FLOORS: [string, string, number][] = [
  ["--foreground", "--background", 75],
  ["--card-foreground", "--card", 75],
  ["--popover-foreground", "--popover", 75],
  ["--secondary-foreground", "--secondary", 75],
  ["--muted-foreground", "--background", 60],
  ["--muted-foreground", "--card", 60],
  ["--primary-foreground", "--primary", 60],
  ["--primary-foreground", "--primary-hover", 60],
  ["--link", "--background", 60],
  ["--link", "--card", 60],
  ["--accent-foreground", "--accent", 60],
  ["--destructive", "--destructive-subtle", 60],
  ["--destructive", "--destructive-subtle-hover", 60],
  ["--danger-solid-foreground", "--danger-solid", 60],
  ["--success-foreground", "--success", 60],
  ["--success-text", "--success-subtle", 60],
  ["--warning-foreground", "--warning", 60],
  ["--warning-text", "--warning-subtle", 60],
  ["--out-of-stock-text", "--out-of-stock-bg", 60],
  ["--ring", "--background", 30],
  ["--ring", "--card", 30],
  ["--input", "--card", 30],
  ["--accent-border", "--accent", 30],
];

const STATUS_FILLS = ["--success", "--warning", "--danger-solid"];

// DESIGN.md, "Spacing, Radii, Containers and Surfaces": a raised surface's translucent 1px
// ring, painted over the surface it edges, differs in CIELAB lightness from that surface at
// least as much as the border it replaces differs from --card.
const RINGS: [ring: string, surface: string, border: string][] = [
  ["--popover-ring", "--popover", "--border"],
  ["--shadow-card", "--card", "--border"],
  ["--shadow-card-hover", "--card", "--border-default"],
];
// Under prefers-contrast: more, the rings are those borders, solid.
const MORE_CONTRAST_RINGS: [ring: string, border: string][] = [
  ["--popover-ring", "--border"],
  ["--shadow-card", "--border"],
  ["--shadow-card-hover", "--border-default"],
  ["--shadow-selected-card", "--border-strong"],
];

describe("Radix Colors imports", () => {
  it("imports each light scale before its dark one", () => {
    const misplaced = imports.flatMap((file, at) => {
      const dark = file.replace(/\.css$/, "-dark.css");
      if (file.endsWith("-dark.css") || !existsSync(`${RADIX}/${dark}`)) return [];
      return imports.indexOf(dark) > at ? [] : [file];
    });
    expect(imports.length).toBeGreaterThan(0);
    expect(misplaced).toEqual([]);
  });

  it("lets every dark step win on a P3 screen", () => {
    const winners = cascade(DARK_P3);
    const darkSteps = new Set(
      declarations
        .filter((one) => STEP.test(one.name) && selectors(one.block).includes(".dark"))
        .map((one) => one.name),
    );
    const lost = [...darkSteps].filter((name) => {
      const winner = winners.get(name)!;
      return !selectors(winner.block).includes(".dark") || !P3_VALUE.test(winner.value);
    });
    expect(darkSteps.size).toBeGreaterThan(0);
    expect(lost).toEqual([]);
  });
});

describe("Display P3", () => {
  const steps = declarations.filter((one) => STEP.test(one.name));
  const fallbacks = steps.filter((one) => one.at.length === 0);
  const p3 = steps.filter((one) => one.at.length > 0);
  const where = (one: Declaration) => `${one.file} ${one.block} ${one.name}`;

  it("gives every scale twelve steps per block", () => {
    const scales = new Map<string, number[]>();
    for (const one of fallbacks) {
      const [, scale, step] = STEP.exec(one.name)!;
      const key = `${one.file} ${one.block} ${scale}`;
      scales.set(key, [...(scales.get(key) ?? []), Number(step)]);
    }
    const twelve = Array.from({ length: 12 }, (_, n) => n + 1);
    expect([...scales.keys()].some((key) => key.includes("broadwater-"))).toBe(true);
    for (const [key, numbers] of scales) expect([key, numbers]).toEqual([key, twelve]);
  });

  it("overrides every sRGB step with a P3 colour, after the sRGB fallback", () => {
    const missing = fallbacks.filter((fallback) => {
      const override = p3.find(
        (one) =>
          one.file === fallback.file && one.block === fallback.block && one.name === fallback.name,
      );
      return !override || declarations.indexOf(override) < declarations.indexOf(fallback);
    });
    expect(missing.map(where)).toEqual([]);
  });

  it("puts each P3 colour inside the P3 @supports and @media test, with an sRGB fallback", () => {
    const wrong = p3.filter(
      (one) => one.at.join(" ") !== `${P3_SUPPORTS} ${P3_MEDIA}` || !P3_VALUE.test(one.value),
    );
    expect(p3.length).toBe(fallbacks.length);
    expect(wrong.map(where)).toEqual([]);
  });
});

describe.each(MODES)("$name", (mode) => {
  const winners = cascade(mode);

  it("resolves every --color-* token in @theme inline to an sRGB colour", () => {
    const colours = declarations.filter(
      (one) => one.block === "@theme inline" && one.name.startsWith("--color-"),
    );
    const unresolved = colours.flatMap((one) => {
      try {
        resolve(winners, one.value, [one.name]);
        return [];
      } catch (error) {
        return [(error as Error).message];
      }
    });
    expect(colours.length).toBeGreaterThan(0);
    expect(unresolved).toEqual([]);
  });

  it.each(WCAG_PAIRS)("%s on %s clears %s:1 (WCAG 2.1 AA)", (text, surface, minimum) => {
    expect(wcag(opaque(winners, text), opaque(winners, surface))).toBeGreaterThanOrEqual(minimum);
  });

  it.each(APCA_FLOORS)("%s on %s clears APCA Lc %s", (text, surface, floor) => {
    const lc = apca(opaque(winners, text), opaque(winners, surface));
    expect(Math.abs(lc)).toBeGreaterThanOrEqual(floor);
  });

  it("orders the borders: border = separator < border-default < border-strong = input", () => {
    const card = opaque(winners, "--card");
    const [border, separator, standard, strong, input] = [
      "--border",
      "--separator",
      "--border-default",
      "--border-strong",
      "--input",
    ].map((name) => wcag(opaque(winners, name), card)) as [number, number, number, number, number];
    expect(separator).toBe(border);
    expect(standard).toBeGreaterThan(separator);
    expect(strong).toBeGreaterThan(standard);
    expect(input).toBe(strong);
    if (mode.moreContrast) expect(border).toBeGreaterThanOrEqual(3);
  });

  it.each(STATUS_FILLS)("keeps %s at least 15° of OKLCH hue from --primary", (status) => {
    const gap = Math.abs(hue(opaque(winners, status)) - hue(opaque(winners, "--primary")));
    expect(Math.min(gap, 360 - gap)).toBeGreaterThanOrEqual(15);
  });

  it("raises --card above --surface-sunken, and --popover at least as far as --card", () => {
    const [sunken, card, popover] = ["--surface-sunken", "--card", "--popover"].map((name) =>
      lightness(opaque(winners, name)),
    );
    expect(card).toBeGreaterThan(sunken!);
    expect(popover).toBeGreaterThanOrEqual(card!);
  });
});

describe.each(MODES.filter((mode) => !mode.moreContrast))("$name rings", (mode) => {
  const winners = cascade(mode);
  const card = opaque(winners, "--card");

  it.each(RINGS)("draws %s on %s at least as visibly as %s on --card", (ring, surface, border) => {
    const behind = opaque(winners, surface);
    const edge = over(ringColour(winners, ring), behind);
    expect(lightnessGap(edge, behind)).toBeGreaterThanOrEqual(
      lightnessGap(opaque(winners, border), card),
    );
  });

  it.each(RINGS)("draws %s in translucent black, or white when dark", (ring) => {
    const { r, g, b, alpha } = ringColour(winners, ring);
    const ink = mode.dark ? 1 : 0;
    expect({ r, g, b }).toEqual({ r: ink, g: ink, b: ink });
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(1);
  });
});

describe.each(MODES.filter((mode) => mode.moreContrast))("$name rings", (mode) => {
  const winners = cascade(mode);

  it.each(MORE_CONTRAST_RINGS)("draws %s in solid %s", (ring, border) => {
    expect(ringColour(winners, ring)).toEqual(opaque(winners, border));
  });
});

describe("the lightness and ring checks", () => {
  const white = { r: 1, g: 1, b: 1, alpha: 1 };
  const black = { r: 0, g: 0, b: 0, alpha: 1 };

  it("measure L* from black to white, and blend a ring over its surface", () => {
    expect(lightness(black)).toBe(0);
    expect(lightness(white)).toBeCloseTo(100, 10);
    expect(lightness({ r: 0.5, g: 0.5, b: 0.5, alpha: 1 })).toBeCloseTo(53.39, 2);
    expect(over({ ...black, alpha: 0.25 }, white)).toEqual({ r: 0.75, g: 0.75, b: 0.75, alpha: 1 });
  });

  it("read a ring from a token or a shadow's first layer, and refuse a shadow with none", () => {
    const winners = new Map(
      Object.entries({
        "--edge": "rgb(0 0 0 / 0.15)",
        "--card-shadow": "inset 0 0 0 1px var(--edge), 0 1px 2px rgb(0 0 0 / 0.06)",
        "--drop": "0 10px 20px -8px rgb(0 0 0 / 0.4)",
      }).map(([name, value]) => [name, { file: "x.css", block: ":root", at: [], name, value }]),
    );
    const edge = { r: 0, g: 0, b: 0, alpha: 0.15 };
    expect(ringColour(winners, "--edge")).toEqual(edge);
    expect(ringColour(winners, "--card-shadow")).toEqual(edge);
    expect(() => ringColour(winners, "--drop")).toThrow("not a hex, rgba() or rgb() sRGB colour");
  });
});
