import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// Knip leaves the exports of pages and test files alone, so oxlint.config.ts holds a
// page or layout to the names Next reads, and a test file to none (Greptile on #459).

const PAGE = "src/app/page.tsx";
const TEST = "test/stock.test.ts";

const allowedInPage = [
  "export default function Page() { return null; }",
  "export const metadata = {};",
  "export async function generateMetadata() { return {}; }",
  "export const revalidate = 60;",
  "const revalidate = 60;\nexport { revalidate };",
];
const refusedInPage = [
  "export const probe = 1;",
  "export function probe() {}",
  "export class Probe {}",
  "export type Probe = string;",
  "export interface Probe { a: string }",
  "const value = { probe: 1 };\nexport const { probe } = value;",
  "const probe = 1;\nexport { probe };",
  "const value = 1;\nexport { value as probe };",
  'export { userAgent } from "@/lib/http-client";',
  'export * from "@/lib/http-client";',
];
const refusedInTest = [
  "export const probe = 1;",
  "export default {};",
  "export type Probe = string;",
  'export * from "./helper";',
];
const cases = [
  ...[...allowedInPage, ...refusedInPage].map((code) => ({ path: PAGE, code })),
  { path: "src/app/layout.tsx", code: "export const probe = 1;" },
  ...refusedInTest.map((code) => ({ path: TEST, code })),
  { path: "test/db.ts", code: "export const probe = 1;" },
];
const results = await lintAs(cases);

// Whether linting the text as that file's refuses it.
function refused(path: string, code: string): boolean {
  const n = cases.findIndex((one) => one.path === path && one.code === code);
  return results[n]!.some((finding) => finding.rule === "local(restricted-syntax)");
}

describe("exports from a page or layout", () => {
  it.each(allowedInPage)("allows what Next reads: %s", (code) => {
    expect(refused(PAGE, code)).toBe(false);
  });

  it.each(refusedInPage)("refuses anything else: %s", (code) => {
    expect(refused(PAGE, code)).toBe(true);
  });

  it("holds a layout to the same names", () => {
    expect(refused("src/app/layout.tsx", "export const probe = 1;")).toBe(true);
  });
});

describe("exports from a test file", () => {
  it.each(refusedInTest)("refuses every export: %s", (code) => {
    expect(refused(TEST, code)).toBe(true);
  });

  it("lets an ordinary test module export a shared helper", () => {
    expect(refused("test/db.ts", "export const probe = 1;")).toBe(false);
  });
});
