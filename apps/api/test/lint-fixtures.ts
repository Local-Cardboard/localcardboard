// Seeded violations: for each rule oxlint.config.ts sets, code that breaks it at a path the
// rule covers, and the accepted way to write the same thing. test/lint-rules.test.ts lints
// them with the repository's config and fails when a rule or a ban has no seed here.

import { NO_RULE } from "./lint";

export type Fixture = {
  // The rule seeded, as oxlint.config.ts names it.
  rule: string;
  // The global or property seeded, for a rule that bans several.
  ban?: string;
  // The file the seed is linted as.
  path: string;
  // Reported by `rule`, once, unless `reports` lists every finding.
  bad: string;
  reports?: string[];
  // The accepted way to write it at the same path: reports nothing.
  clean?: string;
  // Files where `bad` reports nothing: a file the rule excepts, or one outside its files.
  allowedAt?: string[];
};

export type ImportBans = {
  path: string;
  // Each ban as oxlint.config.ts names it ("node:http", "undici/**", "node:util#parseArgs"),
  // and an import that breaks it. `$` stands for the local name.
  banned: Record<string, string>;
  // Imports the same file may make.
  allowed?: string[];
};

const LIB = "apps/api/src/lib/seed.ts";
const SEARCH = "apps/api/src/db/search/seed.ts";
const API_TEST = "apps/api/test/seed.test.ts";
const WEB_TEST = "apps/web/test/seed.test.ts";
const SCRIPT = "tools/seed.mjs";
// Outside every scoped rule: CI's own scripts.
const CI_SCRIPT = ".github/seed.ts";

const SQL_TAG = "(text: TemplateStringsArray, ...values: unknown[]) => unknown";
const inSql = (text: string) => `export const query = (sql: ${SQL_TAG}) => sql\`${text}\`;\n`;
const schema = (name: string) =>
  `import { ${name} } from "@/db/schema";\nexport const table = ${name};\n`;
const column = (table: string, name: string) =>
  `import { ${table} } from "@/db/schema";\nexport const column = ${table}.${name};\n`;
const twice = (rule: string) => [rule, rule];

