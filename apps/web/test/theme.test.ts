import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { generateTheme, readTokens } from "../scripts/ds-theme";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const design = read("DESIGN.md");

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: string, two: string) {
  const [light, dark] = [luminance(one), luminance(two)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

it("keeps theme.css in step with DESIGN.md", () => {
  expect(read("app/theme.css"), "Run npm run web:theme").toBe(generateTheme(design));
});

it.each(["light", "dark"] as const)("keeps %s text and outlines readable", (mode) => {
  const roles = readTokens(design).colors[mode];
  const color = (role: string) => roles[role] ?? expect.unreachable(`${role} is missing`);
  const failures: string[] = [];
  const check = (front: string, back: string, minimum: number) => {
    const ratio = contrast(color(front), color(back));
    if (!(ratio >= minimum)) failures.push(`${front} on ${back}: ${ratio.toFixed(2)}`);
  };
  for (const back of ["surface", "surface-raised", "surface-sunken", "surface-shops"]) {
    for (const front of ["content-primary", "content-secondary", "content-tertiary", "danger"]) {
      check(front, back, 4.5);
    }
    check("border-strong", back, 3);
  }
  check("content-inverse", "surface-inverse", 4.5);
  check("content-on-accent", "accent", 4.5);
  expect(failures).toEqual([]);
});
