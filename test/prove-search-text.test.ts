import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  appendFile,
  cp,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  clearDisplayOption,
  displayOptionsOf,
  setDisplayOption,
  type DisplayOptions,
} from "@/lib/search/display-options";
import {
  readAnyLength,
  readSyntax,
  unclosedOf,
  unpairedBracket,
  type Join,
  type Part,
  type SearchReading,
  type Term,
} from "@/lib/search/reader";
import { canonicalValue, isSwitchOption, searchWords } from "@/lib/search/words";
import { writeSearch } from "@/lib/search/writer";
import {
  CHECKED_DISPLAY_OPTION_KEYS,
  CLEARS,
  inEffect,
  optionsBesides,
  outline,
  PIECES,
  sameOptionsBesides,
  samePart,
  sameWithout,
  SETS,
  unitCountFor,
  unitsOf,
  visitUnit,
  without,
} from "@/tools/prove-search-text.js";

async function inTemporaryDirectory(body: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "lcb-search-record-"));
  try {
    await body(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const EVERY_PROOF_IN_ONE_PROCESS = `
const { pathToFileURL } = require("node:url");
const ends = ["exit", "SIGINT", "SIGTERM"];
let run = 0;
async function prove({ tool, args, end }) {
  run += 1;
  const before = new Set(ends.flatMap((event) => process.listeners(event)));
  process.argv = [process.execPath, tool, ...args];
  process.exitCode = 0;
  try {
    await import(pathToFileURL(tool).href + "?run=" + run);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
  for (const event of ends) {
    for (const listener of process.listeners(event)) {
      if (before.has(listener)) continue;
      process.removeListener(event, listener);
      if (event === "exit") listener();
    }
  }
  process.stdout.write(end);
  process.stderr.write(end);
  process.send(process.exitCode);
}
let proved = Promise.resolve();
process.on("message", (request) => {
  proved = proved.then(() => prove(request));
});
`;

function proofOutputs(stream: Readable): (end: string) => Promise<string> {
  stream.setEncoding("utf8");
  let text = "";
  let wake = () => {};
  stream.on("data", (chunk: string) => {
    text += chunk;
    wake();
  });
  return async (end) => {
    while (!text.includes(end)) await new Promise<void>((resolve) => (wake = resolve));
    const output = text.slice(0, text.indexOf(end));
    text = text.slice(output.length + end.length);
    return output;
  };
}

async function startRunner() {
  const bundles = await mkdtemp(join(tmpdir(), "lcb-proof-bundles-"));
  const runner = spawn(process.execPath, ["-e", EVERY_PROOF_IN_ONE_PROCESS], {
    env: { ...process.env, TMPDIR: bundles },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const ended = new Promise<never>((_, reject) => {
    runner.on("error", reject);
    runner.on("exit", (code, signal) => {
      reject(new Error(`The proof runner exited (${signal ?? code})`));
    });
  });
  ended.catch(() => {});
  const nextOut = proofOutputs(runner.stdout!);
  const nextErr = proofOutputs(runner.stderr!);
  const proveOne = async (tool: string, args: string[]) => {
    const end = `\0${randomUUID()}\0`;
    runner.send({ tool, args, end });
    const [[code], out, err] = await Promise.all([
      once(runner, "message") as Promise<[number]>,
      nextOut(end),
      nextErr(end),
    ]);
    return { code, out, err };
  };
  let proved: Promise<unknown> = Promise.resolve();
  return {
    prove(tool: string, args: string[]) {
      const ran = proved.then(() => Promise.race([ended, proveOne(tool, args)]));
      proved = ran.catch(() => {});
      return ran;
    },
    async stop() {
      try {
        if (runner.connected) runner.disconnect();
        await ended.catch(() => {});
      } finally {
        await rm(bundles, { recursive: true, force: true });
      }
    },
  };
}

let runner: Awaited<ReturnType<typeof startRunner>> | undefined;
beforeAll(async () => {
  runner = await startRunner();
});
afterAll(() => runner?.stop());

const proveIn = (checkout: string, ...args: string[]) =>
  runner!.prove(resolve(checkout, "src/tools/prove-search-text.mjs"), args);
const prove = (...args: string[]) => proveIn(".", ...args);

// A checkout of its own for the proof, holding the files it loads, to edit freely.
async function inCheckoutCopy(body: (checkout: string) => Promise<void>) {
  await inTemporaryDirectory(async (checkout) => {
    const loaded = [
      ".nvmrc",
      "src/lib/search",
      "src/lib/scryfall/languages.ts",
      "src/tools/machine-lock.ts",
      "src/tools/prove-search-text.mjs",
      "src/tools/prove-search-text.ts",
      "tsconfig.json",
    ];
    for (const path of loaded) await cp(path, join(checkout, path), { recursive: true });
    await symlink(resolve("node_modules"), join(checkout, "node_modules"));
    await body(checkout);
  });
}

interface Replacement {
  file: string;
  find: string;
  replace: string;
}

// Makes the replacement in the checkout's file, and returns what puts the file back.
async function replaceIn(checkout: string, { file, find, replace }: Replacement) {
  const path = join(checkout, file);
  const original = await readFile(path, "utf8");
  expect(original).toContain(find);
  await writeFile(path, original.replace(find, replace));
  return () => writeFile(path, original);
}

// Every text of the prefix and up to `remaining` pieces more, in visiting order.
function extensionsOf(prefix: string, remaining: number): string[] {
  const texts: string[] = [];
  const walk = (current: string, left: number) => {
    texts.push(current);
    if (left === 0) return;
    for (const piece of PIECES) walk(current + piece, left - 1);
  };
  walk(prefix, remaining);
  return texts;
}

function visited(unit: number, most: number): string[] {
  const texts: string[] = [];
  const checked = visitUnit(unit, most, (text) => {
    texts.push(text);
    return 1;
  });
  expect(checked).toBe(texts.length);
  return texts;
}

function textsOfUpTo(most: number): string[] {
  const units = unitCountFor(most);
  return Array.from({ length: units }, (_, unit) => visited(unit, most)).flat();
}

function expectSameTexts(actual: string[], expected: string[], what: string) {
  expect(actual.length, what).toBe(expected.length);
  expect(
    actual.findIndex((text, i) => text !== expected[i]),
    `${what}: first differing text`,
  ).toBe(-1);
}

it("runs the launcher here as it runs in a Node process of its own", async () => {
  await inTemporaryDirectory(async (directory) => {
    const checkNoRecord = ["--check-record", "--record-file", join(directory, "coverage.json")];
    const tool = "src/tools/prove-search-text.mjs";
    const alone = spawnSync(process.execPath, [tool, ...checkNoRecord], { encoding: "utf8" });
    expect(alone.stdout).toMatch(/^inputs: {3}[0-9a-f]{64}$/m);
    expect(alone.stdout).toContain("\n  src/tools/prove-search-text.ts\n");
    expect(await prove(...checkNoRecord)).toEqual({
      code: alone.status,
      out: alone.stdout,
      err: alone.stderr,
    });
  });
});

it.each([
  [["--text", " -a"], " -a"],
  [["--text= -a"], " -a"],
  [["--text", "--"], "--"],
  [["--text", "--a"], "--a"],
  [["--text", "-(-or)"], "-(-or)"],
  [["--text=-a"], "-a"],
  [["--text", "pow>/!(power"], "pow>/!(power"],
  [["--text", 'order>"a /b/" order:name'], 'order>"a /b/" order:name'],
  [["--text", 'pow>" order:"cmc""a'], 'pow>" order:"cmc""a'],
])("checks exactly the text given by %j", async (args, text) => {
  const ran = await prove(...args);

  expect(ran.err).toBe("");
  expect(ran.code).toBe(0);
  const [first, ...properties] = ran.out.trimEnd().split("\n");
  expect(first).toContain(`1 texts checked (the text ${JSON.stringify(text)}) in `);
  expect(properties).toEqual(Array(8).fill(expect.stringMatching(/^holds {3}/)));
});

it("refuses a misspelled option and --text with no value", async () => {
  expect(await prove("--txet", "a")).toEqual({
    code: 1,
    out: "",
    err: "prove:search-text: Unknown option '--txet'\n",
  });
  expect(await prove("--text")).toEqual({
    code: 1,
    out: "",
    err: "prove:search-text: Option '--text <value>' argument missing\n",
  });
});

it("takes a worker count, and refuses one that isn't a whole number from 1", async () => {
  expect(await prove("--workers", "2", "--text", "a")).toMatchObject({ code: 0, err: "" });
  for (const count of ["0", "2.5", "x"]) {
    expect(await prove(`--workers=${count}`, "--text", "a")).toEqual({
      code: 1,
      out: "",
      err: `prove:search-text: --workers takes a whole number from 1, not ${count}\n`,
    });
  }
});

it(
  "takes a part k of n, and refuses one out of range or with --text",
  { timeout: 30_000 },
  async () => {
    const units = unitCountFor(4);
    for (const given of [
      "0/2",
      "3/2",
      "1/0",
      "1",
      "a/b",
      "-1/2",
      "1.5/2",
      `1/${units + 1}`,
      "4294967296/4294967296",
      "1/99999999999999999999",
    ]) {
      const most = units.toLocaleString("en-US");
      expect(await prove(`--part=${given}`)).toEqual({
        code: 1,
        out: "",
        err: `prove:search-text: --part takes k/n, part k of n parts with k from 1 to n and n up to ${most}, not ${given}\n`,
      });
    }
    expect(await prove(`--part=${units}/${units}`, "--workers", "1")).toMatchObject({
      code: 0,
      err: "",
      out: expect.stringContaining(`, part ${units} of ${units}) in `),
    });
    expect(await prove("--part", "1/2", "--text", "a")).toEqual({
      code: 1,
      out: "",
      err: "prove:search-text: --part checks a part of a whole scope, so it takes no --text\n",
    });
  },
);

it.skipIf(process.platform === "win32")(
  "removes the temporary bundle when the proof is interrupted",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "lcb-interrupt-proof-"));
    const proof = spawn(process.execPath, ["src/tools/prove-search-text.mjs", "--deep"], {
      env: { ...process.env, TMPDIR: directory },
      stdio: "ignore",
    });
    const exited = once(proof, "exit");
    try {
      await expect
        .poll(() => readdir(directory, { recursive: true }), { timeout: 5_000 })
        .toContainEqual(expect.stringMatching(/\.mjs$/));
      proof.kill("SIGINT");
      await expect.poll(() => proof.signalCode, { timeout: 5_000 }).toBe("SIGINT");
      expect(await readdir(directory)).toEqual([]);
    } finally {
      proof.kill("SIGKILL");
      await exited;
      await rm(directory, { recursive: true, force: true });
    }
  },
  15_000,
);

it("keys coverage to bundled code, launcher code, and the Node major", async () => {
  const here = await prove("--inputs-hash");
  expect(here).toMatchObject({ code: 0, err: "", out: expect.stringMatching(/^[0-9a-f]{64}\n$/) });

  await inCheckoutCopy(async (checkout) => {
    const hash = () => proveIn(checkout, "--inputs-hash");
    expect(await hash()).toEqual(here);

    const ts = "src/tools/prove-search-text.ts";
    const launcher = "src/tools/prove-search-text.mjs";
    await appendFile(join(checkout, ts), "\n/*! A TypeScript comment */\n");
    expect(await hash()).toEqual(here);
    await appendFile(join(checkout, launcher), "\n// A comment\n//# sourceURL=launcher-comment\n");
    expect(await hash()).toEqual(here);

    await replaceIn(checkout, {
      file: ts,
      find: "const MAX_PIECES = 4;",
      replace: "const MAX_PIECES  =  4;",
    });
    expect(await hash()).toEqual(here);
    await replaceIn(checkout, { file: launcher, find: "const [code]", replace: "const  [code]" });
    expect(await hash()).toEqual(here);

    const nodeMajor = (await readFile(join(checkout, ".nvmrc"), "utf8")).trim();
    const edits = [
      { file: ts, find: "MAX_PIECES  =  4", replace: "MAX_PIECES  =  5" },
      { file: launcher, find: "process.exitCode = code;", replace: "process.exitCode = -code;" },
      { file: ts, find: '"a", // a name word', replace: '"b", // a name word' },
      { file: ".nvmrc", find: nodeMajor, replace: String(Number(nodeMajor) + 1) },
    ];
    for (const edit of edits) {
      const putBack = await replaceIn(checkout, edit);
      const edited = await hash();
      expect(edited).toMatchObject({
        code: 0,
        err: "",
        out: expect.stringMatching(/^[0-9a-f]{64}\n$/),
      });
      expect(edited.out, edit.file).not.toBe(here.out);
      await putBack();
    }
    expect(await hash()).toEqual(here);
  });
}, 30_000);

it.each([
  {
    file: "src/lib/search/display-options.ts",
    find: "const termText = plainTerm",
    replace: "return text; const termText = plainTerm",
  },
  {
    file: "src/tools/prove-search-text.mjs",
    find: "lcb-search-proof-",
    replace: "lcb-search-edit-",
  },
])(
  "records the code it ran when $file changes after bundling",
  async (edit) => {
    await inCheckoutCopy(async (checkout) => {
      await replaceIn(checkout, {
        file: "src/tools/prove-search-text.ts",
        find: "const MAX_PIECES = 4;",
        replace: "const MAX_PIECES = 2;",
      });
      const before = await proveIn(checkout, "--inputs-hash");
      expect(before).toMatchObject({
        code: 0,
        err: "",
        out: expect.stringMatching(/^[0-9a-f]{64}\n$/),
      });

      const hook = join(checkout, "edit-after-build.mjs");
      const tool = join(checkout, "src/tools/prove-search-text.mjs");
      const toolUrl = pathToFileURL(await realpath(tool)).href;
      const path = join(checkout, edit.file);
      const original = await readFile(path, "utf8");
      expect(original).toContain(edit.find);
      const edited = original.replace(edit.find, edit.replace);
      await writeFile(
        hook,
        `
      import { writeFileSync } from "node:fs";
      import { registerHooks } from "node:module";
      import { build as realBuild } from "esbuild";
      export { transform } from "esbuild";

      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "esbuild" && context.parentURL === ${JSON.stringify(toolUrl)}) {
            return { url: import.meta.url, shortCircuit: true };
          }
          return nextResolve(specifier, context);
        },
      });

      export async function build(options) {
        const result = await realBuild(options);
        writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(edited)});
        return result;
      }
    `,
      );
      const record = join(checkout, "coverage.json");
      const ran = spawnSync(
        process.execPath,
        ["--import", hook, tool, "--workers", "2", "--write-record", "--record-file", record],
        { encoding: "utf8" },
      );
      expect(ran.status, ran.stderr).toBe(0);
      expect(await readFile(path, "utf8")).toBe(edited);
      expect(ran.stdout).toContain(`inputs: ${before.out}`);
      expect(JSON.parse(await readFile(record, "utf8"))).toMatchObject({
        usual: { inputsSha256: before.out.trim(), texts: textsOfUpTo(2).length, knownBreaks: 0 },
      });
      expect(await proveIn(checkout, "--check-record", "--record-file", record)).toMatchObject({
        code: 1,
        out: expect.stringContaining("for other files"),
      });
      if (edit.file.endsWith(".ts")) {
        expect(await proveIn(checkout, "--text", "a")).toMatchObject({
          code: 1,
          out: expect.stringContaining("BROKEN  set-takes-effect"),
        });
      }
    });
  },
  15_000,
);

it("refuses --write-record with --text, and writes no record", async () => {
  await inTemporaryDirectory(async (directory) => {
    const file = join(directory, "coverage.json");
    expect(await prove("--write-record", "--record-file", file, "--text", "a")).toEqual({
      code: 1,
      out: "",
      err: "prove:search-text: --write-record records a whole scope, so it takes no --text\n",
    });
    expect(await readdir(directory)).toEqual([]);
  });
});

it.each([
  { scope: "usual", other: "deep", flags: [] },
  { scope: "deep", other: "usual", flags: ["--deep"] },
])(
  "passes --check-record only on a $scope entry for the files as they are",
  async ({ scope, other, flags }) => {
    const inputsSha256 = (await prove("--inputs-hash")).out.trim();
    const entry = (hash: string) => ({
      date: "2026-11-24",
      inputsSha256: hash,
      pieces: 37,
      maxPieces: 4,
      texts: 1_926_221,
      properties: 8,
      knownBreaks: 0,
    });

    await inTemporaryDirectory(async (directory) => {
      const file = join(directory, "coverage.json");
      const check = () => prove("--check-record", ...flags, "--record-file", file);
      const missing = { code: 1, out: expect.stringContaining(`${file} has no ${scope} entry.`) };
      expect(await check()).toMatchObject(missing);
      await writeFile(file, JSON.stringify({ [other]: entry(inputsSha256) }));
      expect(await check()).toMatchObject(missing);
      await writeFile(file, JSON.stringify({ [scope]: entry("0".repeat(64)) }));
      expect(await check()).toMatchObject({
        code: 1,
        out: expect.stringContaining("for other files"),
      });
      await writeFile(file, JSON.stringify({ [scope]: entry(inputsSha256) }));
      expect(await check()).toMatchObject({
        code: 0,
        out: expect.stringContaining("for these files"),
      });
    });
  },
);

it("has a usual entry in the coverage record for the files as they are", async () => {
  expect(await prove("--check-record")).toMatchObject({
    code: 0,
    err: "",
    out: expect.stringContaining("for these files"),
  });
});

it("records a scope run in parts only once every part has held on the same files", async () => {
  await inCheckoutCopy(async (checkout) => {
    // Up to two pieces, so each part runs in a moment.
    await replaceIn(checkout, {
      file: "src/tools/prove-search-text.ts",
      find: "const MAX_PIECES = 4;",
      replace: "const MAX_PIECES = 2;",
    });
    const file = join(checkout, "coverage.json");
    const part = (given: string) =>
      proveIn(checkout, "--part", given, "--write-record", "--record-file", file);
    const record = async () => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    const wrote = (given: string, left: string) =>
      `Wrote part ${given.replace("/", " of ")} of the usual scope to ${file}; still to run: ${left}.`;

    expect(await part("1/3")).toMatchObject({
      code: 0,
      err: "",
      out: expect.stringContaining(wrote("1/3", "2, 3")),
    });
    expect((await part("3/3")).out).toContain(wrote("3/3", "2"));
    expect(await record()).not.toHaveProperty("usual");
    const check = await proveIn(checkout, "--check-record", "--record-file", file);
    expect(check.code).toBe(1);
    expect(check.out).toContain(
      "Parts 1, 3 of 3 held on these files; still to run with --part:\n  2\n",
    );

    // Changing a piece drops the parts held on the old scope.
    const putBack = await replaceIn(checkout, {
      file: "src/tools/prove-search-text.ts",
      find: '"a", // a name word',
      replace: '"b", // a name word',
    });
    const edited = (await part("2/3")).out;
    expect(edited).toContain(
      "Dropped the usual parts held before: they were for other files or parts.",
    );
    expect(edited).toContain(wrote("2/3", "1, 3"));
    await putBack();

    // So does another count of parts.
    expect((await part("1/2")).out).toContain("Dropped the usual parts held before");
    expect((await part("1/3")).out).toContain(wrote("1/3", "2, 3"));
    expect((await part("2/3")).out).toContain(wrote("2/3", "3"));
    const last = await part("3/3");
    expect(last).toMatchObject({ code: 0, err: "" });
    expect(last.out).toContain(`Wrote the usual entry to ${file}, from its 3 parts.`);

    const wholeFile = join(checkout, "whole-coverage.json");
    expect((await proveIn(checkout, "--write-record", "--record-file", wholeFile)).code).toBe(0);
    const whole = JSON.parse(await readFile(wholeFile, "utf8")) as Record<string, unknown>;
    expect(whole).toMatchObject({ usual: { texts: textsOfUpTo(2).length } });
    expect(await record()).toEqual(whole);
    expect((await proveIn(checkout, "--check-record", "--record-file", file)).code).toBe(0);
  });
}, 60_000);

// A run of the tool as a process of its own, so several finish together: `waiting` settles
// once it says it waits for the record's lock, and fails if it ends first.
function startPart(checkout: string, part: string, file: string) {
  const tool = resolve(checkout, "src/tools/prove-search-text.mjs");
  const args = [tool, "--workers", "2", "--part", part, "--write-record", "--record-file", file];
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
  child.stderr.setEncoding("utf8");
  const ended = once(child, "close").then(([code]) => ({ code: code as number, out, err }));
  const waiting = new Promise<void>((resolve, reject) => {
    child.stderr.on("data", (chunk: string) => {
      err += chunk;
      if (err.includes(`Waiting for ${file}.lock`)) resolve();
    });
    void ended.then(() => reject(new Error(`part ${part} ended without waiting:\n${out}${err}`)));
  });
  waiting.catch(() => {});
  return { child, waiting, ended };
}

it("keeps every part that finishes together, and takes over a lock its run left", async () => {
  await inCheckoutCopy(async (checkout) => {
    await replaceIn(checkout, {
      file: "src/tools/prove-search-text.ts",
      find: "const MAX_PIECES = 4;",
      replace: "const MAX_PIECES = 2;",
    });
    const file = join(checkout, "coverage.json");
    const lock = `${file}.lock`;
    const held = async () =>
      (
        JSON.parse(await readFile(file, "utf8")) as {
          parts?: { usual?: { held: { part: number }[] } };
        }
      ).parts?.usual?.held.map(({ part }) => part);

    // This process holds the lock until all three parts wait for it, then lets them go at once.
    await writeFile(lock, String(process.pid));
    const parts = ["1/4", "2/4", "3/4"].map((part) => startPart(checkout, part, file));
    try {
      await Promise.all(parts.map(({ waiting }) => waiting));
      expect(await readdir(checkout)).not.toContain("coverage.json");
      await rm(lock);
      for (const { code, err } of await Promise.all(parts.map(({ ended }) => ended))) {
        expect({ code, err }).toEqual({ code: 0, err: expect.stringMatching(/^Waiting for /) });
      }
    } finally {
      for (const { child } of parts) child.kill();
    }
    expect(await held()).toEqual([1, 2, 3]);

    // A lock naming a process that has ended is taken over.
    const { pid: ended } = spawnSync(process.execPath, ["-e", ""]);
    await writeFile(lock, String(ended));
    const last = await proveIn(checkout, "--part", "4/4", "--write-record", "--record-file", file);
    expect(last).toMatchObject({ code: 0, err: "" });
    expect(last.out).toContain(`Wrote the usual entry to ${file}, from its 4 parts.`);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      usual: { texts: textsOfUpTo(2).length },
    });
    expect((await readdir(checkout)).filter((name) => name.startsWith("coverage.json"))).toEqual([
      "coverage.json",
    ]);
  });
}, 60_000);