const everyFile: Fixture[] = [
  {
    rule: "no-array-constructor",
    path: LIB,
    bad: "export const list = new Array(1, 2);\n",
    clean: "export const list = [1, 2];\n",
  },
  {
    rule: "local/ban-ts-comment",
    path: LIB,
    bad: "// @ts-ignore\nexport const count = 1;\n",
    clean: '// @ts-expect-error: the seed needs a wrong type\nexport const count: number = "1";\n',
  },
  {
    rule: "local/ban-ts-comment",
    path: SCRIPT,
    bad: "// @ts-nocheck\nexport const count = 1;\n",
    clean: "// @ts-check\nexport const count = 1;\n",
  },
  {
    rule: "typescript/no-duplicate-enum-values",
    path: LIB,
    bad: "export enum Side {\n  Front = 1,\n  Back = 1,\n}\n",
    clean: "export enum Side {\n  Front = 1,\n  Back = 2,\n}\n",
  },
  {
    rule: "typescript/no-empty-object-type",
    path: LIB,
    bad: "export type Anything = {};\n",
    clean: "export type Anything = object;\n",
  },
  {
    rule: "typescript/no-explicit-any",
    path: LIB,
    bad: "export const same = (value: any): unknown => value;\n",
    clean: "export const same = (value: unknown): unknown => value;\n",
  },
  {
    rule: "typescript/no-extra-non-null-assertion",
    path: LIB,
    bad: "export const size = (text: string | null) => text!!.length;\n",
    clean: "export const size = (text: string | null) => text?.length;\n",
  },
  {
    rule: "typescript/no-misused-new",
    path: LIB,
    bad: "export interface Maker {\n  new (): Maker;\n}\n",
    clean: "export interface Maker {\n  make(): Maker;\n}\n",
  },
  {
    rule: "typescript/no-namespace",
    path: LIB,
    bad: "export namespace Shapes {\n  export const sides = 4;\n}\n",
    clean: "export const Shapes = { sides: 4 };\n",
  },
  {
    rule: "typescript/no-non-null-asserted-optional-chain",
    path: LIB,
    bad: "export const name = (card?: { name: string }) => card?.name!;\n",
    clean: "export const name = (card?: { name: string }) => card?.name;\n",
  },
  {
    rule: "typescript/no-require-imports",
    path: LIB,
    bad: 'const os = require("node:os");\nexport const cpus = os.cpus;\n',
    clean: 'import { cpus as count } from "node:os";\nexport const cpus = count;\n',
  },
  {
    rule: "typescript/no-this-alias",
    path: LIB,
    bad: "export class Counter {\n  count = 0;\n  reader() {\n    const self = this;\n    return () => self.count;\n  }\n}\n",
    clean:
      "export class Counter {\n  count = 0;\n  reader() {\n    return () => this.count;\n  }\n}\n",
  },
  {
    rule: "typescript/no-unnecessary-type-constraint",
    path: LIB,
    bad: "export const same = <T extends unknown>(value: T) => value;\n",
    clean: "export const same = <T>(value: T) => value;\n",
  },
  {
    rule: "typescript/no-unsafe-declaration-merging",
    path: LIB,
    bad: "export interface Card {\n  name: string;\n}\nexport class Card {}\n",
    clean: 'export class Card {\n  name = "";\n}\n',
  },
  {
    rule: "typescript/no-unsafe-function-type",
    path: LIB,
    bad: "export const same = (callback: Function) => callback;\n",
    clean: "export const same = (callback: () => void) => callback;\n",
  },
  {
    rule: "typescript/no-wrapper-object-types",
    path: LIB,
    bad: "export const same = (text: String) => text;\n",
    clean: "export const same = (text: string) => text;\n",
  },
  {
    rule: "typescript/prefer-as-const",
    path: LIB,
    bad: 'export const term = { kind: "name" as "name" };\n',
    clean: 'export const term = { kind: "name" as const };\n',
  },
  {
    rule: "typescript/triple-slash-reference",
    path: LIB,
    bad: '/// <reference path="./shapes.d.ts" />\nexport const sides = 4;\n',
    clean: "export const sides = 4;\n",
  },
  {
    rule: "no-unused-vars",
    path: LIB,
    bad: "const unused = 1;\nexport const used = 2;\n",
    clean: "export const used = 2;\n",
  },
  {
    rule: "import/no-anonymous-default-export",
    path: LIB,
    bad: "export default () => 1;\n",
    clean: "const one = () => 1;\nexport default one;\n",
  },
  {
    rule: "no-unused-expressions",
    path: LIB,
    bad: "export const log = (ready: boolean) => {\n  ready && console.log(1);\n};\n",
    clean: "export const log = (ready: boolean) => {\n  if (ready) console.log(1);\n};\n",
  },
  {
    // nestedSql.
    rule: "local/restricted-syntax",
    path: CI_SCRIPT,
    bad: inSql("SELECT ${String(Number(1))}"),
    clean: `const one = String(Number(1));\n${inSql("SELECT ${one}")}`,
  },
  {
    // joinedInPlace.
    rule: "local/restricted-syntax",
    path: CI_SCRIPT,
    bad: 'export const line = (words: string[]) => `${words.filter(Boolean).join(" ")}`;\n',
    clean: 'export const line = (words: string[]) => `${words.join(" ")}`;\n',
  },
];

