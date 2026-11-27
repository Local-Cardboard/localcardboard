import { describe, expect, it } from "vitest";
import { runCommand } from "./command";

// The command itself, its request answered by the fake Scryfall (test/fake-downloads.ts).
// Each takes a second or two to start.
describe("npm run scryfall:get", { timeout: 30_000 }, () => {
  const get = (args: string[]) => runCommand("src/tools/scryfall-get.ts", args, { downloads: {} });

  it("prints Scryfall's answer as it came", async () => {
    const ran = await get(["https://api.scryfall.com/symbology"]);
    expect(ran).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(ran.stdout)).toMatchObject({ object: "list" });
  });

  it.each([
    [
      ["https://mtgjson.com/api/v5/Meta.json"],
      "https://mtgjson.com/api/v5/Meta.json isn't one of Scryfall's addresses",
    ],
    [[], "give one Scryfall address"],
    [
      ["https://api.scryfall.com/sets", "https://api.scryfall.com/symbology"],
      "give one Scryfall address",
    ],
  ])("sends nothing for %j", async (args, problem) => {
    expect(await get(args)).toEqual({
      status: 1,
      stdout: "",
      stderr: `scryfall:get: ${problem}\n`,
    });
  });
});
