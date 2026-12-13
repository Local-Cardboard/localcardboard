import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

// The Bash of CI's Detect what changed step, as .github/workflows/ci.yml runs it.
function changesScript() {
  const workflow = read(".github/workflows/ci.yml");
  const changes = workflow.split(/^ {6}- /m).find((step) => /^ {8}id: changes$/m.test(step));
  const block = changes?.match(/^ {8}run: \|[+-]?\n((?: {10}[^\n]*\n|\n)+)/m)?.[1];
  if (!block) throw new Error("Read the changes step's Bash from .github/workflows/ci.yml");
  return block.replace(/^ {10}/gm, "");
}

// Runs the step once per case, each on a commit of its own in one throwaway repository,
// and prints its outputs. `edit <path>` changes one file, `move <old> <new>` moves one, and
// `base [<commit>]` runs with that base and no new commit.
const HARNESS = `
set -euo pipefail
git init -q -b main --template=
git commit -q --allow-empty -m base
n=0
while read -r -u 3 kind a b; do
  n=$((n + 1))
  base=$(git rev-parse HEAD)
  case $kind in
    edit) mkdir -p "$(dirname "$a")"; echo "$n" >> "$a"; git add "$a"; git commit -qm "$n" ;;
    move) mkdir -p "$(dirname "$a")" "$(dirname "$b")"; echo "$n" > "$a"; git add "$a"
      git commit -qm "$n"; base=$(git rev-parse HEAD); git mv "$a" "$b"; git commit -qm "$n moved" ;;
    base) base=$a ;;
  esac
  : > "$GITHUB_OUTPUT"
  BASE=$base GITHUB_SHA=$(git rev-parse HEAD) bash -e "$1" > /dev/null
  paste -sd ' ' "$GITHUB_OUTPUT"
done 3<&0 < /dev/null
`;

const outputs = (dependencies: boolean, rustDependencies: boolean, rust: boolean) =>
  `dependencies=${dependencies} rust_dependencies=${rustDependencies} rust=${rust}`;
const DAEMON = outputs(false, false, true);
const NONE = outputs(false, false, false);
const ALL = outputs(true, true, true);

// The daemon tests skip without an lcb-search built from the change. So the daemon's checks
// cover each source file in the search fallback model's code facts, each module those tests
// import, the land lists search reads, and health, which reports the search path.
const daemonFiles = [
  ...read(".agents/skills/verify-search-fallback/code-facts.tsv")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split("\t")[1]!),
  ...[
    ...read("test/search-daemon.test.ts").matchAll(/^import (?!type )[^;]* from "@\/(.+)";$/gm),
  ].map(([, module]) => `src/${module}.ts`),
  "data/land-lists.json",
  "src/lib/land-list-file.ts",
  "src/lib/health/index.ts",
];

const expected = new Map<string, string>([
  ...daemonFiles.map((path): [string, string] => [`edit ${path}`, DAEMON]),
  // A moved file counts under both names, so code moved out of the daemon's files still
  // runs its checks.
  ["move src/app/api/daemon-failure.ts docs/daemon-failure.ts", DAEMON],
  ["move docs/daemon.ts src/lib/health/daemon.ts", DAEMON],
  ["move docs/old.md docs/new.md", NONE],
  // Prose, and code that never reaches search, skip them.
  ["edit docs/agents/git.md", NONE],
  ["edit AGENTS.md", NONE],
  ["edit .agents/skills/verify-search-fallback/SKILL.md", NONE],
  ["edit docs/api/card-trip.ts", NONE],
  ["edit src/lib/deck/command.ts", NONE],
  // The audits keep their own files.
  ["edit bun.lock", outputs(true, false, false)],
  ["edit bunfig.toml", outputs(true, false, false)],
  ["edit searchd/Cargo.lock", outputs(false, true, true)],
  ["edit searchd/Cargo.toml", outputs(false, true, true)],
  ["edit .github/workflows/ci.yml", ALL],
  // No base, or one the clone lacks such as a new branch's zeros, runs everything.
  ["base", ALL],
  ["base 0000000000000000000000000000000000000000", ALL],
]);

it("picks the checks for each change from the files it touches", () => {
  const dir = mkdtempSync(join(tmpdir(), "lcb-ci-changes-"));
  try {
    const script = join(dir, "changes.sh");
    writeFileSync(script, changesScript());
    mkdirSync(join(dir, "repo"));
    const env = { ...process.env };
    for (const name of Object.keys(env)) {
      if (name.startsWith("GIT_")) delete env[name];
    }
    const stdout = execFileSync("bash", ["-c", HARNESS, "harness", script], {
      cwd: join(dir, "repo"),
      input: [...expected.keys()].join("\n") + "\n",
      encoding: "utf8",
      env: {
        ...env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.com",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.com",
        GITHUB_OUTPUT: join(dir, "outputs"),
        RUNNER_TEMP: dir,
      },
    });
    const lines = stdout.trimEnd().split("\n");
    const actual = Object.fromEntries([...expected.keys()].map((change, k) => [change, lines[k]]));
    expect(actual).toEqual(Object.fromEntries(expected));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