const typeScriptFiles: Fixture[] = [
  {
    rule: "no-var",
    path: LIB,
    bad: "var count = 1;\nexport { count };\n",
    clean: "const count = 1;\nexport { count };\n",
    allowedAt: [SCRIPT],
  },
  {
    rule: "prefer-rest-params",
    path: LIB,
    bad: "export function count() {\n  return Array.from(arguments).length;\n}\n",
    clean: "export function count(...values: unknown[]) {\n  return values.length;\n}\n",
    allowedAt: [SCRIPT],
  },
  {
    rule: "prefer-spread",
    path: LIB,
    bad: "export const most = (values: number[]) => Math.max.apply(Math, values);\n",
    clean: "export const most = (values: number[]) => Math.max(...values);\n",
  },
  {
    rule: "prefer-const",
    path: LIB,
    bad: "export const one = () => {\n  let count = 1;\n  return count;\n};\n",
    clean: "export const one = () => {\n  const count = 1;\n  return count;\n};\n",
    allowedAt: [SCRIPT],
  },
  {
    rule: "typescript/no-floating-promises",
    path: LIB,
    bad: "export function start(run: () => Promise<void>) {\n  run();\n}\n",
    clean: "export async function start(run: () => Promise<void>) {\n  await run();\n}\n",
  },
  {
    rule: "typescript/no-floating-promises",
    path: "apps/web/app/seed.tsx",
    bad: "export function start(run: () => Promise<void>) {\n  run();\n}\n",
  },
  {
    rule: "typescript/no-misused-promises",
    path: LIB,
    bad: "export function pick(ready: Promise<boolean>) {\n  if (ready) return 1;\n  return 2;\n}\n",
    clean:
      "export async function pick(ready: Promise<boolean>) {\n  if (await ready) return 1;\n  return 2;\n}\n",
  },
  {
    rule: "typescript/await-thenable",
    path: LIB,
    bad: "export async function same(count: number) {\n  return await count;\n}\n",
    clean: "export async function same(count: Promise<number>) {\n  return await count;\n}\n",
  },
  {
    // A default covers the rest of a union: considerDefaultExhaustiveForUnions.
    rule: "typescript/switch-exhaustiveness-check",
    path: LIB,
    bad: 'export function side(face: "front" | "back") {\n  switch (face) {\n    case "front":\n      return 1;\n  }\n  return 2;\n}\n',
    clean:
      'export function side(face: "front" | "back") {\n  switch (face) {\n    case "front":\n      return 1;\n    default:\n      return 2;\n  }\n}\n',
  },
];

const BARE_PIPE =
  'import { createReadStream } from "node:fs";\nimport { createGunzip } from "node:zlib";\nexport const unzipped = (path: string) => createReadStream(path).pipe(createGunzip());\n';
const EXIT_CODE_ONLY =
  'import { expect, it } from "vitest";\nit("refuses", () => {\n  const result = { status: 1, stderr: "refused" };\n  expect(result.status).toBe(1);\n});\n';
const PRINTED_TOO =
  'import { expect, it } from "vitest";\nit("refuses", () => {\n  const result = { status: 1, stderr: "refused" };\n  expect(result.status).toBe(1);\n  expect(result.stderr).toBe("refused");\n});\n';
const NO_CACHE_HEADER = "export function GET() {\n  return Response.json({ ok: true });\n}\n";
const CACHE_HEADER =
  'export function GET() {\n  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });\n}\n';
const COMPUTED_IMPORT = "export const load = (name: string) => import(name);\n";
const TEMP_TABLE =
  'export const staging = "CREATE TEMP TABLE IF NOT EXISTS seed_rows (id integer)";\n';
const HELPER_EXPORT = "export const helper = 1;\n";

