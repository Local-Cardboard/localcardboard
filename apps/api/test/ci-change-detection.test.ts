import { execFileSync, spawnSync } from "node:child_process";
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

const read = (path: string) => readFileSync(join("../..", path), "utf8");

const workflow = read(".github/workflows/ci.yml");
const steps = workflow.split(/^ {6}- /m);

function stepScript(id: string) {
  const step = steps.find((step) => step.includes(`\n        id: ${id}\n`));
  const block = step?.match(/^ {8}run: \|[+-]?\n((?: {10}[^\n]*\n|\n)+)/m)?.[1];
  if (!block) throw new Error(`Read the ${id} step's Bash from .github/workflows/ci.yml`);
  return block.replace(/^ {10}/gm, "");
}

it("gates database startup and each application step on the selector", () => {
  expect(workflow).not.toMatch(/^    services:/m);
  const step = (name: string) => steps.find((block) => block.startsWith(`name: ${name}\n`));
  for (const name of [
    "Lint",
    "Typecheck",
    "Start PostgreSQL",
    "Migrate database",
    "Test",
    "Restore Next.js build cache",
    "Build",
  ]) {
    expect(step(name), name).toContain("if: steps.changes.outputs.backend == 'true'");
  }
  for (const name of ["Restore Cargo cache", "Search daemon (warning)"]) {
    expect(step(name), name).toContain("if: steps.changes.outputs.rust == 'true'");
  }
  for (const command of ["lint", "typecheck", "test", "build"]) {
    const block = step(`Web ${command}`);
    expect(block).toContain("if: steps.changes.outputs.web == 'true'");
    expect(block).not.toContain("continue-on-error:");
    expect(block).toContain(`run: npm run web:${command}`);
  }
});

const script = stepScript("changes");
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

function edit(path: string) {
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
  return readFileSync(output, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line.endsWith("=true"))
    .map((line) => line.split("=")[0]);
}

const facts = read(".agents/skills/verify-search-fallback/code-facts.tsv")
  .split("\n")
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => line.split("\t")[1]!);
const daemonTests = [
  "apps/api/test/search-coverage.test.ts",
  "apps/api/test/search-daemon.test.ts",
  "apps/api/test/search-publication.test.ts",
  "apps/api/test/search-daemon-fixture.ts",
];
const imports = daemonTests.flatMap((file) => [
  ...read(file).matchAll(/^import (?!type )[^;]* from "([@.])\/(.+)";$/gm),
]);
// importSnapshot reads the type catalogs. daemonManaLines builds on four search fixtures.
const catalogs = "apps/api/test/fixtures/scryfall/catalogs";
const publicationInputs = [
  "apps/api/src/imports/command.ts",
  "apps/api/src/lib/parse.ts",
  "apps/api/src/lib/scryfall/api.ts",
  "apps/api/src/lib/scryfall/import.ts",
  "apps/api/src/lib/scryfall/printings.ts",
  "apps/api/src/lib/scryfall/shapes.ts",
  "apps/api/src/lib/scryfall/tags.ts",
  "apps/api/src/lib/search-area.ts",
  "apps/api/src/lib/shop-file.ts",
  "apps/api/src/lib/stock-file.ts",
  ...readdirSync(join("../..", catalogs)).map((file) => `${catalogs}/${file}`),
  "apps/api/test/fixtures/search/printings.jsonl",
  "apps/api/test/fixtures/search/mana.jsonl",
  "apps/api/test/fixtures/search/type-rules.jsonl",
  "apps/api/test/fixtures/search/stat-mana-rules.jsonl",
];
const daemonFiles = new Set([
  ...facts,
  ...imports.map(
    ([, prefix, name]) => (prefix === "@" ? "apps/api/src/" : "apps/api/test/") + name + ".ts",
  ),
  ...daemonTests,
  ...publicationInputs,
  "apps/api/src/imports/stock.ts",
  "apps/api/src/imports/shops.ts",
  "apps/api/src/imports/scryfall.ts",
  "apps/api/src/imports/tags.ts",
  "apps/api/src/imports/prices.ts",
  "apps/api/src/lib/shop-import.ts",
  "apps/api/src/lib/scryfall/tag-import.ts",
  "apps/api/src/lib/mtgjson/import.ts",
  "apps/api/test/import-command.test.ts",
  "apps/api/data/hidden-tags.json",
  "apps/api/data/land-lists.json",
  "apps/api/test/fixtures/scryfall/default-cards.jsonl",
  "apps/api/test/fixtures/suggest-cards.jsonl",
  "apps/api/test/fixtures/suggest-sets.jsonl",
  "apps/api/src/lib/land-list-file.ts",
  "apps/api/src/lib/health/index.ts",
  "apps/api/src/app/api/health/route.ts",
  "apps/api/src/db/search/résumé.ts",
]);