// The display options the search screens can't set or clear, each with why.
const NOT_EDITED: Record<string, string> = {
  display: "search builds none of its values: it only changes the layout of Scryfall's own pages",
};

it("clears every display option, and knows each of its built values in effect", () => {
  const builtValues = (word: string) =>
    Object.entries(searchWords[word]!.values ?? {})
      .filter(([, value]) => value.built)
      .map(([name]) => name);
  const options = Object.keys(searchWords).filter(
    (word) => searchWords[word]!.kind === "display-option",
  );
  const stale = Object.keys(NOT_EDITED).filter(
    (word) => !options.includes(word) || builtValues(word).length > 0,
  );
  expect(stale).toEqual([]);

  const edited = options.filter((word) => !(word in NOT_EDITED));
  const cleared = CLEARS.map(({ word, value }) => `${word}:${value ?? ""}`);
  const wanted = edited.flatMap((word) =>
    isSwitchOption(word) ? builtValues(word).map((value) => `${word}:${value}`) : [`${word}:`],
  );
  expect(cleared.toSorted()).toEqual(wanted.toSorted());

  const unseen = edited.flatMap((word) =>
    builtValues(word)
      .filter((value) => {
        const reading = readAnyLength(setDisplayOption("t:b", word, value));
        return !inEffect(displayOptionsOf(reading), word, value);
      })
      .map((value) => `${word}:${value}`),
  );
  expect(edited.flatMap(builtValues).length).toBeGreaterThan(edited.length);
  expect(unseen).toEqual([]);
});

