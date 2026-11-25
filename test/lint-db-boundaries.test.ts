import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

const IMPORT_RUN = expect.stringContaining(
  "Record import runs through runImport (src/db/import-run.ts)",
);
const PRICES = expect.stringContaining("Read and write market prices through src/db/prices.ts");
const STOCK = expect.stringContaining("Read and write stock through src/db/stock.ts");
const PACE = expect.stringContaining(
  "Take and give back the Moxfield call slot through src/lib/moxfield/pace.ts",
);
const SHOWN = expect.stringContaining(
  "Check whether a printing is shown through isShown (src/db/shown-printings.ts)",
);
const SHOPS = expect.stringContaining("Filter listed shops through countedShops (src/db/shops.ts)");
const STAGING = expect.stringContaining("Stage rows through src/db/staging.ts");
const PAGE_EXPORTS = expect.stringContaining("A page or layout exports only what Next reads");

const importRunBypass = [
  'import { importRun } from "@/db/schema";\nexport const table = importRun;',
  'import { importStatus as st } from "../db/schema";\nexport const status = st;',
  'import * as schema from "@/db/schema";\nexport const table = schema.importRun;',
  'import * as schema from "@/db/schema";\nconst { importRun } = schema;\nexport const table = importRun;',
  'export { importRun } from "@/db/schema";',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`SELECT * FROM import_run`;",
];
const priceBypass = [
  'import { cardPrice } from "@/db/schema";\nexport const table = cardPrice;',
  'import * as schema from "@/db/schema";\nexport const table = schema.cardPrice;',
  'import * as schema from "@/db/schema";\nconst { cardPrice } = schema;\nexport const table = cardPrice;',
  'export { cardPrice } from "@/db/schema";',
  'export const q = () => "SELECT price FROM card_price";',
];
const stockBypass = [
  'import { stockLine } from "@/db/schema";\nexport const table = stockLine;',
  'import * as schema from "@/db/schema";\nconst dbSchema = schema;\nexport const table = dbSchema.stockLine;',
  'export { stockLine } from "@/db/schema";',
  "export const q = (db: { query: { stockLine: unknown } }) => db.query.stockLine;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`DELETE FROM stock_line`;",
];
const paceBypass = [
  'import { moxfieldPace } from "@/db/schema";\nexport const table = moxfieldPace;',
  'import * as schema from "@/db/schema";\nexport const table = schema.moxfieldPace;',
  'export { moxfieldPace } from "@/db/schema";',
  "export const q = (db: { query: { moxfieldPace: unknown } }) => db.query.moxfieldPace;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`UPDATE moxfield_pace SET blocked_until = NULL`;",
];
const reexportAllSchema = 'export * from "@/db/schema";';
const shownBypass = [
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting.missingSince;',
  'import { cardPrinting } from "@/db/schema";\nconst { contentWarning } = cardPrinting;\nexport const check = () => contentWarning;',
  'import { cardPrinting as cp } from "@/db/schema";\nexport const check = () => cp.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nconst p = cardPrinting;\nexport const check = () => p.contentWarning;',
  'import { cardPrinting } from "@/db/schema";\nexport const check = () => cardPrinting["contentWarning"];',
  'import * as schema from "@/db/schema";\nexport const check = () => schema.cardPrinting.contentWarning;',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE content_warning IS NULL`;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE missing_since IS NULL`;",
];
const shopBypass = [
  'import { shop } from "@/db/schema";\nexport const check = () => shop.listed;',
  'import { shop } from "@/db/schema";\nconst { listed } = shop;\nexport const check = () => listed;',
  'import { shop as s } from "@/db/schema";\nexport const check = () => s.listed;',
  'import * as schema from "@/db/schema";\nexport const check = () => schema.shop.listed;',
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE listed`;",
  "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE shop.listed`;",
];

