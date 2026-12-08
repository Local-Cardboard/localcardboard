import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// A database that doesn't exist, so a command that went on past its arguments would
// fail with another message than the one expected, and write nothing.
const NO_DATABASE = "postgresql:///lcb_no_such_database";

type Case = [args: string[], error: string];

function run(script: string, args: string[]) {
  return new Promise<{ status: number; out: string; error: string }>((done) => {
    execFile(
      resolve("node_modules/.bin/tsx"),
      [resolve(script), ...args],
      { env: { ...process.env, DATABASE_URL: NO_DATABASE } },
      (failure, out, error) => done({ status: Number(failure?.code ?? 0), out, error }),
    );
  });
}

async function expectRefusals(script: string, cases: Case[]) {
  const ran = await Promise.all(cases.map(([args]) => run(script, args)));
  expect(ran).toEqual(cases.map(([, error]) => ({ status: 1, out: "", error: `${error}\n` })));
}

const UNKNOWN_HELP_SEARCH =
  "Unknown option '--help'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"--help\"";
const PLACE =
  "--place takes a latitude from -90 to 90 and a longitude from -180 to 180, such as 36.154,-95.9928";

// Each test starts its command a few times at once, about half a second each.
describe("a wrong flag or flag value", { timeout: 15_000 }, () => {
  it("npm run search refuses a wrong flag, a --hide that isn't a tag ID, a place not on the earth and a page before the first", async () => {
    await expectRefusals("src/db/search/command.ts", [
      [["--help", "bolt"], `search: ${UNKNOWN_HELP_SEARCH}`],
      [["--hide", "zzz", "art:squirrel"], "search: --hide takes a Scryfall tag ID, not zzz"],
      [["--place", "999,999", "--miles", "10", "bolt"], `search: ${PLACE}, not 999,999`],
      [["--place", ",", "--miles", "10", "bolt"], `search: ${PLACE}, not ,`],
      [["--page", "0", "bolt"], "search: page 0 of 175 cards isn't a page"],
      [["--page", "every", "bolt"], "search: --page takes a page number from 1, or all, not every"],
    ]);
  });

  it("npm run deck refuses a place not on the earth", async () => {
    await expectRefusals("src/lib/deck/command.ts", [
      [
        ["--paste", "no-such-deck.txt", "--place", "100,2", "--miles", "5"],
        `deck: ${PLACE}, not 100,2`,
      ],
    ]);
  });

  it("npm run dev-stock takes no arguments", async () => {
    await expectRefusals("src/db/search/dev-stock.ts", [
      [["--help"], "dev-stock: Unknown option '--help'"],
      [
        ["extra"],
        "dev-stock: Unexpected argument 'extra'. This command does not take positional arguments",
      ],
    ]);
  });

  it("npm run side-by-side refuses a wrong flag", async () => {
    await expectRefusals("src/tools/side-by-side.ts", [
      [["--help"], "side-by-side: Unknown option '--help'"],
    ]);
  });

  // No case gives a query, so a command that went on would ask Scryfall nothing.
  it("npm run scryfall:search refuses a wrong flag or value, and no query", async () => {
    await expectRefusals("src/tools/scryfall-search.ts", [
      [[], "scryfall:search: give at least one query"],
      [["--help"], `scryfall:search: ${UNKNOWN_HELP_SEARCH}`],
      [["--unique", "bogus"], "scryfall:search: --unique takes cards, art or prints, not bogus"],
      [["--names", "abc"], "scryfall:search: --names takes a whole number from 0, or all, not abc"],
    ]);
  });
});