it("visits the exact same multiset of texts as a nested piece enumeration", () => {
  for (const most of [0, 1, 2, 3]) {
    expectSameTexts(
      textsOfUpTo(most).sort(),
      extensionsOf("", most).sort(),
      `up to ${most} pieces`,
    );
  }
});

it("splits a scope into parts that take each unit, and so each text, exactly once", () => {
  for (const most of [2, 3]) {
    const total = unitCountFor(most);
    const whole = textsOfUpTo(most).sort();
    for (const of of [1, 2, 3, 7, total - 1, total, total + 1]) {
      const units: number[] = [];
      const texts: string[] = [];
      for (let index = 1; index <= of; index += 1) {
        const { first, step, count } = unitsOf(most, { index, of });
        for (let next = 0; next < count; next += 1) {
          units.push(first + next * step);
          texts.push(...visited(first + next * step, most));
        }
      }
      expect(units.sort((a, b) => a - b)).toEqual(Array.from({ length: total }, (_, unit) => unit));
      expectSameTexts(texts.sort(), whole, `${of} parts of up to ${most} pieces`);
    }
  }
  expect(unitsOf(5, undefined)).toEqual({ first: 0, step: 1, count: unitCountFor(5) });
});

it.each([
  { most: 4, remaining: 2 },
  { most: 5, remaining: 3 },
])(
  "visits, for a unit of up to $most pieces, its two pieces and every $remaining more in order",
  ({ most, remaining }) => {
    const units = unitCountFor(most);
    for (const unit of [1, Math.floor(units / 2), units - 1]) {
      const [twoPieces, ...none] = visited(unit, 2);
      expect(none).toEqual([]);
      const actual = visited(unit, most);
      expectSameTexts(actual, extensionsOf(twoPieces!, remaining), `unit ${unit} of ${most}`);
    }
  },
);

