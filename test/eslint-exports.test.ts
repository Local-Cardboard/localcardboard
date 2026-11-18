import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// Knip leaves the exports of pages and test files alone, so eslint.config.mjs holds a
// page or layout to the names Next reads, and a test file to none (Greptile on #459).
// Without the type-aware rules: building TypeScript's program for them took over 5 s
// on CI's runner (#460), and these rules don't need it.
const eslint = new ESLint({
  overrideConfig: {
    languageOptions: { parserOptions: { projectService: false } },
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/await-thenable": "off",
      "@typescript-eslint/switch-exhaustiveness-check": "off",
    },
  },
});

// The text is linted as if it were that file's.
async function refused(filePath: string, code: string): Promise<boolean> {
  const [result] = await eslint.lintText(code, { filePath });
  const fatal = result!.messages.find((message) => message.fatal);
  if (fatal) throw new Error(`${filePath} didn't parse: ${fatal.message}`);
  return result!.messages.some((message) => message.ruleId === "no-restricted-syntax");
}

const PAGE = "src/app/page.tsx";
const TEST = "test/stock.test.ts";

describe("exports from a page or layout", () => {
  it.each([
    "export default function Page() { return null; }",
    "export const metadata = {};",
    "export async function generateMetadata() { return {}; }",
    "export const revalidate = 60;",
    "const revalidate = 60;\nexport { revalidate };",
  ])("allows what Next reads: %s", async (code) => {
    expect(await refused(PAGE, code)).toBe(false);
  });

  it.each([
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
  ])("refuses anything else: %s", async (code) => {
    expect(await refused(PAGE, code)).toBe(true);
  });

  it("holds a layout to the same names", async () => {
    expect(await refused("src/app/layout.tsx", "export const probe = 1;")).toBe(true);
  });
});

describe("exports from a test file", () => {
  it.each([
    "export const probe = 1;",
    "export default {};",
    "export type Probe = string;",
    'export * from "./helper";',
  ])("refuses every export: %s", async (code) => {
    expect(await refused(TEST, code)).toBe(true);
  });

  it("lets an ordinary test module export a shared helper", async () => {
    expect(await refused("test/db.ts", "export const probe = 1;")).toBe(false);
  });
});
