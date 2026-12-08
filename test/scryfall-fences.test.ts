import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { readRepoFile as read, repoFiles as files, scan } from "./repo-files";

const THIS_FILE = "test/scryfall-fences.test.ts";
const CLIENT = "src/lib/http-client/index.ts";
const PACE = "src/lib/http-client/scryfall-pace.ts";
const TRANSPORT = "src/lib/http-client/scryfall-transport.ts";

const ADDRESSES: Record<string, string> = {
  [PACE]: "the hosts it paces",
  "src/lib/scryfall/api.ts": "the API's address, which its requests to the client are built on",
  "src/lib/scryfall/search.ts": "the search's address, sent through the client",
  "src/db/search/printing-nicknames.ts": "a printing's link on scryfall.com, compared in SQL",
};

const TEST_ADDRESSES: Record<string, string> = {
  [THIS_FILE]: "the code these fences must find",
  "test/import-scryfall.test.ts": "the fake Scryfall's file and symbol addresses",
  "test/import-tags.test.ts": "the fake Scryfall's tag file addresses",
  "test/lint-rules.test.ts": "string probes fed to oxlint for card-image rules, never sent",
  "test/probe-scryfall-headers.ts": "loads the fake Scryfall before opening the request",
  "test/scryfall-client.test.ts": "the client's requests, answered by fakes and stand-ins",
  "test/scryfall-fixtures.ts": "the fake Scryfall's addresses",
  "test/scryfall-get.test.ts": "what npm run scryfall:get is given, answered by the fake",
  "test/scryfall-pace.test.ts": "the hosts the pace counts as Scryfall's",
  "test/scryfall-search.test.ts": "the search's address, answered by fakes",
  "test/scryfall-transport.test.ts": "the transport's requests, to stand-ins or refused",
  "test/scryfall-waiting-command.ts": "the stand-in's certificate and the request it answers",
  "test/tag-fixtures.ts": "the fake Scryfall's tag file addresses",
};

const CODE = /\.[cm]?[jt]sx?$/;
const UNSENT = /^(?:test|docs|drizzle)\/|\.md$/;

const sources = files.filter((path) => path.startsWith("src/") && CODE.test(path));
const allCode = files.filter((path) => !UNSENT.test(path) && CODE.test(path));
const testCode = files.filter((path) => path.startsWith("test/") && CODE.test(path));

const SCRYFALL_HOST = /(?<![\w-])scryfall\.(?:com|io)(?![\w-])/i;

const literals = (path: string, source: string) =>
  scan(path, source).literals.map(({ text }) => text);

function namesScryfall(path: string, source: string): boolean {
  if (CODE.test(path)) return literals(path, source).some((text) => SCRYFALL_HOST.test(text));
  return SCRYFALL_HOST.test(source);
}

const isText = (bytes: Buffer) => !bytes.includes(0);

const DOWNLOADER = /^\s*(curl|wget)(?:\s|$)/;

function runsDownloader(path: string, source: string): boolean {
  return scan(path, source).literals.some(({ text, isStrictlyComparedToIdentifier }) => {
    const match = DOWNLOADER.exec(text);
    return match !== null && !(isStrictlyComparedToIdentifier && text === match[1]);
  });
}

const TEST_OPTIONS = new Set(["fetch", "scryfallStandIn", "scryfallPace"]);

const REFUSAL = "REFUSE_SCRYFALL";
const REFUSAL_NAMED: Record<string, string> = {
  "src/lib/http-client/scryfall-refusal.ts":
    "refuses Scryfall in a process started with it set, or started without it under one that was",
  "test/fake-downloads.ts": "lifts it in a command whose network it fakes",
  "test/scryfall-client.test.ts": "lifts it where the machine's pace and the transport are stubbed",
  "vitest.config.ts": "sets it for every test and each command a test runs",
};