const localRules: Fixture[] = [
  ...[
    "apps/api/src/app/api/seed/route.ts",
    "apps/api/src/db/seed-endpoint.ts",
    "apps/api/src/db/search/seed-endpoint.ts",
    "apps/api/src/lib/seed-endpoint.ts",
    "apps/api/src/lib/deck/seed-endpoint.ts",
  ].map((path) => ({
    rule: "local/api-response-cache-control",
    path,
    bad: NO_CACHE_HEADER,
    clean: CACHE_HEADER,
  })),
  {
    rule: "local/api-response-cache-control",
    path: "apps/api/src/app/api/seed/route.ts",
    bad: NO_CACHE_HEADER,
    allowedAt: ["apps/api/src/app/seed/route.ts", "apps/web/app/api/seed/route.ts", LIB],
  },
  ...[LIB, "apps/web/app/seed.ts", "tools/seed.ts"].map((path) => ({
    rule: "local/no-bare-pipe",
    path,
    bad: BARE_PIPE,
    clean: 'import { z } from "zod";\nexport const count = z.string().pipe(z.coerce.number());\n',
    allowedAt: path === LIB ? ["apps/api/test/seed.ts", CI_SCRIPT] : [],
  })),
  {
    rule: "local/scryfall-image-links",
    path: LIB,
    bad: inSql("SELECT image_uris->>'normal' FROM card_printing"),
    clean: inSql("SELECT image_uris->>'grid' FROM card_printing"),
    allowedAt: ["apps/api/test/seed.ts"],
  },
  {
    rule: "local/scryfall-image-links",
    path: "apps/web/app/seed.ts",
    bad: "export const picture = (image_uris: { png: string }) => image_uris.png;\n",
    clean: "export const picture = (image_uris: { grid: string }) => image_uris.grid;\n",
  },
  {
    rule: "local/public-env",
    path: "apps/web/app/seed.ts",
    bad: "export const key = process.env.NEXT_PUBLIC_MAPS_KEY;\n",
    clean: "export const site = process.env.NEXT_PUBLIC_SITE_URL;\n",
  },
  {
    rule: "local/public-env",
    path: LIB,
    bad: 'export const name = "NEXT_PUBLIC_DATABASE_URL";\n',
    allowedAt: ["apps/api/test/seed.ts"],
  },
  ...[LIB, "apps/web/app/seed.ts", "tools/seed.ts", "apps/api/src/imports/seed.ts"].map((path) => ({
    rule: "local/restricted-syntax",
    path,
    bad: COMPUTED_IMPORT,
    clean: 'export const load = () => import("node:os");\n',
    allowedAt: path === LIB ? ["apps/api/test/seed.ts", CI_SCRIPT] : [],
  })),
  {
    // An override's option replaces the option before it: the base selectors still hold
    // where a later override sets its own.
    rule: "local/restricted-syntax",
    path: "apps/api/src/imports/seed.ts",
    bad: inSql("SELECT ${String(Number(1))}"),
  },
  ...["CREATE TEMP TABLE IF NOT EXISTS", "CREATE TEMPORARY TABLE IF NOT EXISTS"].flatMap((text) =>
    ["apps/api/src/lib/seed.ts", "apps/api/src/db/seed.ts", "apps/api/src/imports/seed.ts"].map(
      (path) => ({
        rule: "local/restricted-syntax",
        path,
        bad: `export const staging = "${text} seed_rows (id integer)";\n`,
        clean: 'export const staging = "CREATE TABLE seed_rows (id integer)";\n',
      }),
    ),
  ),
  {
    rule: "local/restricted-syntax",
    path: "apps/api/src/db/seed.ts",
    bad: inSql("COPY seed_rows FROM STDIN"),
    allowedAt: ["apps/api/src/db/staging.ts", "apps/api/src/tools/seed.ts"],
  },
  {
    rule: "local/restricted-syntax",
    path: "apps/api/src/db/seed.ts",
    bad: TEMP_TABLE,
    allowedAt: ["apps/api/src/db/staging.ts", "apps/api/src/app/seed.ts"],
  },
  ...[
    "apps/api/src/app/seed/page.tsx",
    "apps/api/src/app/layout.tsx",
    "apps/web/app/page.tsx",
    "apps/web/app/seed/template.tsx",
    "apps/web/app/seed/default.tsx",
  ].map((path) => ({
    rule: "local/restricted-syntax",
    path,
    bad: HELPER_EXPORT,
    clean:
      'export const metadata = { title: "Seed" };\nexport default function Page() {\n  return null;\n}\n',
    allowedAt: path === "apps/web/app/page.tsx" ? ["apps/web/app/seed/shops.tsx"] : [],
  })),
  ...[
    "export function helper() {\n  return 1;\n}\n",
    "const helper = 1;\nexport { helper };\n",
    "export const { helper } = { helper: 1 };\n",
    'export * from "./shops";\n',
    "export type Helper = string;\n",
  ].map((bad) => ({ rule: "local/restricted-syntax", path: "apps/web/app/seed/page.tsx", bad })),
  {
    // The export and the import are each reported.
    rule: "local/restricted-syntax",
    path: "apps/web/app/seed/page.tsx",
    bad: COMPUTED_IMPORT,
    reports: twice("local/restricted-syntax"),
  },
  ...[API_TEST, "apps/api/test/dev/seed.test.tsx", WEB_TEST].map((path) => ({
    rule: "local/restricted-syntax",
    path,
    bad: HELPER_EXPORT,
    clean:
      'import { expect, it } from "vitest";\nit("adds", () => {\n  expect(1 + 1).toBe(2);\n});\n',
    allowedAt: path === API_TEST ? ["apps/api/test/seed.ts"] : [],
  })),
  {
    rule: "local/restricted-syntax",
    path: WEB_TEST,
    bad: COMPUTED_IMPORT,
    reports: twice("local/restricted-syntax"),
  },
  ...[API_TEST, WEB_TEST, "apps/api/test/dev/seed.test.ts"].map((path) => ({
    rule: "local/exit-code-only",
    path,
    bad: EXIT_CODE_ONLY,
    clean: PRINTED_TOO,
  })),
];