// The comparators' reference, written apart from the proof's own code: plain values to
// compare whole.
interface Asked {
  word: string;
  value: string | undefined;
  isSwitch: boolean;
}

const isTermFor =
  ({ word, value }: Asked) =>
  (term: Term) =>
    term.word === word &&
    (term.comparison === ":" ||
      term.comparison === "=" ||
      term.form === "regex" ||
      (word === "include" && canonicalValue(word, term.value) === "unstocked")) &&
    (value === undefined || !isSwitchOption(word) || canonicalValue(word, term.value) === value);

const meaningOf = ({ word, typed, comparison, value, form, exact, negated }: Term) => ({
  word,
  typed: exact ? "" : typed,
  comparison: !exact && typed !== "" ? comparison : undefined,
  value,
  form,
  exact,
  negated,
});

type Rest = ReturnType<typeof meaningOf> | { join: Join; negated: boolean; parts: Rest[] };

// The part without the terms `dropped` names. A group left with one part is that part,
// under the group's minus sign too, and one left with none is nothing.
function restOf(part: Part | null, dropped: (term: Term) => boolean): Rest | null {
  if (!part) return null;
  if (part.type === "term") return dropped(part) ? null : meaningOf(part);
  const parts = part.parts.map((child) => restOf(child, dropped)).filter((kept) => kept !== null);
  if (parts.length === 0) return null;
  if (parts.length > 1) return { join: part.join, negated: part.negated, parts };
  const only = parts[0]!;
  return { ...only, negated: only.negated !== part.negated };
}

