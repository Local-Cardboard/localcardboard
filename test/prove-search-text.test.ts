import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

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
