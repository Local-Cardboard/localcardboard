import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";

// Turns the tokens in DESIGN.md into app/theme.css. Run it with `npm run web:theme`.

type Type = {
  fontFamily: string;
  fontSize: string;
  fontWeight: number;
  lineHeight: number;
  letterSpacing?: string;
};
type ColorGroup = { [name: string]: string | ColorGroup };
type Tokens = {
  colors: ColorGroup & { light: Record<string, string>; dark: Record<string, string> };
  typography: Record<string, Type> & { xl: Record<string, Type> };
  rounded: Record<string, string>;
  shadows: Record<string, string>;
  motion: Record<string, { duration: string; timingFunction: string }>;
};

// The window widths where a size with an `xl` step starts and stops growing.
const NARROW = 360;
const WIDE = 1440;

// Tailwind's own values for these are cleared, so only our tokens make classes.
const CLEARED =
  "color font font-weight text tracking leading radius shadow inset-shadow drop-shadow ease transition-duration";

const px = (size: string) => Number(/^([\d.]+)px$/.exec(size)?.[1] ?? fail(`${size} is not in px`));
const round = (value: number) => Number(value.toFixed(4));
const rem = (value: number) => `${round(value / 16)}rem`;

function fail(message: string): never {
  throw new Error(`DESIGN.md: ${message}`);
}

function fluid(from: string, to: string) {
  const slope = (px(to) - px(from)) / (WIDE - NARROW);
  const start = rem(px(from) - slope * NARROW);
  return `clamp(${rem(px(from))}, ${start} + ${round(slope * 100)}vw, ${rem(px(to))})`;
}

export function readTokens(design: string): Tokens {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(design)?.[1] ?? fail("has no front matter");
  const tokens: Tokens = parse(block);

  const resolve = (value: string, role: string) => {
    const path = /^\{(.+)\}$/.exec(value)?.[1] ?? fail(`${role} must point at a primitive`);
    let found: unknown = tokens;
    for (const key of path.split("."))
      found = (found as Record<string, unknown> | undefined)?.[key];
    return typeof found === "string" ? found : fail(`${role} points at a missing ${path}`);
  };
  for (const mode of ["light", "dark"] as const) {
    for (const [role, value] of Object.entries(tokens.colors[mode])) {
      tokens.colors[mode][role] = resolve(value, `${mode}.${role}`);
    }
  }
  const roles = (mode: "light" | "dark") => Object.keys(tokens.colors[mode]).sort().join();
  if (roles("light") !== roles("dark")) fail("light and dark must have the same roles");
  return tokens;
}

export function generateTheme(design: string) {
  const { colors, typography, rounded, shadows, motion } = readTokens(design);
  const { xl, ...sizes } = typography;
  const fontVariable = (family: string) =>
    `var(--font-${family.toLowerCase().replaceAll(" ", "-")})`;

  const theme = CLEARED.split(" ").map((namespace) => `--${namespace}-*: initial`);
  for (const [role, value] of Object.entries(colors.light)) theme.push(`--color-${role}: ${value}`);

  theme.push(
    `--font-sans: ${fontVariable(sizes.body?.fontFamily ?? fail("typography needs body"))}`,
    `--font-title: ${fontVariable(sizes.title?.fontFamily ?? fail("typography needs title"))}`,
    `--font-display: ${fontVariable(sizes.display?.fontFamily ?? fail("typography needs display"))}`,
    "--font-weight-normal: 400",
    "--font-weight-semibold: 600",
  );
  for (const [name, type] of Object.entries(sizes)) {
    const wide = xl[name];
    theme.push(
      `--text-${name}: ${wide ? fluid(type.fontSize, wide.fontSize) : rem(px(type.fontSize))}`,
      `--text-${name}--line-height: ${type.lineHeight}`,
      `--text-${name}--font-weight: ${type.fontWeight}`,
    );
    if (type.letterSpacing) theme.push(`--text-${name}--letter-spacing: ${type.letterSpacing}`);
  }
  for (const [name, value] of Object.entries(rounded)) theme.push(`--radius-${name}: ${value}`);
  for (const [name, value] of Object.entries(shadows)) theme.push(`--shadow-${name}: ${value}`);
  for (const [name, { duration, timingFunction }] of Object.entries(motion)) {
    theme.push(`--transition-duration-${name}: ${duration}`, `--ease-${name}: ${timingFunction}`);
  }

  const dark = Object.entries(colors.dark).map(([role, value]) => `--color-${role}: ${value}`);
  const lines = (declarations: string[], indent: string) =>
    declarations.map((declaration) => `${indent}${declaration};`).join("\n");

  return `/* Generated from DESIGN.md by scripts/ds-theme.ts. Edit DESIGN.md, then run npm run web:theme. */

@theme static {
${lines(theme, "  ")}
}

@media (prefers-color-scheme: dark) {
  :root {
${lines(dark, "    ")}
  }
}
`;
}

if (import.meta.main) {
  const file = (path: string) => new URL(`../${path}`, import.meta.url);
  writeFileSync(file("app/theme.css"), generateTheme(readFileSync(file("DESIGN.md"), "utf8")));
}
