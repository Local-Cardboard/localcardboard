import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HOOK = (
  JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
    "simple-git-hooks": { "pre-commit": string };
  }
)["simple-git-hooks"]["pre-commit"];
const DOWNLOADERS = ["npx", "npm", "bunx", "bun"];

let dir: string;
let checkout: string;
let called: string;

function runHook() {
  const stubs = join(dir, "stubs");
  return spawnSync("sh", ["-c", HOOK], {
    cwd: checkout,
    env: { ...process.env, PATH: `${stubs}:${process.env.PATH}` },
    encoding: "utf8",
  });
}

function install(tool: string): void {
  const bin = join(checkout, "node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${called}"\n`);
  chmodSync(join(bin, tool), 0o755);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-pre-commit-"));
  checkout = join(dir, "checkout");
  called = join(dir, "called");
  mkdirSync(checkout);
  mkdirSync(join(dir, "stubs"));
  for (const tool of DOWNLOADERS) {
    writeFileSync(join(dir, "stubs", tool), `#!/bin/sh\necho "${tool} $*" >> "${called}"\n`);
    chmodSync(join(dir, "stubs", tool), 0o755);
  }
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the pre-commit hook in a checkout without installed dependencies", () => {
  it("stops, names the install command, runs no package runner and writes no file", () => {
    const result = runHook();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bun install --frozen-lockfile");
    expect(existsSync(called)).toBe(false);
    expect(readdirSync(checkout)).toEqual([]);
  });

  it.each(["next", "lint-staged"])("stops when only %s is installed", (tool) => {
    install(tool);

    const result = runHook();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bun install --frozen-lockfile");
    expect(existsSync(called)).toBe(false);
  });
});