const GLOBALS: [ban: string, bad: string, clean: string][] = [
  [
    "fetch",
    'export const page = () => fetch("https://example.com");\n',
    "export type Fetch = typeof fetch;\n",
  ],
  [
    "XMLHttpRequest",
    "export const request = () => new XMLHttpRequest();\n",
    "export type Request = XMLHttpRequest;\n",
  ],
  [
    "EventSource",
    'export const events = () => new EventSource("https://example.com");\n',
    "export type Events = EventSource;\n",
  ],
  [
    "navigator.sendBeacon",
    'export const beacon = () => navigator.sendBeacon("https://example.com");\n',
    "export const agent = () => navigator.userAgent;\n",
  ],
];

const restrictedGlobals: Fixture[] = [
  ...GLOBALS.flatMap(([ban, bad, clean]) =>
    [LIB, "tools/seed.ts"].map((path) => ({
      rule: "local/restricted-globals",
      ban,
      path,
      bad,
      clean,
      allowedAt:
        path === LIB
          ? [
              "apps/api/src/lib/http-client/index.ts",
              "apps/web/app/seed.ts",
              "apps/api/test/seed.ts",
            ]
          : [],
    })),
  ),
  {
    rule: "local/restricted-globals",
    ban: "fetch",
    path: LIB,
    bad: 'export const page = () => globalThis.fetch("https://example.com");\n',
  },
];

const restrictedProperties: Fixture[] = ["argv", "exit", "exitCode"].map((property) => ({
  rule: "no-restricted-properties",
  ban: `process.${property}`,
  path: "apps/api/src/imports/seed.ts",
  bad: `export const taken = process.${property};\n`,
  clean: "export const taken = process.pid;\n",
  allowedAt: ["apps/api/src/imports/command.ts", LIB],
}));

