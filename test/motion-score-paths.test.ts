import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob, relative } from "node:path";
import { expect, it } from "vitest";

const WORKFLOW = ".github/workflows/transitions-agent.yml";

function pathFilter() {
  const block = readFileSync(WORKFLOW, "utf8").match(/^ {4}paths:\n((?: {6}- [^\n]*\n)+)/m)?.[1];
  if (!block) throw new Error(`Read on.pull_request.paths from ${WORKFLOW}`);
  return block
    .trimEnd()
    .split("\n")
    .map((line) => line.replace(/^ {6}- "?([^"]*)"?$/, "$1"));
}

function checkoutPatterns() {
  const workflow = readFileSync(WORKFLOW, "utf8");
  // actions/checkout writes the patterns to .git/info/sparse-checkout only with cone mode off.
  if (!/^ {10}sparse-checkout-cone-mode: false$/m.test(workflow)) {
    throw new Error(`Expected sparse-checkout-cone-mode: false in ${WORKFLOW}`);
  }
  const block = workflow.match(/^ {10}sparse-checkout: \|\n((?: {12}[^\n]*\n)+)/m)?.[1];
  if (!block) throw new Error(`Read the checkout's sparse-checkout patterns from ${WORKFLOW}`);
  return block.replace(/^ {12}/gm, "");
}

// GitHub's reading of paths: the last pattern a changed file matches decides, and a "!" one excludes it.
function runsFor(file: string, patterns: string[]) {
  let runs = false;
  for (const pattern of patterns) {
    const excludes = pattern.startsWith("!");
    if (matchesGlob(file, excludes ? pattern.slice(1) : pattern)) runs = !excludes;
  }
  return runs;
}

// The files on disk when the agent scans: these committed, then checked out as actions/checkout does.
function checkedOut(files: string[], patterns: string) {
  const cwd = mkdtempSync(join(tmpdir(), "lcb-motion-checkout-"));
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("GIT_")) delete env[name];
  }
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "--template=");
    for (const file of files) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), "");
    }
    git("add", "-A");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "every file",
    );
    git("config", "core.sparseCheckout", "true");
    const sparse = join(cwd, git("rev-parse", "--git-path", "info/sparse-checkout"));
    mkdirSync(dirname(sparse), { recursive: true });
    writeFileSync(sparse, `\n${patterns}\n`);
    git("read-tree", "-mu", "HEAD");
    return readdirSync(cwd, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(cwd, join(entry.parentPath, entry.name)))
      .filter((file) => !file.startsWith(".git/"))
      .sort();
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

it("runs the score on a PR that changes a file the score reads, and on no other", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
  // A component the site does not have yet, beside shadcn's folder.
  const files = [
    ...new Set([
      ...tracked.filter(Boolean),
      "src/components/card-row.tsx",
      "src/components/card-row.css",
    ]),
  ];
  const read = checkedOut(files, checkoutPatterns());
  expect(read).toContain("src/app/page.tsx");
  expect(read).toContain("src/components/card-row.tsx");
  const patterns = pathFilter();
  expect(files.filter((file) => file !== WORKFLOW && runsFor(file, patterns)).sort()).toEqual(read);
});

it("runs the score on a PR that changes its workflow", () => {
  expect(runsFor(WORKFLOW, pathFilter())).toBe(true);
});
