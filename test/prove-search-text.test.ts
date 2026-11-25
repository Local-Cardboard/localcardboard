import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFile, cp, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const proveIn = (checkout: string, ...args: string[]) => {
  const tool = join(checkout, "src/tools/prove-search-text.mjs");
  const ran = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
};
const prove = (...args: string[]) => proveIn(".", ...args);

async function inTemporaryDirectory(body: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "lcb-search-record-"));
  try {
    await body(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

it.each([
  [["--text", " -a"], " -a"],
  [["--text= -a"], " -a"],
  [["--text", "--"], "--"],
  [["--text", "--a"], "--a"],
  [["--text", "-(-or)"], "-(-or)"],
  [["--text=-a"], "-a"],
])("checks exactly the text given by %j", (args, text) => {
  const ran = prove(...args);

  expect(ran.err).toBe("");
  expect(ran.code).toBe(0);
  const [first, ...properties] = ran.out.trimEnd().split("\n");
  expect(first).toContain(`1 texts checked (the text ${JSON.stringify(text)}) in `);
  expect(properties).toEqual(Array(8).fill(expect.stringMatching(/^holds {3}/)));
});

it("refuses a misspelled option and --text with no value", () => {
  expect(prove("--txet", "a")).toMatchObject({
    code: 1,
    err: expect.stringContaining("Unknown option '--txet'"),
  });
  expect(prove("--text")).toMatchObject({
    code: 1,
    err: expect.stringContaining("Option '--text <value>' argument missing"),
  });
});

it("takes a worker count, and refuses one that isn't a whole number from 1", () => {
  expect(prove("--workers", "2", "--text", "a")).toMatchObject({ code: 0, err: "" });
  for (const count of ["0", "2.5", "x"]) {
    expect(prove(`--workers=${count}`, "--text", "a")).toMatchObject({
      code: 1,
      err: expect.stringContaining(`--workers takes a whole number from 1, not ${count}`),
    });
  }
});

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

it("hashes the files the proof runs: the same in another checkout, and changed by an edit", async () => {
  const here = prove("--inputs-hash");
  expect(here).toMatchObject({ code: 0, err: "", out: expect.stringMatching(/^[0-9a-f]{64}\n$/) });

  await inTemporaryDirectory(async (checkout) => {
    const loaded = [
      "src/lib/search",
      "src/lib/scryfall/languages.ts",
      "src/tools/prove-search-text.mjs",
      "src/tools/prove-search-text.ts",
      "tsconfig.json",
    ];
    for (const path of loaded) await cp(path, join(checkout, path), { recursive: true });
    await symlink(resolve("node_modules"), join(checkout, "node_modules"));
    expect(proveIn(checkout, "--inputs-hash")).toEqual(here);

    await appendFile(join(checkout, "src/lib/search/writer.ts"), "// a comment\n");
    const edited = proveIn(checkout, "--inputs-hash");
    expect(edited).toMatchObject({ code: 0, out: expect.stringMatching(/^[0-9a-f]{64}\n$/) });
    expect(edited.out).not.toBe(here.out);
  });
});

it("refuses --write-record with --text, and writes no record", async () => {
  await inTemporaryDirectory(async (directory) => {
    const file = join(directory, "coverage.json");
    expect(prove("--write-record", "--record-file", file, "--text", "a")).toMatchObject({
      code: 1,
      err: expect.stringContaining("--write-record records a whole scope, so it takes no --text"),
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
    const inputsSha256 = prove("--inputs-hash").out.trim();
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
      expect(check()).toMatchObject(missing);
      await writeFile(file, JSON.stringify({ [other]: entry(inputsSha256) }));
      expect(check()).toMatchObject(missing);
      await writeFile(file, JSON.stringify({ [scope]: entry("0".repeat(64)) }));
      expect(check()).toMatchObject({ code: 1, out: expect.stringContaining("for other files") });
      await writeFile(file, JSON.stringify({ [scope]: entry(inputsSha256) }));
      expect(check()).toMatchObject({ code: 0, out: expect.stringContaining("for these files") });
    });
  },
);

it("has a usual entry in the coverage record for the files as they are", () => {
  expect(prove("--check-record")).toMatchObject({
    code: 0,
    err: "",
    out: expect.stringContaining("for these files"),
  });
});