// Each table, column and filter one module owns: by the name the schema exports it under,
// and by its name in SQL text.
const dbBoundaries: Fixture[] = [
  ...[
    ["importRun", "apps/api/src/db/import-run.ts"],
    ["importStatus", "apps/api/src/tools/check-stock.ts"],
    ["cardPrice", "apps/api/src/db/prices.ts"],
    ["stockLine", "apps/api/src/db/stock.ts"],
    ["stockArrival", "apps/api/src/tools/check-stock.ts"],
    ["droppedStockLine", "apps/api/src/db/stock.ts"],
    ["shopClick", "apps/api/src/db/clicks.ts"],
    ["moxfieldPace", "apps/api/src/lib/moxfield/pace.ts"],
  ].flatMap(([name = "", owner = ""]) =>
    [LIB, "tools/seed.ts"].map((path) => ({
      rule: "local/db-boundaries",
      ban: name,
      path,
      bad: schema(name),
      clean: schema("cardPrinting"),
      allowedAt: path === LIB ? [owner, "apps/api/src/db/schema.ts", "apps/api/test/seed.ts"] : [],
    })),
  ),
  ...[
    ["import_run", "apps/api/src/db/import-run.ts"],
    ["card_price", "apps/api/src/db/prices.ts"],
    ["stock_line", "apps/api/src/db/stock.ts"],
    ["dropped_stock_line", "apps/api/src/db/stock.ts"],
    ["stock_arrival", "apps/api/src/db/stock.ts"],
    ["shop_click", "apps/api/src/db/clicks.ts"],
    ["moxfield_pace", "apps/api/src/lib/moxfield/pace.ts"],
  ].map(([table = "", owner = ""]) => ({
    rule: "local/db-boundaries",
    ban: table,
    path: LIB,
    bad: inSql(`SELECT count(*) FROM ${table}`),
    clean: inSql("SELECT count(*) FROM card_printing"),
    allowedAt: [owner],
  })),
  ...[
    ["cardPrinting", "contentWarning", SEARCH],
    ["cardPrinting", "missingSince", "apps/api/src/app/seed.ts"],
    ["shop", "listed", SEARCH],
    ["shop", "listed", "apps/api/src/app/seed.ts"],
    ["cardPrinting", "oracleId", SEARCH],
  ].map(([table = "", name = "", path = ""]) => ({
    rule: "local/db-boundaries",
    ban: `${table}.${name}`,
    path,
    bad: column(table, name),
    clean: column(table, "id"),
    allowedAt: [
      path === SEARCH && name === "oracleId"
        ? "apps/api/src/db/search/tags.ts"
        : "apps/api/src/db/search/dev-stock.ts",
      LIB,
    ],
  })),
  ...[
    ["cardSet", "iconSvgUri"],
    ["cardSymbol", "svgUri"],
  ].map(([table = "", name = ""]) => ({
    rule: "local/db-boundaries",
    ban: `${table}.${name}`,
    path: "apps/api/src/app/seed.ts",
    bad: column(table, name),
    allowedAt: [SEARCH, LIB],
  })),
  ...[
    ["content_warning", "SELECT id FROM card_printing WHERE content_warning", SEARCH],
    ["missing_since", "SELECT id FROM card_printing WHERE missing_since IS NULL", SEARCH],
    ["listed", "SELECT id FROM shop WHERE listed", "apps/api/src/app/seed.ts"],
    ["icon_svg_uri", "SELECT icon_svg_uri FROM card_set", "apps/api/src/app/seed.ts"],
    ["svg_uri", "SELECT svg_uri FROM card_symbol", "apps/api/src/app/seed.ts"],
    ["oracle_id", "SELECT oracle_id FROM card_printing", SEARCH],
  ].map(([column = "", text = "", path = ""]) => ({
    rule: "local/db-boundaries",
    ban: column,
    path,
    bad: inSql(text),
    allowedAt: [LIB],
  })),
  {
    // A set's missing_since is not a printing's.
    rule: "local/db-boundaries",
    ban: "missing_since",
    path: SEARCH,
    bad: inSql("SELECT id FROM card_printing WHERE card_printing.missing_since IS NULL"),
    clean: inSql("SELECT code FROM card_set WHERE card_set.missing_since IS NULL"),
  },
];

// options.reportUnusedDisableDirectives: a suppression that suppresses nothing is reported.
const settings: Fixture[] = [
  {
    rule: NO_RULE,
    path: LIB,
    bad: "// oxlint-disable-next-line no-var\nexport const count = 1;\n",
    clean: "// oxlint-disable-next-line no-var\nvar count = 1;\nexport { count };\n",
  },
];

export const FIXTURES: Fixture[] = [
  ...everyFile,
  ...typeScriptFiles,
  ...localRules,
  ...restrictedGlobals,
  ...restrictedProperties,
  ...dbBoundaries,
  ...settings,
];

