import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const prove = (...args: string[]) => {
  const ran = spawnSync(process.execPath, ["src/tools/prove-search-text.mjs", ...args], {
    encoding: "utf8",
  });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
};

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
