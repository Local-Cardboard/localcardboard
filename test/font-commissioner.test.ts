import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const WOFF2_PATH = "src/app/fonts/commissioner-1.012-latin-ext.woff2";
const OFL_PATH = "src/app/fonts/COMMISSIONER-OFL.txt";
const LAYOUT_PATH = "src/app/layout.tsx";

const OPTICAL_SIZING_OFF = /font-optical-sizing\s*:\s*none|fontOpticalSizing\s*:\s*["'`]none["'`]/;

describe("the site's fonts", () => {
  it("commits Commissioner as a woff2 under 48,000 bytes beside its OFL license", () => {
    const woff2 = readFileSync(WOFF2_PATH);
    expect(woff2.subarray(0, 4).toString("ascii")).toBe("wOF2");
    expect(woff2.readUInt32BE(8)).toBe(woff2.byteLength);
    expect(woff2.byteLength).toBeLessThanOrEqual(48_000);
    expect(readFileSync(OFL_PATH, "utf8")).toContain("SIL OPEN FONT LICENSE Version 1.1");
  });

  it("loads Commissioner with next/font/local and Texturina with next/font/google, in the layout alone", () => {
    const layout = readFileSync(LAYOUT_PATH, "utf8");
    expect(layout).toContain('import localFont from "next/font/local";');
    expect(layout).toContain('import { Texturina } from "next/font/google";');
    expect(layout).toMatch(
      /localFont\(\{\s*src: "\.\/fonts\/commissioner-1\.012-latin-ext\.woff2",\s*weight: "400 700",\s*style: "normal",\s*display: "swap",\s*adjustFontFallback: "Arial",\s*variable: "--font-sans",\s*\}\)/,
    );
    expect(layout).toMatch(/Texturina\(\{[^}]*variable: "--font-heading"/);

    const elsewhere = globSync("src/**/*.{ts,tsx}").filter(
      (path) => path !== LAYOUT_PATH && readFileSync(path, "utf8").includes("next/font"),
    );
    expect(elsewhere).toEqual([]);
  });

  it("never switches optical sizing off", () => {
    const off = globSync("src/**/*.{css,ts,tsx,js,mjs}").filter((path) =>
      OPTICAL_SIZING_OFF.test(readFileSync(path, "utf8")),
    );
    expect(off).toEqual([]);
    expect(OPTICAL_SIZING_OFF.test("h1 { font-optical-sizing: none; }")).toBe(true);
    expect(OPTICAL_SIZING_OFF.test('style={{ fontOpticalSizing: "none" }}')).toBe(true);
    expect(OPTICAL_SIZING_OFF.test("h1 { font-optical-sizing: auto; }")).toBe(false);
  });
});
