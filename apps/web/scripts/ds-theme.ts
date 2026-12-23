import { readFileSync, writeFileSync } from "node:fs";
import { fail, readTokens } from "./ds-tokens.ts";

// Turns the tokens in DESIGN.md into app/theme.css. Run it with `npm run web:theme`.

// Tailwind's own values for these are cleared, so only our tokens make classes.
const CLEARED =
  "color font font-weight text tracking leading radius shadow inset-shadow drop-shadow ease transition-duration";

function rem(size: string) {
  const pixels = /^([\d.]+)px$/.exec(size)?.[1] ?? fail(`${size} is not in px`);
  return `${Number(pixels) / 16}rem`;
}

export function generateTheme(design: string) {
  const { colors, typography, rounded, shadows, motion } = readTokens(design);
  const fontVariable = (family: string) =>
    `var(--font-${family.toLowerCase().replaceAll(" ", "-")})`;

  const theme = CLEARED.split(" ").map((namespace) => `--${namespace}-*: initial`);
  for (const [role, value] of Object.entries(colors.light)) theme.push(`--color-${role}: ${value}`);

  theme.push(
    `--font-sans: ${fontVariable(typography.body?.fontFamily ?? fail("typography needs body"))}`,
    `--font-title: ${fontVariable(typography.title?.fontFamily ?? fail("typography needs title"))}`,
    "--font-weight-normal: 400",
    "--font-weight-semibold: 600",
  );
  for (const [name, type] of Object.entries(typography)) {
    theme.push(
      `--text-${name}: ${rem(type.fontSize)}`,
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
  :root:not([data-theme="light"]) {
${lines(dark, "    ")}
  }
}

:root[data-theme="dark"] {
${lines(dark, "  ")}
}
`;
}

if (import.meta.main) {
  const file = (path: string) => new URL(`../${path}`, import.meta.url);
  writeFileSync(file("app/theme.css"), generateTheme(readFileSync(file("DESIGN.md"), "utf8")));
}
