import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// eslint.config.mjs holds every import to the shared code the Scryfall and MTGJSON
// imports share: HTTP through createHttpClient, the command line through
// runImportCommand, staging through src/db/staging.ts. Without the type-aware rules,
// as in eslint-exports.test.ts.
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

// What linting the text as that file's says, one message a line.
async function errors(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  const fatal = result!.messages.find((message) => message.fatal);
  if (fatal) throw new Error(`${filePath} didn't parse: ${fatal.message}`);
  return result!.messages.map((message) => message.message);
}

const HTTP = expect.stringContaining("Fetch through createHttpClient (src/lib/http-client.ts)");
const COMMAND = expect.stringContaining("Go through runImportCommand (src/imports/command.ts)");
const STAGING = expect.stringContaining("Stage rows through src/db/staging.ts");

describe("HTTP from the server code", () => {
  it.each([
    'export const get = () => fetch("https://api.scryfall.com/sets");',
    // The way a second client would copy http-client.ts.
    "export const pick = (options: { fetch?: typeof fetch }) => options.fetch ?? fetch;",
    'export const get = () => globalThis.fetch("https://mtgjson.com/api/v5/Meta.json");',
  ])("refuses the global fetch outside createHttpClient: %s", async (code) => {
    expect(await errors("src/lib/mtgjson/files.ts", code)).toEqual([HTTP]);
    expect(await errors("src/imports/prices.ts", code)).toEqual([HTTP]);
  });

  it.each([
    "export type Options = { fetch?: typeof fetch };",
    "export const call = (fetch: (url: string) => void) => fetch('x');",
    "export const take = (options: { fetch?: typeof fetch }) => options.fetch;",
  ])("allows a fetch that isn't the global one, and its type: %s", async (code) => {
    expect(await errors("src/lib/scryfall/search.ts", code)).toEqual([]);
  });

  it("allows it in createHttpClient, and in the dev tools that wait on a local page", async () => {
    const code = 'export const get = () => fetch("http://127.0.0.1:3000/");';
    expect(await errors("src/lib/http-client.ts", code)).toEqual([]);
    expect(await errors("src/tools/dev-server.ts", code)).toEqual([]);
  });
});

describe("an import's command line", () => {
  it.each([
    'import { parseArgs } from "node:util";\nparseArgs({ options: {} });',
    'import { connectForImport } from "@/db/client";\nconnectForImport();',
    'import { connectForImport } from "../db/client";\nconnectForImport();',
    'import postgres from "postgres";\npostgres("postgres:///x");',
    "export const path = process.argv[2];",
    'console.error("failed");\nprocess.exit(1);',
    "process.exitCode = 1;",
  ])("refuses one of its own: %s", async (code) => {
    expect(await errors("src/imports/stock.ts", code)).toEqual([COMMAND]);
  });

  it("allows it in runImportCommand", async () => {
    const code =
      'import { parseArgs } from "node:util";\nparseArgs({ options: {} });\nprocess.exit(1);';
    expect(await errors("src/imports/command.ts", code)).toEqual([]);
  });

  it("allows the rest of node:util", async () => {
    const code = 'import { styleText } from "node:util";\nconsole.log(styleText("red", "x"));';
    expect(await errors("src/imports/prices.ts", code)).toEqual([]);
  });
});

describe("staging", () => {
  it.each([
    "export const make = (name: string) => sql.raw(`CREATE TEMPORARY TABLE IF NOT EXISTS ${name} (key text)`);",
    'export const make = () => sql.raw("CREATE TEMP TABLE IF NOT EXISTS staged (key text)");',
    "export const fill = (client: Sql, name: string) => client`COPY ${client(name)} (key) FROM STDIN`;",
  ])("refuses a staging table or COPY of its own: %s", async (code) => {
    expect(await errors("src/db/prices.ts", code)).toEqual([STAGING]);
  });

  it("allows a work table a merge makes and drops, and the word copy in text", async () => {
    const code = [
      "export const work = sql`",
      "  CREATE TEMPORARY TABLE price_grouped ON COMMIT DROP AS SELECT 1`;",
      'export const note = "a copy of each stock line";',
    ].join("\n");
    expect(await errors("src/db/prices.ts", code)).toEqual([]);
  });

  it("allows both in src/db/staging.ts", async () => {
    const code =
      "export const fill = (client: Sql, name: string) => client`COPY ${client(name)} (key) FROM STDIN`;";
    expect(await errors("src/db/staging.ts", code)).toEqual([]);
  });
});