function otherOptionsOf(options: DisplayOptions, asked: Asked) {
  const { word, value } = asked;
  const isFor = isTermFor(asked);
  const others = (terms: readonly Term[]) =>
    terms.filter((term) => !isFor(term)).map((term) => ({ ...meaningOf(term), negated: false }));
  return {
    order: word === "order" ? null : options.order,
    direction: word === "order" || word === "direction" ? null : options.direction,
    prefer: word === "prefer" ? null : options.prefer,
    unique: word === "unique" ? null : options.unique,
    unstockedShown: value === "unstocked" ? null : options.unstockedShown,
    extrasShown: word === "unique" || value === "extras" ? null : options.extrasShown,
    replaced: others(options.replaced),
    bracketed: others(options.bracketed),
  };
}

interface Read {
  reading: SearchReading;
  options: DisplayOptions;
}

const read = (text: string): Read => {
  const reading = readAnyLength(text);
  return { reading, options: displayOptionsOf(reading) };
};

const ASKED: Asked[] = [...SETS, ...CLEARS];

// Brackets inside brackets with minus signs before them, where taking a display option
// out leaves a group of one part more than once over, and display options by an alias,
// a shorthand or in another case.
const NESTED = [
  "a",
  "-a",
  "a b",
  "(a or b)",
  "-(a or b)",
  "-(a (-b or c))",
  "-(a (-(b order:cmc) or c))",
  "-(-(a or (order:cmc)))",
  "-(order:cmc (a or order:usd))",
  "((order:cmc))",
  "((-order:cmc))",
  "-(include:unstocked order:cmc)",
  "-(a -(b -(c order:cmc)))",
  "-(a -(-(order:cmc) b))",
  "-((a or b) order:cmc)",
  "-(-(-(a or b) include:extras) direction:desc)",
  "(a or (b (order:cmc or -include:extra)))",
  "a -(order:cmc direction:desc) b",
  "a -(++ (b or @@))",
  "include:EXTRAS a",
  "a include:extra",
  "a -include:Unstocked",
  "a include:unstoc\u212Aed",
  "SORT:usd a",
  'a order:"cmc"',
  "a unique:Art prefer:OLDEST",
];