const backend = ["backend"];
const web = ["web"];
const both = [...backend, ...web];
const daemon = [...backend, "rust"];
const all = [...both, "dependencies", "rust_dependencies", "rust"];

it.each([...daemonFiles])("runs the daemon checks for %s", (path) => {
  edit(path);
  expect(checks()).toEqual(daemon);
});

it.each([
  ...publicationInputs.flatMap((path) => [
    [path, "docs/agents/moved-input.md", daemon] as const,
    ["docs/agents/moved-input.md", path, daemon] as const,
  ]),
  ["apps/api/src/lib/shop-import.ts", "apps/api/src/lib/other.ts", daemon],
  ["apps/api/src/lib/other.ts", "apps/api/src/lib/shop-import.ts", daemon],
  ["apps/api/src/app/api/daemon-failure.ts", "docs/daemon-failure.ts", all],
  ["docs/daemon.ts", "apps/api/src/lib/health/daemon.ts", all],
  ["apps/api/test/fixtures/suggest-cards.jsonl", "docs/suggest-cards.jsonl", all],
  ["docs/cards.jsonl", "apps/api/test/fixtures/suggest-cards.jsonl", all],
  ["apps/api/test/fixtures/suggest-sets.jsonl", "docs/suggest-sets.jsonl", all],
  ["docs/sets.jsonl", "apps/api/test/fixtures/suggest-sets.jsonl", all],
  ["apps/web/app/old.tsx", "apps/web/app/new.tsx", web],
  ["apps/web/app/old.tsx", "apps/api/src/app/page.tsx", both],
  ["apps/api/src/db/old.ts", "apps/web/app/moved.ts", [...both, "rust"]],
  ["unknown/path", "apps/web/app/new.tsx", all],
  ["docs/agents/old.md", "docs/agents/new.md", ["docs_only"]],
  ["apps/api/src/old.ts", "docs/agents/moved.md", backend],
  ["docs/agents/moved.md", "apps/api/src/new.ts", backend],
] as const)("checks both names when moving %s to %s", (from, to, expected) => {
  git("rm", "-q", "--ignore-unmatch", to);
  edit(from);
  mkdirSync(dirname(join(cwd, to)), { recursive: true });
  git("mv", from, to);
  git("commit", "-qm", "move");
  expect(checks()).toEqual(expected);
});

