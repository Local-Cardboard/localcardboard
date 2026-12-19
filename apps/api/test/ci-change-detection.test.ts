import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";

const read = (path: string) => readFileSync(path, "utf8");

function changesScript() {
  const workflow = read("../../.github/workflows/ci.yml");
  const changes = workflow.split(/^ {6}- /m).find((step) => /^ {8}id: changes$/m.test(step));
  const block = changes?.match(/^ {8}run: \|[+-]?\n((?: {10}[^\n]*\n|\n)+)/m)?.[1];
  if (!block) throw new Error("Read the changes step's Bash from .github/workflows/ci.yml");
  return block.replace(/^ {10}/gm, "");
}

const script = changesScript();
const env = gitFixtureEnv();
let cwd: string;

function git(...args: string[]) {
  execFileSync("git", args, { cwd, env });
}

beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), "lcb-ci-changes-"));
  git("init", "-q", "-b", "main", "--template=");
  git("commit", "-q", "--allow-empty", "-m", "base");
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function repoPath(path: string) {
  return /^(?:src|test|searchd|data|drizzle)\//.test(path) ? "apps/api/" + path : path;
}
function edit(path: string) {
  path = repoPath(path);
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  appendFileSync(join(cwd, path), "edit\n");
  git("add", path);
  git("commit", "-qm", path);
}

function checks(base = "HEAD^", head = "HEAD", event = "pull_request") {
  const output = join(cwd, "outputs");
  writeFileSync(output, "");
  execFileSync("bash", ["-ec", script], {
    cwd,
    stdio: "pipe",
    env: {
      ...env,
      GITHUB_EVENT_NAME: event,
      BASE: base,
      GITHUB_SHA: head,
      GITHUB_OUTPUT: output,
      RUNNER_TEMP: cwd,
    },
  });
  return read(output)
    .trim()
    .split("\n")
    .filter((line) => line.endsWith("=true"))
    .map((line) => line.split("=")[0]);
}

const facts = read("../../.agents/skills/verify-search-fallback/code-facts.tsv")
  .split("\n")
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => line.split("\t")[1]!);
const daemonTests = [
  "test/search-coverage.test.ts",
  "test/search-daemon.test.ts",
  "test/search-publication.test.ts",
  "test/search-daemon-fixture.ts",
];
const imports = daemonTests.flatMap((file) => [
  ...read(file).matchAll(/^import (?!type )[^;]* from "([@.])\/(.+)";$/gm),
]);
// importSnapshot reads the type catalogs. daemonManaLines builds on four search fixtures.
const catalogs = "test/fixtures/scryfall/catalogs";
const publicationInputs = [
  "src/imports/command.ts",
  "src/lib/scryfall/import.ts",
  "src/lib/stock-file.ts",
  ...readdirSync(catalogs).map((file) => `${catalogs}/${file}`),
  "test/fixtures/search/printings.jsonl",
  "test/fixtures/search/mana.jsonl",
  "test/fixtures/search/type-rules.jsonl",
  "test/fixtures/search/stat-mana-rules.jsonl",
];
const daemonFiles = new Set([
  ...facts,
  ...imports.map(([, prefix, name]) => (prefix === "@" ? "src/" : "test/") + name + ".ts"),
  ...daemonTests,
  ...publicationInputs,
  "src/imports/stock.ts",
  "src/imports/shops.ts",
  "src/imports/scryfall.ts",
  "src/imports/tags.ts",
  "src/imports/prices.ts",
  "src/lib/shop-import.ts",
  "src/lib/scryfall/tag-import.ts",
  "src/lib/mtgjson/import.ts",
  "test/import-command.test.ts",
  "data/hidden-tags.json",
  "data/land-lists.json",
  "test/fixtures/scryfall/default-cards.jsonl",
  "test/fixtures/suggest-cards.jsonl",
  "test/fixtures/suggest-sets.jsonl",
  "src/lib/land-list-file.ts",
  "src/lib/health/index.ts",
  "src/app/api/health/route.ts",
  "src/db/search/résumé.ts",
]);

const all = ["dependencies", "rust_dependencies", "rust"];

it.each([...daemonFiles])("runs the daemon checks for %s", (path) => {
  edit(path);
  expect(checks()).toEqual(["rust"]);
});