it("judges two readings the same as a reference written apart from the proof does", () => {
  const twoPieces = textsOfUpTo(2).map(read);
  const nested = NESTED.map(read);
  const pairs: [Read, Read][] = [];
  for (const [index, one] of twoPieces.entries()) {
    pairs.push([one, twoPieces[(index + 13) % twoPieces.length]!]);
  }
  for (const one of nested) for (const other of nested) pairs.push([one, other]);

  const disagreements: string[] = [];
  const verdicts = { same: 0, different: 0 };
  const judge = (a: Read, b: Read, asked: Asked) => {
    const { word, value, isSwitch } = asked;
    const isFor = isTermFor(asked);
    const rest = isDeepStrictEqual(restOf(a.reading.root, isFor), restOf(b.reading.root, isFor));
    const others = isDeepStrictEqual(
      otherOptionsOf(a.options, asked),
      otherOptionsOf(b.options, asked),
    );
    verdicts[rest ? "same" : "different"] += 1;
    verdicts[others ? "same" : "different"] += 1;
    const agrees =
      sameWithout(a.reading.root, b.reading.root, word, value, isSwitch) === rest &&
      (without(a.reading.root, word, value, isSwitch) ===
        without(b.reading.root, word, value, isSwitch)) ===
        rest &&
      sameOptionsBesides(a.options, b.options, word, value, isSwitch) === others &&
      (optionsBesides(a.options, word, value, isSwitch) ===
        optionsBesides(b.options, word, value, isSwitch)) ===
        others;
    if (!agrees) {
      const besides = value === undefined ? `${word}:` : `${word}:${value}`;
      disagreements.push(`${a.reading.text} | ${b.reading.text} | besides ${besides}`);
    }
  };

  const judgeWhole = ({ reading: a }: Read, { reading: b }: Read) => {
    const whole = isDeepStrictEqual(
      restOf(a.root, () => false),
      restOf(b.root, () => false),
    );
    verdicts[whole ? "same" : "different"] += 1;
    if (samePart(a.root, b.root) !== whole || (outline(a.root) === outline(b.root)) !== whole) {
      disagreements.push(`${a.text} | ${b.text} | whole`);
    }
  };

  for (const one of [...twoPieces, ...nested]) {
    const { text, root } = one.reading;
    judgeWhole(one, read(writeSearch(root)));
    for (const set of SETS) judge(one, read(setDisplayOption(text, set.word, set.value)), set);
    for (const clear of CLEARS) {
      judge(one, read(clearDisplayOption(text, clear.word, clear.value)), clear);
    }
  }
  for (const [a, b] of pairs) {
    judgeWhole(a, b);
    for (const asked of ASKED) judge(a, b, asked);
  }

  expect(disagreements).toEqual([]);
  // Each verdict many times over: agreeing on one alone would show little.
  expect(verdicts.same).toBeGreaterThan(1000);
  expect(verdicts.different).toBeGreaterThan(1000);
});

it("tells apart two sets of display options that differ in any one field", () => {
  const emptyOptions = displayOptionsOf(readAnyLength(""));
  expect(Object.keys(emptyOptions).sort()).toEqual(Object.keys(CHECKED_DISPLAY_OPTION_KEYS).sort());

  const base = displayOptionsOf(
    readAnyLength("order:cmc direction:desc prefer:oldest unique:prints include:unstocked a"),
  );
  const sampleTerm = readAnyLength("order:cmc").terms[0]!;
  const fieldMutations: Partial<DisplayOptions>[] = [
    { order: "usd" },
    { direction: "asc" },
    { prefer: "newest" },
    { unique: "art" },
    { unstockedShown: false },
    { extrasShown: true },
    { replaced: [sampleTerm] },
    { bracketed: [sampleTerm] },
  ];
  for (const patch of fieldMutations) {
    const mutated: DisplayOptions = { ...base, ...patch };
    for (const asked of ASKED) {
      const { word, value, isSwitch } = asked;
      const others = isDeepStrictEqual(otherOptionsOf(base, asked), otherOptionsOf(mutated, asked));
      expect(sameOptionsBesides(base, mutated, word, value, isSwitch)).toBe(others);
      expect(
        optionsBesides(base, word, value, isSwitch) ===
          optionsBesides(mutated, word, value, isSwitch),
      ).toBe(others);
    }
  }
});