const allowedCases = [
  { path: "src/db/import-run.ts", code: importRunBypass[0]! },
  { path: "src/db/import-run.ts", code: importRunBypass[5]! },
  {
    path: "src/db/schema.ts",
    code: 'export const t = "import_run card_price stock_line moxfield_pace";',
  },
  { path: "src/lib/moxfield/pace.ts", code: paceBypass[0]! },
  { path: "src/lib/moxfield/pace.ts", code: paceBypass[4]! },
  { path: "src/db/prices.ts", code: priceBypass[0]! },
  { path: "src/db/prices.ts", code: priceBypass[4]! },
  { path: "src/db/stock.ts", code: stockBypass[0]! },
  { path: "src/db/stock.ts", code: stockBypass[4]! },
  { path: "src/db/shown-printings.ts", code: shownBypass[0]! },
  { path: "src/db/shops.ts", code: shopBypass[0]! },
  { path: "src/db/search/dev-stock.ts", code: shownBypass[1]! },
  { path: "src/db/search/dev-stock.ts", code: shopBypass[0]! },
  // cardSet.missingSince is not cardPrinting.missingSince (src/db/search/card-printings.ts).
  {
    path: "src/db/search/card-printings.ts",
    code: 'import { cardSet } from "@/db/schema";\nexport const check = () => cardSet.missingSince;',
  },
  {
    path: "src/db/search/card-printings.ts",
    code: "export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE card_set.missing_since IS NULL`;",
  },
  {
    path: "src/db/search/card-printings.ts",
    code: 'export const q = (sql: (s: TemplateStringsArray) => unknown) => sql`WHERE "card_set"."missing_since" IS NULL`;',
  },
  {
    path: "src/app/cards/view.ts",
    code: "export const read = (props: { stockLine: string }) => props.stockLine;",
  },
  {
    path: "src/db/search/shops.ts",
    code: 'import { shop } from "@/db/schema";\nexport const table = shop;\nexport const check = (shop: { listed: boolean }) => shop.listed;',
  },
  {
    path: "src/db/search/side-by-side.ts",
    code: "export const message = (label: string) => `${label} is listed twice`;",
  },
  { path: "src/imports/prices.ts", code: "// logged in import_run\nexport const ok = 1;" },
];

const overlapStaging =
  'export const make = () => "CREATE TEMP TABLE IF NOT EXISTS staged (key text)";';
const overlapPage =
  'export const extra = 1;\nexport default function Page() { return "SELECT * FROM stock_line"; }';

const cases = [
  ...importRunBypass.map((code) => ({ path: "src/imports/stock.ts", code })),
  ...priceBypass.map((code) => ({ path: "src/db/search/prices.ts", code })),
  ...stockBypass.map((code) => ({ path: "src/db/search/stock.ts", code })),
  ...paceBypass.map((code) => ({ path: "src/lib/moxfield/gate.ts", code })),
  ...paceBypass.map((code) => ({ path: "src/imports/scryfall.ts", code })),
  { path: "src/lib/reexport.ts", code: reexportAllSchema },
  ...shownBypass.map((code) => ({ path: "src/db/search/flags.ts", code })),
  ...shopBypass.map((code) => ({ path: "src/db/search/shops.ts", code })),
  ...allowedCases,
  { path: "src/db/prices.ts", code: overlapStaging },
  { path: "src/app/cards/page.tsx", code: overlapPage },
];

const results = await lintAs(cases);

function errors(path: string, code: string): string[] {
  const n = cases.findIndex((one) => one.path === path && one.code === code);
  return results[n]!.map((finding) => finding.text);
}

describe("single-owner database boundaries", () => {
  it.each(importRunBypass)(
    "refuses direct import_run use outside src/db/import-run.ts: %s",
    (code) => {
      expect(errors("src/imports/stock.ts", code)).toEqual([IMPORT_RUN]);
    },
  );

  it.each(priceBypass)("refuses direct card_price use outside src/db/prices.ts: %s", (code) => {
    expect(errors("src/db/search/prices.ts", code)).toEqual([PRICES]);
  });

  it.each(stockBypass)("refuses direct stock_line use outside src/db/stock.ts: %s", (code) => {
    expect(errors("src/db/search/stock.ts", code)).toEqual([STOCK]);
  });

  it.each(paceBypass)(
    "refuses direct moxfield_pace use outside src/lib/moxfield/pace.ts: %s",
    (code) => {
      expect(errors("src/lib/moxfield/gate.ts", code)).toEqual([PACE]);
      expect(errors("src/imports/scryfall.ts", code)).toEqual([PACE]);
    },
  );

  it("refuses export * from schema outside owning modules", () => {
    expect(errors("src/lib/reexport.ts", reexportAllSchema)).toEqual([
      IMPORT_RUN,
      PRICES,
      STOCK,
      PACE,
    ]);
  });

  it.each(shownBypass)("refuses raw shown-printing checks in src/db/search: %s", (code) => {
    expect(errors("src/db/search/flags.ts", code)).toEqual([SHOWN]);
  });

  it.each(shopBypass)("refuses raw shop.listed checks in src/db/search: %s", (code) => {
    expect(errors("src/db/search/shops.ts", code)).toEqual([SHOPS]);
  });

  it.each(allowedCases)(
    "allows owning modules and explicit exceptions: $path",
    ({ path, code }) => {
      expect(errors(path, code)).toEqual([]);
    },
  );

  it("keeps existing restricted-syntax rules active on overlapping paths", () => {
    expect(errors("src/db/prices.ts", overlapStaging)).toEqual([STAGING]);
    expect(errors("src/app/cards/page.tsx", overlapPage)).toEqual([PAGE_EXPORTS, STOCK]);
  });
});
