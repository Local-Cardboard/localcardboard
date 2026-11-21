import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// oxlint.config.ts holds every import to the shared code the Scryfall and MTGJSON
// imports share: HTTP through createHttpClient, the command line through
// runImportCommand, staging through src/db/staging.ts.

const HTTP = expect.stringContaining("Fetch through createHttpClient (src/lib/http-client.ts)");
const COMMAND = expect.stringContaining("Go through runImportCommand (src/imports/command.ts)");
const STAGING = expect.stringContaining("Stage rows through src/db/staging.ts");

const globalFetch = [
  'export const get = () => fetch("https://api.scryfall.com/sets");',
  // The way a second client would copy http-client.ts.
  "export const pick = (options: { fetch?: typeof fetch }) => options.fetch ?? fetch;",
  'export const get = () => globalThis.fetch("https://mtgjson.com/api/v5/Meta.json");',
];
const otherFetch = [
  "export type Options = { fetch?: typeof fetch };",
  "export const call = (fetch: (url: string) => void) => fetch('x');",
  "export const take = (options: { fetch?: typeof fetch }) => options.fetch;",
];
const localFetch = 'export const get = () => fetch("http://127.0.0.1:3000/");';
const ownCommandLine = [
  'import { parseArgs } from "node:util";\nparseArgs({ options: {} });',
  'import { connectForImport } from "@/db/client";\nconnectForImport();',
  'import { connectForImport } from "../db/client";\nconnectForImport();',
  'import postgres from "postgres";\npostgres("postgres:///x");',
  "export const path = process.argv[2];",
  'console.error("failed");\nprocess.exit(1);',
  "process.exitCode = 1;",
];
const commandLine =
  'import { parseArgs } from "node:util";\nparseArgs({ options: {} });\nprocess.exit(1);';
const restOfUtil = 'import { styleText } from "node:util";\nconsole.log(styleText("red", "x"));';
const ownStaging = [
  "export const make = (name: string) => sql.raw(`CREATE TEMPORARY TABLE IF NOT EXISTS ${name} (key text)`);",
  'export const make = () => sql.raw("CREATE TEMP TABLE IF NOT EXISTS staged (key text)");',
  "export const fill = (client: Sql, name: string) => client`COPY ${client(name)} (key) FROM STDIN`;",
];
const workTable = [
  "export const work = sql`",
  "  CREATE TEMPORARY TABLE price_grouped ON COMMIT DROP AS SELECT 1`;",
  'export const note = "a copy of each stock line";',
].join("\n");

const cases = [
  ...globalFetch.flatMap((code) => [
    { path: "src/lib/mtgjson/files.ts", code },
    { path: "src/imports/prices.ts", code },
  ]),
  ...otherFetch.map((code) => ({ path: "src/lib/scryfall/search.ts", code })),
  { path: "src/lib/http-client.ts", code: localFetch },
  { path: "src/tools/dev-server.ts", code: localFetch },
  ...ownCommandLine.map((code) => ({ path: "src/imports/stock.ts", code })),
  { path: "src/imports/command.ts", code: commandLine },
  { path: "src/imports/prices.ts", code: restOfUtil },
  ...ownStaging.map((code) => ({ path: "src/db/prices.ts", code })),
  { path: "src/db/prices.ts", code: workTable },
  { path: "src/db/staging.ts", code: ownStaging[2]! },
];
const results = await lintAs(cases);

// What linting the text as that file's says, one finding a line.
function errors(path: string, code: string): string[] {
  const n = cases.findIndex((one) => one.path === path && one.code === code);
  return results[n]!.map((finding) => finding.text);
}

describe("HTTP from the server code", () => {
  it.each(globalFetch)("refuses the global fetch outside createHttpClient: %s", (code) => {
    expect(errors("src/lib/mtgjson/files.ts", code)).toEqual([HTTP]);
    expect(errors("src/imports/prices.ts", code)).toEqual([HTTP]);
  });

  it.each(otherFetch)("allows a fetch that isn't the global one, and its type: %s", (code) => {
    expect(errors("src/lib/scryfall/search.ts", code)).toEqual([]);
  });

  it("allows it in createHttpClient, and in the dev tools that wait on a local page", () => {
    expect(errors("src/lib/http-client.ts", localFetch)).toEqual([]);
    expect(errors("src/tools/dev-server.ts", localFetch)).toEqual([]);
  });
});

describe("an import's command line", () => {
  it.each(ownCommandLine)("refuses one of its own: %s", (code) => {
    expect(errors("src/imports/stock.ts", code)).toEqual([COMMAND]);
  });

  it("allows it in runImportCommand", () => {
    expect(errors("src/imports/command.ts", commandLine)).toEqual([]);
  });

  it("allows the rest of node:util", () => {
    expect(errors("src/imports/prices.ts", restOfUtil)).toEqual([]);
  });
});

describe("staging", () => {
  it.each(ownStaging)("refuses a staging table or COPY of its own: %s", (code) => {
    expect(errors("src/db/prices.ts", code)).toEqual([STAGING]);
  });

  it("allows a work table a merge makes and drops, and the word copy in text", () => {
    expect(errors("src/db/prices.ts", workTable)).toEqual([]);
  });

  it("allows both in src/db/staging.ts", () => {
    expect(errors("src/db/staging.ts", ownStaging[2]!)).toEqual([]);
  });
});