// Rules on trial (CANDIDATES in oxlint.config.ts): reported only when LINT_CANDIDATES=1.
const candidate = ([rule = "", bad = ""]: string[]): Fixture => ({ rule, path: CI_SCRIPT, bad });
export const CANDIDATE_FIXTURES: Fixture[] = [
  ["for-direction", "for (let i = 0; i < 10; i--) console.log(i);\nexport {};\n"],
  ["no-compare-neg-zero", "export const isZero = (count: number) => count === -0;\n"],
  [
    "no-cond-assign",
    "export function pick(a: number, b: number) {\n  if (a = b) return 1;\n  return 2;\n}\n",
  ],
  ["no-constant-condition", "export function pick() {\n  if (1) return 1;\n  return 2;\n}\n"],
  ["no-debugger", "export function stop() {\n  debugger;\n}\n"],
  [
    "no-dupe-else-if",
    "export function pick(a: number) {\n  if (a === 1) return 1;\n  else if (a === 1) return 2;\n  return 3;\n}\n",
  ],
  [
    "no-duplicate-case",
    "export function pick(a: number) {\n  switch (a) {\n    case 1:\n      return 1;\n    case 1:\n      return 2;\n    default:\n      return 3;\n  }\n}\n",
  ],
  ["no-empty-character-class", "export const pattern = /abc[]/;\n"],
  ["no-empty-pattern", "export function one({}: { count: number }) {\n  return 1;\n}\n"],
  ["no-eval", "export const run = (code: string): unknown => eval(code);\n"],
  [
    "no-ex-assign",
    "export function attempt(run: () => void) {\n  try {\n    run();\n  } catch (error) {\n    error = 1;\n    console.log(error);\n  }\n}\n",
  ],
  ["no-global-assign", "Object = null as never;\nexport {};\n"],
  ["no-invalid-regexp", 'export const pattern = new RegExp("[");\n'],
  ["no-loss-of-precision", "export const count = 9007199254740993;\n"],
  ["no-misleading-character-class", "export const pattern = /[\u{1F44D}\u{1F3FD}]/u;\n"],
  [
    "no-self-assign",
    "export function same(count: number) {\n  count = count;\n  return count;\n}\n",
  ],
  ["no-sparse-arrays", "export const list = [1, , 2];\n"],
  ["no-unassigned-vars", "let count: number | undefined;\nexport const read = () => count;\n"],
  ["no-unreachable", 'export function one() {\n  return 1;\n  console.log("after");\n}\n'],
  [
    "no-unsafe-finally",
    "export function one() {\n  try {\n    return 1;\n  } finally {\n    return 2;\n  }\n}\n",
  ],
  ["no-unused-labels", "export function once() {\n  outer: for (;;) {\n    break;\n  }\n}\n"],
  ["no-unused-private-class-members", "export class Counter {\n  #count = 1;\n}\n"],
  ["no-useless-backreference", "export const pattern = /(a)|\\1b/;\n"],
  ["require-yield", "export function* numbers() {\n  return 1;\n}\n"],
  [
    "unicorn/no-invalid-fetch-options",
    'export const page = () => fetch("https://example.com", { method: "GET", body: "a" });\n',
  ],
  [
    "unicorn/no-invalid-remove-event-listener",
    'export const stop = (target: EventTarget, heard: () => void) =>\n  target.removeEventListener("click", heard.bind(null));\n',
  ],
  [
    "oxc/bad-char-at-comparison",
    'export const starts = (text: string) => text.charAt(0) === "ab";\n',
  ],
  ["oxc/bad-match-all-arg", "export const found = (text: string) => text.matchAll(/a/);\n"],
  [
    "oxc/bad-min-max-func",
    "export const held = (count: number) => Math.max(Math.min(count, 100), 200);\n",
  ],
  [
    "oxc/bad-replace-all-arg",
    'export const swapped = (text: string) => text.replaceAll(/a/, "b");\n',
  ],
  ["oxc/const-comparisons", "export const between = (count: number) => count > 5 && count < 3;\n"],
  ["oxc/erasing-op", "export const none = (count: number) => count * 0;\n"],
  ["oxc/missing-throw", 'export function fail() {\n  new Error("failed");\n}\n'],
  ["oxc/number-arg-out-of-range", "export const text = (count: number) => count.toString(1);\n"],
  ["oxc/uninvoked-array-callback", "export const ones = new Array(3).map(() => 1);\n"],
  [
    "typescript/no-array-delete",
    "export const drop = (list: number[]) => {\n  delete list[0];\n};\n",
  ],
  [
    "typescript/no-for-in-array",
    "export const show = (list: number[]) => {\n  for (const index in list) console.log(index);\n};\n",
  ],
  ["typescript/no-implied-eval", 'setTimeout("stop()", 10);\nexport {};\n'],
  ["typescript/no-unsafe-unary-minus", "export const negative = (text: string) => -text;\n"],
]
  .map(candidate)
  .concat({
    rule: "vitest/valid-expect",
    path: API_TEST,
    bad: 'import { expect, it } from "vitest";\nit("adds", () => {\n  expect(1 + 1);\n});\n',
    clean:
      'import { expect, it } from "vitest";\nit("adds", () => {\n  expect(1 + 1, "the sum").toBe(2);\n});\n',
  });

const NETWORK: Record<string, string> = Object.fromEntries(
  ["http", "https", "http2", "tls", "net", "undici"]
    .flatMap((name) => [name, `node:${name}`])
    .map((name) => [name, `import * as $ from "${name}";`]),
);
const UNDICI_PARTS = { "undici/**": 'import { Agent as $ } from "undici/types";' };
const MOXFIELD = {
  "**/moxfield": 'import { send as $ } from "../http-client/moxfield";',
  "**/moxfield.*": 'import { send as $ } from "@/lib/http-client/moxfield.ts";',
};
const MOXFIELD_TYPE =
  'import type { Reply } from "../http-client/moxfield";\nexport type Kept = Reply;';