it.each([
  ...publicationInputs.flatMap((path) => [
    [path, "docs/agents/moved-input.md", ["rust"]] as const,
    ["docs/agents/moved-input.md", path, ["rust"]] as const,
  ]),
  ["src/lib/shop-import.ts", "src/lib/other.ts", ["rust"]],
  ["src/lib/other.ts", "src/lib/shop-import.ts", ["rust"]],
  ["src/app/api/daemon-failure.ts", "docs/daemon-failure.ts", ["rust"]],
  ["docs/daemon.ts", "src/lib/health/daemon.ts", ["rust"]],
  ["test/fixtures/suggest-cards.jsonl", "docs/suggest-cards.jsonl", ["rust"]],
  ["docs/cards.jsonl", "test/fixtures/suggest-cards.jsonl", ["rust"]],
  ["test/fixtures/suggest-sets.jsonl", "docs/suggest-sets.jsonl", ["rust"]],
  ["docs/sets.jsonl", "test/fixtures/suggest-sets.jsonl", ["rust"]],
  ["docs/agents/old.md", "docs/agents/new.md", ["docs_only"]],
  ["src/old.ts", "docs/agents/moved.md", []],
  ["docs/agents/moved.md", "src/new.ts", []],
] as const)("checks both names when moving %s to %s", (from, to, expected) => {
  git("rm", "-q", "--ignore-unmatch", repoPath(to));
  edit(from);
  mkdirSync(dirname(join(cwd, repoPath(to))), { recursive: true });
  git("mv", repoPath(from), repoPath(to));
  git("commit", "-qm", "move");
  expect(checks()).toEqual(expected);
});

it.each([
  ["docs/agents/git.md", ["docs_only"]],
  ["docs/architecture.md", ["docs_only"]],
  ["AGENTS.md", ["docs_only"]],
  [".agents/skills/verify-search-fallback/SKILL.md", ["docs_only"]],
  ["docs/research/example-note.md", ["docs_only"]],
  ["docs/api/card-trip.ts", []],
  ["docs/api/contract.ts", []],
  ["docs/api/README.md", []],
  ["docs/audit/tool.mjs", []],
  ["docs/agents/tool.ts", []],
  ["src/tools/check-guides.ts", []],
  ["docs/unknown/file.md", []],
  ["unknown.md", []],
  [".agents/skills/verify-search-fallback/code-facts.tsv", []],
  ["src/lib/deck/command.ts", []],
  ["test/fixtures/moxfield-deck.json", []],
  ["test/fixtures/suggest-golden.json", []],
  [".agents/skills/verify-localcardboard/features/suggest.md", ["docs_only"]],
  ["bun.lock", ["dependencies"]],
  ["bunfig.toml", ["dependencies"]],
  ["searchd/Cargo.lock", ["rust_dependencies", "rust"]],
  ["searchd/Cargo.toml", ["rust_dependencies", "rust"]],
  [".github/weekly_health.py", []],
  [".github/workflows/ci.yml", all],
] as const)("selects the checks for %s", (path, expected) => {
  edit(path);
  expect(checks()).toEqual(expected);
});

it.each(["", "0".repeat(40)])("runs all checks with missing base '%s'", (base) => {
  expect(checks(base)).toEqual(all);
});

it("runs all checks when Git cannot read the commit under test", () => {
  expect(checks("HEAD", "0".repeat(40))).toEqual(all);
});

it("only shortens PRs and pushes with a nonempty documentation diff", () => {
  edit("README.md");
  expect(checks("HEAD^", "HEAD", "push")).toEqual(["docs_only"]);
  expect(checks("HEAD^", "HEAD", "schedule")).toEqual(all);
  expect(checks("HEAD")).toEqual(all);
  edit("src/app.ts");
  expect(checks("HEAD~2")).toEqual([]);
});

it.each([
  ["docs/agents/deleted.md", ["docs_only"]],
  ["docs/api/deleted.ts", []],
] as const)("checks the deleted path %s", (path, expected) => {
  edit(path);
  git("rm", path);
  git("commit", "-qm", "delete");
  expect(checks()).toEqual(expected);
});
