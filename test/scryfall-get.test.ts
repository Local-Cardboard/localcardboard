import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { runCommand } from "./command";
import { fixtureSymbolList } from "./scryfall-fixtures";

// The command itself, its request answered by the fake Scryfall (test/fake-downloads.ts),
// or refused, with no fake, by the tests' refusal. Each takes a second or two to start.
describe("npm run scryfall:get", { timeout: 30_000 }, () => {
  const script = "src/tools/scryfall-get.ts";
  const get = (args: string[]) => runCommand(script, args, { downloads: {} });

  // Run with the fake, its turns taken in a folder of the test's own, where the last turn
  // a run took is left, and each request the fake gets logged.
  async function getCounted(args: string[]) {
    const folder = await mkdtemp(join(tmpdir(), "scryfall-get-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    const pace = join(folder, "pace");
    const requestLog = join(folder, "requests.jsonl");
    const ran = await runCommand(script, args, {
      downloads: {},
      env: { FAKE_SCRYFALL_PACE: pace, FAKE_REQUEST_LOG: requestLog },
    });
    const logged = await readFile(requestLog, "utf8").catch(() => "");
    const turnsLeft = await readdir(pace).catch(() => []);
    return {
      ran,
      requests: logged.split("\n").filter(Boolean).length,
      tookATurn: turnsLeft.some((name) => name.startsWith("turn-")),
    };
  }

  it.each([
    [[]],
    [["--accept", "text/html, application/json;q=0.9, */*;q=0.8"]],
    [["--accept", "text/html;\tq=0.9"]],
  ])("prints Scryfall's answer as it came, sent with %j in one turn", async (accept) => {
    const { ran, requests, tookATurn } = await getCounted([
      ...accept,
      "https://api.scryfall.com/symbology",
    ]);
    expect(ran).toEqual({
      status: 0,
      stderr: "",
      stdout: JSON.stringify({ object: "list", has_more: false, data: fixtureSymbolList.data }),
    });
    expect({ requests, tookATurn }).toEqual({ requests: 1, tookATurn: true });
  });

  it("prints the HTTP 404 status and body on stderr in one turn and exits 1", async () => {
    const url = "https://api.scryfall.com/cards/named?exact=ornithopterr";
    expect(await getCounted([url])).toEqual({
      ran: { status: 1, stdout: "", stderr: `scryfall:get: ${url}: HTTP 404\nnot found\n` },
      requests: 1,
      tookATurn: true,
    });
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

  // node:http refuses these in a header, and the client would wait and try each again.
  it.each([
    ["text/html\r\nX-Test: 1", "U+000D"],
    ["text/html\u007f", "U+007F"],
    ["text/✓", "U+2713"],
  ])("refuses --accept %j before its turn", async (accept, character) => {
    const args = ["--accept", accept, "https://api.scryfall.com/symbology"];
    const refused = {
      status: 1,
      stdout: "",
      stderr:
        `scryfall:get: --accept ${JSON.stringify(accept)} can't be sent as an Accept header: ` +
        `it holds ${character}\n`,
    };
    expect({
      underRefusal: await runCommand(script, args),
      withFake: await getCounted(args),
    }).toEqual({
      underRefusal: refused,
      withFake: { ran: refused, requests: 0, tookATurn: false },
    });
  });
});
