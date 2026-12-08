import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

function changesScript() {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const changes = workflow.split(/^ {6}- /m).find((step) => /^ {8}id: changes$/m.test(step));
  const block = changes?.match(/^ {8}run: \|[+-]?\n((?: {10}[^\n]*\n|\n)+)/m)?.[1];
  if (!block) throw new Error("Read the changes step's Bash script from .github/workflows/ci.yml");
  return block.replace(/^ {10}/gm, "");
}

it.each([
  {
    source: "src/lib/search/example.ts",
    target: "docs/example.ts",
    expected: { rust: "true" },
  },
  {
    source: "docs/example.ts",
    target: "src/lib/search/example.ts",
    expected: { rust: "true" },
  },
  {
    source: "docs/old.md",
    target: "docs/new.md",
    expected: { dependencies: "false", rust: "false" },
  },
  {
    source: "docs/main.rs",
    target: "searchd/src/main.rs",
    expected: { dependencies: "false", rust: "true" },
  },
  {
    source: "searchd/Cargo.lock",
    target: "docs/Cargo.lock",
    expected: { rust: "true" },
  },
  {
    source: "docs/daemon-search.ts",
    target: "src/db/search/daemon-search.ts",
    expected: { rust: "true" },
  },
  {
    source: "docs/engine.ts",
    target: "src/db/search/engine.ts",
    expected: { rust: "true" },
  },
  ...[
    "fold",
    "shown-printings",
    "prices",
    "shops",
    "card-names",
    "schema",
    "stock",
    "geography",
    "query",
  ].map((name) => ({
    source: `docs/${name}.ts`,
    target: `src/db/${name}.ts`,
    expected: { rust: "true" },
  })),
  {
    source: "docs/migration.sql",
    target: "drizzle/0071_test/migration.sql",
    expected: { rust: "true" },
  },
  {
    source: "docs/hidden-tag-file.ts",
    target: "src/lib/hidden-tag-file.ts",
    expected: { rust: "true" },
  },
  {
    source: "docs/hidden-tags.json",
    target: "data/hidden-tags.json",
    expected: { rust: "true" },
  },
  {
    source: "docs/languages.ts",
    target: "src/lib/scryfall/languages.ts",
    expected: { rust: "true" },
  },
  {
    source: "docs/env.ts",
    target: "src/lib/env.ts",
    expected: { rust: "true" },
  },
  {
    source: "docs/schedule.ts",
    target: "src/lib/schedule.ts",
    expected: { rust: "false" },
  },
  {
    source: "bun.lock",
    target: "docs/bun.lock",
    expected: { dependencies: "true" },
  },
  {
    source: "docs/bunfig.toml",
    target: "bunfig.toml",
    expected: { dependencies: "true" },
  },
  // A change to a dependency changes bun.lock too, or the frozen install fails. A change to
  // package.json alone, such as decision 36's version bump, changes no installed package.
  {
    source: "docs/package.json",
    target: "package.json",
    expected: { dependencies: "false" },
  },
  {
    source: "docs/bun.lock",
    target: "src/bun.lock",
    expected: { dependencies: "false" },
  },
])("classifies a rename from $source to $target", ({ source, target, expected }) => {
  const script = changesScript();

  const cwd = mkdtempSync(join(tmpdir(), "lcb-ci-changes-"));
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("GIT_")) delete env[name];
  }
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const commit = (message: string) =>
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "commit",
      "--no-gpg-sign",
      "-qm",
      message,
    );

  try {
    git("init", "-q", "--template=");
    git("config", "diff.renames", "true");
    mkdirSync(dirname(join(cwd, source)), { recursive: true });
    mkdirSync(dirname(join(cwd, target)), { recursive: true });
    writeFileSync(join(cwd, source), "unchanged content\n");
    git("add", source);
    commit("add original file");
    const base = git("rev-parse", "HEAD");
    git("mv", source, target);
    commit("rename file");

    const output = join(cwd, "outputs");
    const stdout = execFileSync("bash", ["-e", "-c", script], {
      cwd,
      encoding: "utf8",
      env: {
        ...env,
        BASE: base,
        GITHUB_SHA: "HEAD",
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: cwd,
      },
    });
    expect(stdout).not.toContain("No base to compare with");
    const outputs = Object.fromEntries(
      readFileSync(output, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("=", 2)),
    );
    expect(outputs).toMatchObject(expected);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