function untestedUses(path: string, source: string): string[] {
  if (!names(path, source).has("createHttpClient")) return [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const where = (node: ts.Node) =>
    `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const visit = (node: ts.Node): void => {
    const named =
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "createHttpClient";
    if (named && !plainUse(node)) found.push(where(node));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function plainUse(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isFunctionDeclaration(parent)) return parent.name === node;
  if (ts.isImportSpecifier(parent)) return !parent.propertyName;
  const callee = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : node;
  const call = callee.parent;
  if (!ts.isCallExpression(call) || call.expression !== callee) return false;
  const [options, ...rest] = call.arguments;
  if (!options) return true;
  if (rest.length > 0 || !ts.isObjectLiteralExpression(options)) return false;
  return options.properties.every(
    (property) =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      !TEST_OPTIONS.has(property.name.text),
  );
}

const names = (path: string, source: string) => scan(path, source).names;

const THREADS = new Set(["worker_threads", "node:worker_threads"]);

function startsThreads(path: string, source: string): boolean {
  return [...names(path, source)].some((name) => THREADS.has(name));
}

describe("Scryfall's fences", () => {
  it("read the code under src, the scripts and the configs", () => {
    expect(sources).toEqual(expect.arrayContaining([CLIENT, PACE, "src/tools/scryfall-search.ts"]));
    expect(allCode).toEqual(
      expect.arrayContaining([CLIENT, "oxlint.config.ts", ".github/ci-failure-alert.ts"]),
    );
    expect(files).toEqual(
      expect.arrayContaining([
        "package.json",
        "src/tools/lcb-verify.sh",
        "oxlint-local-rules.mjs",
        "src/tools/build-commissioner-woff2.py",
      ]),
    );
  });

  it("write a Scryfall address only where its requests are built", () => {
    const checked = files.filter((path) => !UNSENT.test(path) && isText(readFileSync(path)));
    const named = checked.filter((path) => namesScryfall(path, read(path)));
    expect(named.filter((path) => !(path in ADDRESSES))).toEqual([]);
    expect(Object.keys(ADDRESSES).filter((path) => !named.includes(path))).toEqual([]);
  });

  it("write a Scryfall address in a test only where it is answered by a fake or refused", () => {
    const named = testCode.filter((path) => namesScryfall(path, read(path)));
    expect(named.filter((path) => !(path in TEST_ADDRESSES))).toEqual([]);
    expect(Object.keys(TEST_ADDRESSES).filter((path) => !named.includes(path))).toEqual([]);
  });

  it("run neither curl nor wget from the code or the tests", () => {
    const code = [...allCode, ...testCode.filter((path) => path !== THIS_FILE)];
    expect(code).toEqual(expect.arrayContaining(sources));
    expect(code.filter((path) => runsDownloader(path, read(path)))).toEqual([]);
  });

  it.each([
    'execFileSync("curl", ["-s", "-o", path, imageUri]);',
    "spawn(`wget`, [address]);",
    'execSync("curl -s " + address);',
    'if (program === "curl") inspect(args); const command = "curl"; execFileSync(command, args);',
  ])("find curl or wget run from code: %s", (code) => {
    expect(runsDownloader("src/tools/new-tool.ts", code)).toBe(true);
  });

  it("allow a guard to compare the program name it was given", () => {
    const code = 'function inspect(program, args) { if (program === "curl") check(args); }';
    expect(runsDownloader("scripts/guard.mjs", code)).toBe(false);
  });

  it("don't count a sentence that only mentions curl", () => {
    expect(runsDownloader("src/tools/new-tool.ts", 'const tip = "use this instead of curl";')).toBe(
      false,
    );
  });

  it("leave the client's fake network and pace to the tests", () => {
    expect(allCode.flatMap((path) => untestedUses(path, read(path)))).toEqual([]);
  });

  it("name the global fetch in a string only in the client", () => {
    const outside = sources.filter(
      (path) => path !== CLIENT && literals(path, read(path)).includes("fetch"),
    );
    expect(outside).toEqual([]);
  });

  it("reach the machine's pace and Scryfall's transport only through the client", () => {
    const outside = (name: string) =>
      allCode.filter(
        (path) => ![CLIENT, PACE, TRANSPORT].includes(path) && names(path, read(path)).has(name),
      );
    expect(outside("scryfallPace")).toEqual([]);
    expect(outside("createScryfallPace")).toEqual([]);
    expect(outside("scryfallTransport")).toEqual([]);
  });

  it("name the tests' refusal only where it is set, read, or lifted for a fake", () => {
    const code = files.filter((path) => path !== THIS_FILE && CODE.test(path));
    const named = code.filter((path) => names(path, read(path)).has(REFUSAL));
    expect(named.sort()).toEqual(Object.keys(REFUSAL_NAMED).sort());
  });

  // test/refuse-scryfall.ts refuses Scryfall's hosts in each worker's main thread only: a
  // thread a test starts gets Node's own fetch and lookup.
  it("start no thread from a test", () => {
    const tests = files.filter(
      (path) => path.startsWith("test/") && path !== THIS_FILE && CODE.test(path),
    );
    expect(tests.filter((path) => startsThreads(path, read(path)))).toEqual([]);
  });

  it.each([
    'import { Worker } from "node:worker_threads";',
    'const { Worker } = require("worker_threads");',
    'const threads = await import("node:worker_threads");',
  ])("find a thread started from a test: %s", (code) => {
    expect(startsThreads("test/new.test.ts", code)).toBe(true);
  });

  it.each([
    "delete process.env.REFUSE_SCRYFALL;",
    'vi.stubEnv("REFUSE_SCRYFALL", "");',
    "runCommand(script, [], { env: { REFUSE_SCRYFALL: '' } });",
  ])("find the tests' refusal lifted: %s", (code) => {
    expect(names("test/new.test.ts", code).has(REFUSAL)).toBe(true);
  });

  it.each([
    ['export const get = () => execFile("curl", ["https://api.scryfall.com/sets"]);'],
    ["export const base = `https://${'api'}.scryfall.com/cards/${id}`;"],
    ['const host = "data.scryfall.io";'],
    ['export const site = "https://SCRYFALL.com/docs/api";'],
  ])("find a Scryfall address in code: %s", (code) => {
    expect(namesScryfall("src/tools/new-tool.ts", code)).toBe(true);
  });

  it("find a Scryfall address in a script, and not one in a comment or in another host", () => {
    expect(namesScryfall("scripts/fetch.sh", "curl -s https://api.scryfall.com/sets\n")).toBe(true);
    expect(
      namesScryfall("src/tools/x.py", 'urllib.request.urlopen("https://api.scryfall.com/sets")'),
    ).toBe(true);
    expect(namesScryfall("src/tools/x.ts", "// https://api.scryfall.com/sets\nconst a = 1;")).toBe(
      false,
    );
    expect(namesScryfall("src/tools/x.ts", 'const a = "https://notscryfall.community/";')).toBe(
      false,
    );
  });

  it.each([
    "createHttpClient({ fetch: myFetch });",
    "createHttpClient({ fetch });",
    'createHttpClient({ "scryfallPace": pace });',
    "createHttpClient({ ...options });",
    "createHttpClient(options);",
    'import * as http from "@/lib/http-client";\nhttp.createHttpClient({ fetch: f });',
    'import { createHttpClient as make } from "@/lib/http-client";\nmake({});',
    "const make = createHttpClient;",
    'import * as http from "@/lib/http-client";\nhttp["createHttpClient"]();',
  ])("find a use of the client's test options: %s", (code) => {
    expect(untestedUses("src/tools/new-tool.ts", code)).not.toEqual([]);
  });

  it("let code under src make a client with its other options", () => {
    const code =
      'import { createHttpClient } from "@/lib/http-client";\n' +
      "const a = createHttpClient();\nconst b = createHttpClient({ maxRetries: 0, sleep });";
    expect(untestedUses("src/tools/new-tool.ts", code)).toEqual([]);
  });
});
