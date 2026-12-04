import { describe, expect, it } from "vitest";
import { readRepoFile, repoFiles, scan } from "./repo-files";

const THIS_FILE = "test/moxfield-fences.test.ts";
const TRANSPORT = "src/lib/http-client/moxfield.ts";
const CALLER = "src/lib/moxfield/deck.ts";
const SCRYFALL_TRANSPORT = "src/lib/http-client/scryfall-transport.ts";
const PROBE_SERVER = "src/tools/agent-inventory/probe-server.ts";
const AGENT_MCP = "src/tools/agent-inventory/mcp.ts";

const files = repoFiles.filter((path) => path !== THIS_FILE);
const underSrcOrTest = files.filter((path) => /^(?:src|test)\//.test(path));
const sources = underSrcOrTest.filter((path) => /\.[cm]?[jt]sx?$/.test(path));

function namedOutside(paths: string[], pattern: RegExp, allowed: string[]): string[] {
  return paths.filter((path) => !allowed.includes(path) && pattern.test(readRepoFile(path)));
}

const uses = (path: string, source: string, name: string) => scan(path, source).names.has(name);

function usedOutside(name: string, allowed: string[]): string[] {
  return sources.filter((path) => !allowed.includes(path) && uses(path, readRepoFile(path), name));
}

const NETWORK = /(["'`])(?:node:)?(?:https?|http2|tls|net|undici(?:\/[^"'`]*)?)\1/;

describe("Moxfield's fences", () => {
  it("read every file under src and test, src/tools, the tests' helpers and fixtures included", () => {
    expect(underSrcOrTest).toEqual(
      expect.arrayContaining([
        TRANSPORT,
        CALLER,
        "src/tools/ci-usage.ts",
        "test/db.ts",
        "test/fixtures/moxfield-deck.json",
      ]),
    );
  });

  it("keep the user-agent's variable in the transport, which alone reads it", () => {
    const stubbed = /vi\.stubEnv\("MOXFIELD_USER_AGENT",/g;
    const named = underSrcOrTest.filter((path) => {
      const source = readRepoFile(path);
      const read = path.startsWith("test/") ? source.replace(stubbed, "") : source;
      return path !== TRANSPORT && /MOXFIELD_USER_AGENT/.test(read);
    });
    expect(named).toEqual([]);
  });

  it("give no browser a Moxfield variable", () => {
    expect(namedOutside(files, /NEXT_PUBLIC_MOXFIELD/i, [])).toEqual([]);
  });

  it("keep Moxfield's API host in the transport", () => {
    expect(namedOutside(underSrcOrTest, /api\d*\.moxfield\.com/i, [TRANSPORT])).toEqual([]);
  });

  it("keep Node's network modules in the transports, Moxfield's and Scryfall's", () => {
    const src = sources.filter((path) => path.startsWith("src/"));
    expect(
      namedOutside(src, NETWORK, [TRANSPORT, SCRYFALL_TRANSPORT, PROBE_SERVER, AGENT_MCP]),
    ).toEqual([]);
    const probe = readRepoFile(PROBE_SERVER);
    expect(probe).toContain('import { createServer } from "node:http";');
    expect(probe).toContain('import type { AddressInfo } from "node:net";');
    expect(probe).toContain('"127.0.0.1"');
    expect(uses(PROBE_SERVER, probe, "get")).toBe(false);
    expect(uses(PROBE_SERVER, probe, "fetch")).toBe(false);
    expect(uses(PROBE_SERVER, probe, "connect")).toBe(false);
    expect(uses(PROBE_SERVER, probe, "createConnection")).toBe(false);
    const mcp = readRepoFile(AGENT_MCP);
    expect(
      /(?:from|import|require)\s*\(?\s*["'`](?:node:)?(?:https?|http2|tls|net|undici)/.test(mcp),
    ).toBe(false);
  });

  it("find a network module by a path inside it", () => {
    expect(NETWORK.test('import Agent from "undici/lib/dispatcher/agent.js";')).toBe(true);
    expect(NETWORK.test('import type { Dispatcher } from "undici-types";')).toBe(false);
  });

  it("let only getMoxfieldDeck send a deck request, and only its test call it", () => {
    const transportTest = "test/moxfield-transport.test.ts";
    expect(usedOutside("sendDeckRequest", [TRANSPORT, CALLER, transportTest])).toEqual([]);
    expect(usedOutside("getMoxfieldDeck", [CALLER, "test/moxfield-gate.test.ts"])).toEqual([]);
  });

  it.each([
    [
      "sendDeckRequest",
      'import * as m from "@/lib/http-client/moxfield";\nm["sendDeckRequest"]();',
    ],
    ["sendDeckRequest", 'import { "sendDeckRequest" as s } from "@/lib/http-client/moxfield";'],
    [
      "sendDeckRequest",
      'import * as m from "@/lib/http-client/moxfield";\nm[`sendDeckRequest`]();',
    ],
    [
      "sendDeckRequest",
      'import * as m from "@/lib/http-client/moxfield";\nm["send\\u0044eckRequest"]();',
    ],
    [
      "sendDeckRequest",
      'import { "send\\u0044eckRequest" as s } from "@/lib/http-client/moxfield";',
    ],
    ["getMoxfieldDeck", 'const d = await import("@/lib/moxfield/deck");\nd["getMoxfieldDeck"]();'],
    ["getMoxfieldDeck", 'import { "getMoxfieldDeck" as g } from "@/lib/moxfield/deck";'],
  ])("find %s used by a string: %s", (name, code) => {
    expect(uses("src/app/decks/actions.ts", code, name)).toBe(true);
  });

  it("don't count a string that only mentions a name", () => {
    const code = 'it("sendDeckRequest sends one request", () => {});';
    expect(uses("test/moxfield-transport.test.ts", code, "sendDeckRequest")).toBe(false);
  });
});