// Texts where a value is cut short, or a quote or a slash decides what stays open.
const CUT_SHORT = [
  "",
  " ",
  '("a',
  "((a",
  "o:/a\\/b/(c",
  'c:/"x',
  "a\u2011b (order:cmc",
  '“hello" (a',
  "‘hello' (a",
  "sort=usd direction:desc ++ include:unstocked include:extras",
  "a \u212A order:usd",
  "-(order:cmc a)",
  "cn:8o:/a(b/",
  'cn:8"a (b',
  '-cn:8"a',
  '-cn:8"a (b',
  'not:x"a',
  "not:x'a(b",
  'is:foil-a"b',
  'is:foil--"a',
  "is:foil-a",
  'is>foil."a',
  'pow>tou"a',
  'pow>toughness"a (',
  'POW>TOU"a',
  '-pow>tou"a',
  'usd>tou"a',
  'usd>cmc"a',
  'pow=x"a(',
  'pow=."a',
  'pow=-.5"a',
  'o:"\u2011-"',
  'o:"\u2011-" (a',
  '(o:\u2011"a',
  "t:b/(a",
  'f>"ire x " (t:phoenix',
  'f>"ire (dragon)" (t:dragon',
  'f>"ire /x/"',
  'pow>" er "',
  "s>/!(power",
  "o:/a(",
  "c:/a(b/",
  "c:/a(b",
  '!"a(',
  "!'a(",
  '(-"a',
  'a"b(c',
  "(a'b'(c",
  "((a) or (b",
  "(a) 'b (c",
  "(a)/(b",
  "(a) ’b) (c",
];

it("keeps unclosedOf and readSyntax equivalent to readAnyLength on every text of two pieces and on values cut short, at every end slice takes", () => {
  const withoutTreatment = (reading: object) =>
    JSON.stringify(reading, (key, value: unknown) => (key === "treatment" ? undefined : value));

  const wrong: string[] = [];
  for (const text of [...textsOfUpTo(2), ...CUT_SHORT]) {
    const full = readAnyLength(text);
    if (withoutTreatment(readSyntax(text)) !== withoutTreatment(full)) {
      wrong.push(`readSyntax(${JSON.stringify(text)})`);
    }
    if (unclosedOf(text) !== full.unclosed) wrong.push(`unclosedOf(${JSON.stringify(text)})`);
    // unclosedOf keeps its last two answers by the slice, so each end slice rounds,
    // counts from the back or clamps comes just before an integer one.
    const ends = [NaN, Infinity, -Infinity];
    for (let end = -text.length - 1; end <= text.length + 1; end += 1) {
      ends.push(end - 0.5, end + 0.5, end);
    }
    for (const end of ends) {
      if (unclosedOf(text, end) !== readAnyLength(text.slice(0, end)).unclosed) {
        wrong.push(`unclosedOf(${JSON.stringify(text)}, ${end})`);
      }
    }
  }
  expect(wrong).toEqual([]);
});

// Search refuses a text whose brackets don't pair. The set and clear
// properties count skipped stretches, so they see an edit that adds a ) closing nothing
// (LOC-123), but not one that leaves a ( open: that is text left unclosed, not skipped.
it("never sets or clears a display option into brackets that don't pair, on every text of two pieces", () => {
  const wrong: string[] = [];
  const check = (text: string, did: string, result: string) => {
    if (unpairedBracket(readAnyLength(result))) {
      wrong.push(`${did} on ${JSON.stringify(text)} gives ${JSON.stringify(result)}`);
    }
  };
  for (const text of [...textsOfUpTo(2), ...NESTED, ...CUT_SHORT]) {
    if (unpairedBracket(readAnyLength(text))) continue;
    for (const { word, value } of SETS) {
      check(text, `set ${word}:${value}`, setDisplayOption(text, word, value));
    }
    for (const { word, value } of CLEARS) {
      check(text, `clear ${word}:${value ?? ""}`, clearDisplayOption(text, word, value));
    }
  }
  expect(wrong).toEqual([]);
});

const CLEAR_EDIT = "if (!doomed) return text;\n  return edit(text, deletions(reading, doomed));";

// Taking a term out no longer leaves a space where its neighbours would touch.
const JOINS_NEIGHBOURS: Replacement = {
  file: "src/lib/search/display-options.ts",
  find: "return !isSpaceAt(text, start - 1) && !isSpaceAt(text, end);",
  replace: "return false;",
};