const HTTP_CLIENT = Object.fromEntries(
  ["http", "node:http"].flatMap((name) =>
    ["default", "Agent", "ClientRequest", "get", "globalAgent", "request"].map((part) => [
      `${name}#${part}`,
      part === "default" ? `import $ from "${name}";` : `import { ${part} as $ } from "${name}";`,
    ]),
  ),
);
const withoutHttp = Object.fromEntries(
  Object.entries(NETWORK).filter(([name]) => name !== "http" && name !== "node:http"),
);
const COMMAND = {
  "node:util#parseArgs": 'import { parseArgs as $ } from "node:util";',
  postgres: 'import $ from "postgres";',
  "@/db/client": 'import { db as $ } from "@/db/client";',
  "**/db/client": 'import { db as $ } from "../db/client";',
};
const SOCKET = 'import { connect as dial } from "node:net";\nexport const open = dial;';

export const IMPORT_BANS: ImportBans[] = [
  ...[LIB, "tools/seed.ts", "apps/api/src/app/seed.ts"].map((path) => ({
    path,
    banned: { ...NETWORK, ...UNDICI_PARTS, ...MOXFIELD },
    allowed: [
      MOXFIELD_TYPE,
      'import { parseArgs } from "node:util";\nexport const read = parseArgs;',
    ],
  })),
  {
    path: "apps/api/src/lib/http-client/moxfield.ts",
    banned: {},
    allowed: [SOCKET, MOXFIELD_TYPE],
  },
  {
    path: "apps/api/src/lib/moxfield/deck.ts",
    banned: { ...NETWORK, ...UNDICI_PARTS },
    allowed: ['import { send } from "../http-client/moxfield";\nexport const call = send;'],
  },
  ...[
    "apps/api/src/lib/http-client/scryfall-transport.ts",
    "apps/api/src/db/search/daemon-connection.ts",
  ].map((path) => ({ path, banned: MOXFIELD, allowed: [SOCKET, MOXFIELD_TYPE] })),
  {
    path: "apps/api/src/tools/dev-assets-server.ts",
    banned: { ...withoutHttp, ...HTTP_CLIENT, ...UNDICI_PARTS, ...MOXFIELD },
    allowed: ['import { createServer } from "node:http";\nexport const serve = createServer;'],
  },
  {
    path: "apps/api/src/imports/seed.ts",
    banned: { ...COMMAND, ...NETWORK, ...UNDICI_PARTS, ...MOXFIELD },
    allowed: ['import { inspect } from "node:util";\nexport const show = inspect;'],
  },
  {
    path: "apps/api/src/imports/command.ts",
    banned: { ...NETWORK, ...UNDICI_PARTS, ...MOXFIELD },
    allowed: [
      'import { parseArgs } from "node:util";\nimport postgres from "postgres";\nexport const used = [parseArgs, postgres];',
    ],
  },
  {
    path: "apps/web/app/seed.ts",
    banned: {
      "@localcardboard/api": 'import * as $ from "@localcardboard/api";',
      "@localcardboard/api/**": 'import * as $ from "@localcardboard/api/src/lib/contract";',
      "**/../api/**": 'import * as $ from "../../api/src/lib/contract";',
      "**/apps/api/**": 'import * as $ from "../../../apps/api/src/lib/contract";',
      "**/docs/api/**": 'import * as $ from "../../../docs/api/contract";',
      ...Object.fromEntries(
        ["drizzle-orm", "pg", "pg-copy-streams", "postgres"].flatMap((name) => [
          [name, `import * as $ from "${name}";`],
          [`${name}/**`, `import * as $ from "${name}/lib/index";`],
        ]),
      ),
    },
    allowed: [
      'import type { CardSearchResponse } from "@localcardboard/contracts";\nexport type Reply = CardSearchResponse;',
      SOCKET,
    ],
  },
  { path: WEB_TEST.replace(".test", ""), banned: { pg: 'import * as $ from "pg";' } },
];