it.each([
  ["docs/agents/git.md", ["docs_only"]],
  ["docs/architecture.md", ["docs_only"]],
  ["AGENTS.md", ["docs_only"]],
  [".agents/skills/verify-search-fallback/SKILL.md", ["docs_only"]],
  [".agents/skills/linear/SKILL.md", ["docs_only"]],
  [".agents/skills/linear/agents/openai.yaml", ["docs_only"]],
  ["docs/research/example-note.md", ["docs_only"]],
  ["docs/api/card-trip.ts", backend],
  ["docs/api/contract.ts", both],
  ["apps/api/src/lib/contract.ts", both],
  ["apps/api/src/tools/contract-types.ts", both],
  ["packages/contracts/index.ts", both],
  ["packages/contracts/package.json", both],
  ["apps/api/package.json", backend],
  ["apps/api/tsconfig.json", backend],
  ["apps/api/unknown", all],
  ["tsconfig.json", both],
  ["package.json", both],
  ["oxlint.config.ts", both],
  ["apps/web/app/page.tsx", web],
  ["apps/web/test/page.test.tsx", web],
  ["apps/web/app/line\nbreak.tsx", web],
  ["apps/web-next/page.tsx", all],
  ["docs/api/README.md", backend],
  ["docs/audit/tool.mjs", all],
  ["docs/agents/tool.ts", all],
  ["tools/check-guides.ts", backend],
  ["docs/unknown/file.md", all],
  ["unknown.md", all],
  [".agents/skills/verify-search-fallback/code-facts.tsv", all],
  [".agents/skills/linear/unknown.md", all],
  ["apps/api/src/lib/deck/command.ts", backend],
  ["apps/api/src/lib/deck/deck-list.ts", backend],
  ["apps/api/test/fixtures/moxfield-deck.json", backend],
  ["apps/api/test/fixtures/suggest-golden.json", backend],
  [".agents/skills/verify-localcardboard/features/suggest.md", ["docs_only"]],
  ["bun.lock", [...both, "dependencies"]],
  ["bunfig.toml", [...both, "dependencies"]],
  ["apps/api/searchd/Cargo.lock", [...backend, "rust_dependencies", "rust"]],
  ["apps/api/searchd/Cargo.toml", [...backend, "rust_dependencies", "rust"]],
  [".github/weekly_health.py", all],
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

it("starts for the merge queue", () => {
  expect(workflow).toMatch(/^on:\n(?: .*\n)*  merge_group:\n    types: \[checks_requested\]\n/m);
});

it("reads the queued PR's text, and fails when it can't or when the run holds another PR", () => {
  edit("one.md");
  edit("two.md");
  const sha = (commit: string) =>
    execFileSync("git", ["rev-parse", commit], { cwd, env, encoding: "utf8" }).trim();
  // Stands in for gh: answers for PR 12 alone, with the jq filter the step passes last.
  writeFileSync(
    join(cwd, "gh"),
    `#!/bin/bash
case "$2" in
  repos/example/api/pulls/12) reply=$PULL ;;
  "repos/example/api/pulls/12/commits?per_page=100") reply=$COMMITS ;;
esac
[ -n "$reply" ] && jq -r "\${!#}" <<< "$reply"
`,
    { mode: 0o700 },
  );
  const pull = JSON.stringify({ body: "From the body.\r\nbackend=true\n" });
  const commits = JSON.stringify([
    { commit: { message: "one" } },
    { commit: { message: "two\n\nNo version bump: tools only." } },
  ]);
  const read = ({ pr = 12, base = sha("HEAD^"), PULL = pull, COMMITS = commits }) => {
    const output = join(cwd, "outputs");
    writeFileSync(output, "");
    const { status } = spawnSync("bash", ["-ec", stepScript("queued-pr")], {
      cwd,
      env: {
        ...env,
        PATH: `${cwd}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "example/api",
        GITHUB_SHA: sha("HEAD"),
        GITHUB_OUTPUT: output,
        HEAD_REF: `refs/heads/gh-readonly-queue/main/pr-${pr}-${base}`,
        BASE: base,
        PULL,
        COMMITS,
      },
    });
    return { status, output: readFileSync(output, "utf8") };
  };
  const messages = "one\ntwo\n\nNo version bump: tools only.";
  const passed = (text: string) => ({ status: 0, output: `text=${JSON.stringify(text)}\n` });
  expect(read({})).toEqual(passed(`From the body.\r\nbackend=true\n${messages}`));
  expect(read({ PULL: '{"body":null}' })).toEqual(passed(`\n${messages}`));
  for (const missing of [{ PULL: "" }, { COMMITS: "" }, { pr: 13 }, { base: sha("HEAD~2") }]) {
    expect(read(missing), JSON.stringify(missing)).toEqual({ status: 1, output: "" });
  }
});

it("combines independent changes and never narrows a merge queue or nightly run", () => {
  edit("apps/web/app/layout.tsx");
  expect(checks("HEAD^", "HEAD", "push")).toEqual(web);
  expect(checks("HEAD^", "HEAD", "merge_group")).toEqual(all);
  expect(checks("HEAD^", "HEAD", "schedule")).toEqual(all);
  edit("README.md");
  expect(checks("HEAD~2")).toEqual(web);
  edit("apps/api/src/app/layout.tsx");
  expect(checks("HEAD~3")).toEqual(both);
  edit("unknown.file");
  expect(checks("HEAD~4")).toEqual(all);
});

it("only skips both applications for a nonempty documentation diff", () => {
  edit("README.md");
  expect(checks("HEAD^", "HEAD", "push")).toEqual(["docs_only"]);
  expect(checks("HEAD^", "HEAD", "schedule")).toEqual(all);
  expect(checks("HEAD")).toEqual(all);
  edit("apps/api/src/app.ts");
  expect(checks("HEAD~2")).toEqual(backend);
});

it.each([
  ["docs/agents/deleted.md", ["docs_only"]],
  ["docs/api/deleted.ts", all],
  ["apps/web/test/deleted.test.tsx", web],
  ["apps/api/src/db/deleted.ts", daemon],
  ["packages/contracts/old.ts", both],
] as const)("checks the deleted path %s", (path, expected) => {
  edit(path);
  git("rm", path);
  git("commit", "-qm", "delete");
  expect(checks()).toEqual(expected);
});