it("reports BROKEN on every property when search-text code is broken", async () => {
  await inCheckoutCopy(async (checkout) => {
    const mutants: Array<Replacement & { text: string; property: string }> = [
      {
        file: "src/lib/search/reader.ts",
        find: "span: { start, end },",
        replace: "span: { start, end: start },",
        text: "a",
        property: "reads-any-text",
      },
      // unclosedOf calls a bracket inside a colour's value open, so setting a display
      // option closes it with a `)` that the reader skips (LOC-123).
      {
        file: "src/lib/search/reader.ts",
        find: "if (!startsTermAt(text, i))",
        replace: "if (false && !startsTermAt(text, i))",
        text: "c:(",
        property: "set-keeps-the-search",
      },
      {
        file: "src/lib/search/writer.ts",
        find: 'return root ? writePart(root, undefined) : "";',
        replace: 'return root ? "a" : "";',
        text: "t:b",
        property: "writes-back-the-same",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "const termText = plainTerm ?? `${word}:${canonical}`;",
        replace: "return text; const termText = plainTerm ?? `${word}:${canonical}`;",
        text: "a",
        property: "set-takes-effect",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "return text.length === 0 ? termText : appendText(text, unclosedOf(text), termText);",
        replace: "return termText;",
        text: "a",
        property: "set-keeps-the-search",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "return text.length === 0 ? termText : appendText(text, unclosedOf(text), termText);",
        replace: 'return text.replace("include:extras", "") + " " + termText;',
        text: "a include:extras",
        property: "set-keeps-the-search",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "if (term.word !== word || readsComparisonAsName(term)) return false;",
        replace: "if (term.word !== word) return false;",
        text: 'order>"" order:cmc',
        property: "set-keeps-the-search",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "  if (\n    plainTerm !== undefined &&\n    text.length >= entry.plainTermLen &&\n    text.charCodeAt(text.length - 1) === entry.plainTermLastCode &&\n    alreadyAtEnd(text, info, switchMention, plainTerm)\n  ) {\n    return text;\n  }",
        replace:
          '  if (\n    plainTerm !== undefined &&\n    text.length >= entry.plainTermLen &&\n    text.charCodeAt(text.length - 1) === entry.plainTermLastCode &&\n    alreadyAtEnd(text, info, switchMention, plainTerm)\n  ) {\n    return text + " ";\n  }',
        text: "a",
        property: "set-twice-is-once",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: CLEAR_EDIT,
        replace: "if (!doomed) return text;\n  return text;",
        text: "a order:cmc",
        property: "clear-removes",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: CLEAR_EDIT,
        replace: 'if (!doomed) return text;\n  return "";',
        text: "a order:cmc",
        property: "clear-keeps-the-search",
      },
      {
        ...JOINS_NEIGHBOURS,
        text: "t:a(order:cmc)b",
        property: "clear-keeps-the-search",
      },
      {
        file: "src/lib/search/display-options.ts",
        find: "if (info && !mightMentionInfo(text, info, switchMention)) return text;",
        replace: 'if (info && !mightMentionInfo(text, info, switchMention)) return text + " ";',
        text: "a order:cmc",
        property: "clear-twice-is-once",
      },
    ];

    for (const mutant of mutants) {
      const putBack = await replaceIn(checkout, mutant);
      try {
        const ran = await proveIn(checkout, "--text", mutant.text);
        expect(ran.code, `mutant for ${mutant.property} should fail`).toBe(1);
        expect(ran.out).toContain(`BROKEN  ${mutant.property}:`);
      } finally {
        await putBack();
      }
    }
  });
}, 30_000);

it("reports the same breaks across three worker threads as on one, and across parts as whole, and writes no record", async () => {
  await inCheckoutCopy(async (checkout) => {
    // Up to three pieces: enough texts for several worker threads to share and merge.
    await replaceIn(checkout, {
      file: "src/tools/prove-search-text.ts",
      find: "const MAX_PIECES = 4;",
      replace: "const MAX_PIECES = 3;",
    });
    await replaceIn(checkout, {
      file: "src/lib/search/display-options.ts",
      find: CLEAR_EDIT,
      replace: 'if (!doomed) return text;\n  return "";',
    });

    const recordFile = join(checkout, "broken-coverage.json");
    const one = await proveIn(checkout, "--workers", "1");
    const three = await proveIn(
      checkout,
      "--workers",
      "3",
      "--write-record",
      "--record-file",
      recordFile,
    );

    expect(one.code).toBe(1);
    expect(three.code).toBe(1);
    expect(one.err).toBe("");
    expect(three.err).toBe("");
    expect(three.out).toContain(`Wrote no usual entry to ${recordFile}: a property is broken.`);
    expect(await readdir(checkout)).not.toContain("broken-coverage.json");

    const normalize = (out: string) =>
      out
        .replace(/ in [\d.]+ s\n/, "\n")
        .replace(`Wrote no usual entry to ${recordFile}: a property is broken.\n`, "");
    const normalizedOne = normalize(one.out);
    expect(normalizedOne).toContain(
      `${textsOfUpTo(3).length.toLocaleString("en-US")} texts checked`,
    );
    expect(normalizedOne).toMatch(
      /BROKEN {2}clear-keeps-the-search:.*\n {8}\d{1,3}(,\d{3})+ breaks/,
    );
    expect(normalize(three.out)).toBe(normalizedOne);

    // Two parts check the scope's texts between them, and find its breaks.
    const counts = (out: string) =>
      [...out.matchAll(/^([\d,]+) texts checked|^ {8}([\d,]+) breaks/gm)].map((match) =>
        Number((match[1] ?? match[2])!.replaceAll(",", "")),
      );
    const halves: number[][] = [];
    for (const part of ["1/2", "2/2"]) {
      const ran = await proveIn(
        checkout,
        "--part",
        part,
        "--write-record",
        "--record-file",
        recordFile,
      );
      expect(ran.code).toBe(1);
      expect(ran.out).toContain(`Wrote no usual entry to ${recordFile}: a property is broken.`);
      halves.push(counts(ran.out));
    }
    const summed = halves[0]!.map((count, i) => count + halves[1]![i]!);
    expect(summed).toEqual(counts(one.out));
    expect(await readdir(checkout)).not.toContain("broken-coverage.json");
  });
}, 60_000);

it("runs nothing in a worker thread that isn't the proof's own", async () => {
  await inCheckoutCopy(async (checkout) => {
    const launcher = 'workerData: { mode: "main", inputsSha256, inputFiles },';
    for (const payload of ['{ task: "another tool\'s" }', '{ mode: "main" }']) {
      const putBack = await replaceIn(checkout, {
        file: "src/tools/prove-search-text.mjs",
        find: launcher,
        replace: `workerData: ${payload},`,
      });
      try {
        expect(await proveIn(checkout, "--inputs-hash")).toEqual({ code: 0, out: "", err: "" });
      } finally {
        await putBack();
      }
    }
  });
});
