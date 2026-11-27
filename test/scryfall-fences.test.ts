import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Every request to Scryfall takes the machine's turns, at most one a second (decision
// 139). Lint keeps the global fetch and Node's network modules in the transports; these
// fences keep the rest: Scryfall's addresses where requests to them are built, curl and
// wget out of the code, the client's fake network, stand-in and pace in the tests, and
// the tests away from Scryfall.

const THIS_FILE = "test/scryfall-fences.test.ts";
const CLIENT = "src/lib/http-client/index.ts";
const PACE = "src/lib/http-client/scryfall-pace.ts";
const TRANSPORT = "src/lib/http-client/scryfall-transport.ts";

// Where a Scryfall address may be written outside the tests, and why.
const ADDRESSES: Record<string, string> = {
  [PACE]: "the hosts it paces",
  "src/lib/scryfall/api.ts": "the API's address, which its requests to the client are built on",
  "src/lib/scryfall/search.ts": "the search's address, sent through the client",
  "src/db/search/printing-nicknames.ts": "a printing's link on scryfall.com, compared in SQL",
};

// Where a test may write a Scryfall address, and why: each answers it from a fake or a
// stand-in, or refuses it. Anywhere else, a test could hand one to a program that sends
// past the client, such as a command started with an environment of its own (LOC-203).
const TEST_ADDRESSES: Record<string, string> = {
  [THIS_FILE]: "the code these fences must find",
  "test/import-scryfall.test.ts": "the fake Scryfall's file and symbol addresses",
  "test/import-tags.test.ts": "the fake Scryfall's tag file addresses",
  "test/lint-imports.test.ts": "the code the lint must refuse",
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
// The tests answer from fakes, the docs and migrations send nothing.
const UNSENT = /^(?:test|docs|drizzle)\/|\.md$/;

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((path) => path && lstatSync(path, { throwIfNoEntry: false })?.isFile());
const sources = files.filter((path) => path.startsWith("src/") && CODE.test(path));
// The code outside the tests: src, the scripts, the hooks and the configs.
const allCode = files.filter((path) => !UNSENT.test(path) && CODE.test(path));
const testCode = files.filter((path) => path.startsWith("test/") && CODE.test(path));

// Any of Scryfall's hosts: scryfall.com, scryfall.io and every name under them.
const SCRYFALL_HOST = /(?<![\w-])scryfall\.(?:com|io)(?![\w-])/i;

function parse(path: string, source: string): ts.SourceFile {
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
}

// The text of every string and template literal in a file, as TypeScript reads them.
function literals(path: string, source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(parse(path, source));
  return found;
}

// Whether a file writes a Scryfall address: in a literal, for code, or anywhere, for any
// other text, such as a script in another language or a config.
function namesScryfall(path: string, source: string): boolean {
  if (CODE.test(path)) return literals(path, source).some((text) => SCRYFALL_HOST.test(text));
  return SCRYFALL_HOST.test(source);
}

// Text, not a font or a picture: no NUL byte.
const isText = (bytes: Buffer) => !bytes.includes(0);

// curl or wget named as a program to run, as execFile("curl", …) or exec("curl -s …")
// would: they send what they are given straight out, past the client.
const DOWNLOADER = /^\s*(?:curl|wget)(?:\s|$)/;

function runsDownloader(path: string, source: string): boolean {
  return literals(path, source).some((text) => DOWNLOADER.test(text));
}

const TEST_OPTIONS = new Set(["fetch", "scryfallStandIn", "scryfallPace"]);

// Where the refusal every test gets is named, and why. Anywhere else, a test could lift
// it and reach Scryfall.
const REFUSAL = "REFUSE_SCRYFALL";
const REFUSAL_NAMED: Record<string, string> = {
  "src/lib/http-client/scryfall-refusal.ts":
    "refuses Scryfall in a process started with it set, or started without it under one that was",
  "test/fake-downloads.ts": "lifts it in a command whose network it fakes",
  "test/scryfall-client.test.ts": "lifts it where the machine's pace and the transport are stubbed",
  "vitest.config.ts": "sets it for every test and each command a test runs",
};

// Each place a file uses createHttpClient other than by calling it with none of the
// tests' options: passing a fake network, a stand-in or a pace, an argument lint can't
// read, or the function itself taken under another name.
function untestedUses(path: string, source: string): string[] {
  const file = parse(path, source);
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

// Every identifier and string in a file, as TypeScript reads them.
function names(path: string, source: string): Set<string> {
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) found.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(parse(path, source));
  return found;
}

const THREADS = new Set(["worker_threads", "node:worker_threads"]);

function startsThreads(path: string, source: string): boolean {
  return [...names(path, source)].some((name) => THREADS.has(name));
}

const read = (path: string) => readFileSync(path, "utf8");

describe("Scryfall's fences", () => {
  it("read the code under src, the scripts and the configs", () => {
    expect(sources).toEqual(expect.arrayContaining([CLIENT, PACE, "src/tools/scryfall-search.ts"]));
    expect(allCode).toEqual(
      expect.arrayContaining([CLIENT, "oxlint.config.ts", ".claude/hooks/bash-guard.mjs"]),
    );
    expect(files).toEqual(
      expect.arrayContaining([
        "package.json",
        ".claude/skills/verify-localcardboard/scripts/lcb-verify.sh",
        "oxlint-local-rules.mjs",
        "src/tools/build-commissioner-woff2.py",
      ]),
    );
  });

  it("write a Scryfall address only where its requests are built", () => {
    const checked = files.filter((path) => !UNSENT.test(path) && isText(readFileSync(path)));
    const named = checked.filter((path) => namesScryfall(path, read(path)));
    expect(named.filter((path) => !(path in ADDRESSES))).toEqual([]);
    // Each allowed file still needs its place on the list.
    expect(Object.keys(ADDRESSES).filter((path) => !named.includes(path))).toEqual([]);
  });

  it("write a Scryfall address in a test only where it is answered by a fake or refused", () => {
    const named = testCode.filter((path) => namesScryfall(path, read(path)));
    expect(named.filter((path) => !(path in TEST_ADDRESSES))).toEqual([]);
    // Each allowed file still needs its place on the list.
    expect(Object.keys(TEST_ADDRESSES).filter((path) => !named.includes(path))).toEqual([]);
  });

  // A test's curl or wget would send past the client and the refusals in Node (LOC-203).
  it("run neither curl nor wget from the code or the tests", () => {
    const code = [...allCode, ...testCode.filter((path) => path !== THIS_FILE)];
    expect(code).toEqual(expect.arrayContaining(sources));
    expect(code.filter((path) => runsDownloader(path, read(path)))).toEqual([]);
  });

  it.each([
    'execFileSync("curl", ["-s", "-o", path, imageUri]);',
    "spawn(`wget`, [address]);",
    'execSync("curl -s " + address);',
  ])("find curl or wget run from code: %s", (code) => {
    expect(runsDownloader("src/tools/new-tool.ts", code)).toBe(true);
  });

  it("don't count a sentence that only mentions curl", () => {
    expect(runsDownloader("src/tools/new-tool.ts", 'const tip = "use this instead of curl";')).toBe(
      false,
    );
  });

  it("leave the client's fake network and pace to the tests", () => {
    expect(allCode.flatMap((path) => untestedUses(path, read(path)))).toEqual([]);
  });

  // Lint finds the global fetch by its name; a string reaches it past lint, as in
  // Reflect.get(globalThis, "fetch").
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
