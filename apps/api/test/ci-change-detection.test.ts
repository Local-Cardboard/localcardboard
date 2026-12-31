import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";
import { stepScript } from "./properties/tools-deploy-a-selector";

const execFileAsync = promisify(execFile);
const read = (path: string) => readFileSync(join("../..", path), "utf8");

const workflow = read(".github/workflows/ci.yml");
const steps = workflow.split(/^ {6}- /m);
const jobs = new Map(
  (workflow.split(/^jobs:$/m)[1] ?? "").split(/^ {2}(?=[\w-]+:$)/m).flatMap((block) => {
    const id = /^([\w-]+):$/m.exec(block)?.[1];
    return id ? [[id, block] as const] : [];
  }),
);

it("gates database startup, runner jobs, and each application step on the selector", () => {
  expect(workflow).not.toMatch(/^ {4}services:/m);
  const step = (name: string) => steps.find((block) => block.startsWith(`name: ${name}\n`));
  for (const name of ["Lint", "Typecheck", "Restore Next.js build cache", "Build"]) {
    expect(step(name), name).toContain("if: needs.changes.outputs.backend == 'true'");
  }
  const selected = "!cancelled() && needs.changes.result == 'success'";
  expect(jobs.get("checks")).toContain(`    if: "${selected}"`);
  expect(jobs.get("test")).toContain(
    `    if: "${selected} && needs.changes.outputs.backend == 'true'"`,
  );
  expect(jobs.get("searchd")).toContain(
    `    if: "${selected} && needs.changes.outputs.rust == 'true'"`,
  );
  expect(step("Search daemon")).not.toContain("continue-on-error:");
  expect(step("Restore Cargo cache")).not.toContain("continue-on-error:");
  for (const name of ["Start PostgreSQL", "Migrate database", "Test"]) {
    expect(jobs.get("test"), name).toContain(`name: ${name}\n`);
  }
  for (const command of ["lint", "typecheck", "test", "build"]) {
    const block = step(`Web ${command}`);
    expect(block).toContain("if: needs.changes.outputs.web == 'true'");
    expect(block).not.toContain("continue-on-error:");
    expect(block).toContain(`run: npm run web:${command}`);
  }
});

it("requires every selected job to pass and allows skipping only unselected jobs", () => {
  const gate = stepScript("require-pass");
  const check = (needs: Record<string, unknown>) =>
    spawnSync("bash", ["-ec", gate], {
      env: { ...env, PATH: process.env.PATH, RESULTS: JSON.stringify(needs) },
      encoding: "utf8",
    }).status;
  const ok = { result: "success" };
  const skipped = { result: "skipped" };
  const failed = { result: "failure" };
  const cancelled = { result: "cancelled" };
  const tree = { "tree-check": skipped };

  expect(
    check({
      ...tree,
      changes: { ...ok, outputs: { docs_only: "true" } },
      checks: ok,
      searchd: skipped,
      test: skipped,
    }),
  ).toBe(0);
  expect(
    check({
      ...tree,
      changes: { ...ok, outputs: { backend: "false", web: "true", rust: "false" } },
      checks: ok,
      searchd: skipped,
      test: skipped,
    }),
  ).toBe(0);
  expect(
    check({
      ...tree,
      changes: { ...ok, outputs: { backend: "true", web: "false", rust: "false" } },
      checks: ok,
      searchd: skipped,
      test: ok,
    }),
  ).toBe(0);
  expect(
    check({
      ...tree,
      changes: { ...ok, outputs: { backend: "true", web: "true", rust: "true" } },
      checks: ok,
      searchd: ok,
      test: ok,
    }),
  ).toBe(0);

  for (const bad of [
    { ...tree, changes: failed, checks: skipped, searchd: skipped, test: skipped },
    { ...tree, changes: { ...ok, outputs: {} }, checks: ok, searchd: skipped, test: skipped },
    {
      ...tree,
      changes: { ...ok, outputs: { docs_only: "true" } },
      checks: cancelled,
      searchd: skipped,
      test: skipped,
    },
    {
      ...tree,
      changes: { ...ok, outputs: { backend: "true", rust: "false" } },
      checks: ok,
      searchd: skipped,
      test: skipped,
    },
    {
      ...tree,
      changes: { ...ok, outputs: { backend: "true", rust: "true" } },
      checks: ok,
      searchd: skipped,
      test: ok,
    },
    {
      ...tree,
      changes: { ...ok, outputs: { backend: "true", rust: "false" } },
      checks: ok,
      searchd: failed,
      test: ok,
    },
    {
      ...tree,
      changes: { ...ok, outputs: { docs_only: "true" } },
      checks: ok,
      searchd: skipped,
      test: skipped,
      extra: skipped,
    },
  ]) {
    expect(check(bad), JSON.stringify(bad)).not.toBe(0);
  }
});

const script = stepScript("changes");
const env = gitFixtureEnv();

// Quote paths that contain newlines, quotes, or backslashes per git fast-import syntax.
function fastImportPath(path: string): string {
  if (!/[\n"\\]/.test(path)) return path;
  return `"${path.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;
}

interface ChangeCase {
  base: string;
  head: string;
  event?: string;
}

const facts = read("tools/proofs/verify-search-fallback/code-facts.tsv")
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
const daemonFiles = [
  ...new Set([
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
  ]),
];

const backend = ["backend"];
const web = ["web"];
const both = [...backend, ...web];
const daemon = [...backend, "rust"];
const all = [...both, "dependencies", "rust_dependencies", "rust"];

const moveCases = [
  ...publicationInputs.flatMap((path) => [
    [path, "docs/research/moved-input.md", daemon] as const,
    ["docs/research/moved-input.md", path, daemon] as const,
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
  ["docs/research/old.md", "docs/research/new.md", ["docs_only"]],
  ["apps/api/src/old.ts", "docs/research/moved.md", backend],
  ["docs/research/moved.md", "apps/api/src/new.ts", backend],
  [".github/labeler.yml", ".github/workflows/labeler.yml", ["docs_only"]],
  [".github/workflows/pr-title.yml", ".github/workflows/other.yml", all],
  [".github/workflows/ci.yml", ".github/workflows/labeler.yml", all],
] as const;

const metadata = [
  ".github/labeler.yml",
  ".github/pull_request_template.md",
  ".github/workflows/labeler.yml",
  ".github/workflows/pr-title.yml",
];

const singlePathCases = [
  ...metadata.map((path) => [path, ["docs_only"]] as const),
  [".github/workflows/ci.yml", all],
  [".github/workflows/proofs.yml", all],
  [".github/workflows/labeler.yaml", all],
  [".github/actionlint.yaml", all],
  ["other/.github/labeler.yml", all],
  [".agents/skills/grill-me/SKILL.md", ["docs_only"]],
  [".agents/skills/grilling/agents/openai.yaml", ["docs_only"]],
  [".agents/skills/pr/CREDITS.md", ["docs_only"]],
  [".agents/skills/pr/check.sh", all],
  [".agents/skills/grilling/extra/SKILL.md", all],
  [".agents/skills/grill-with-docs/SKILL.md", all],
  [".agents/skills/verify-search-fallback/SKILL.md", all],
  [".agents/skills/linear/agents/openai.yaml", all],
  ["docs/research/example-note.md", ["docs_only"]],
  ["docs/api/contract.ts", both],
  ["apps/api/src/lib/contract.ts", both],
  ["apps/api/src/tools/contract-types.ts", both],
  ["packages/contracts/package.json", both],
  ["apps/api/tsconfig.json", backend],
  ["apps/api/unknown", all],
  ["oxlint.config.ts", both],
  ["apps/web/test/page.test.tsx", web],
  ["apps/web/app/line\nbreak.tsx", web],
  ["apps/web-next/page.tsx", all],
  ["docs/audit/tool.mjs", all],
  ["docs/research/tool.ts", all],
  ["docs/agents/api.md", all],
  ["GLOSSARY.md", ["docs_only"]],
  ["other/GLOSSARY.md", all],
  ["SECURITY.md", ["docs_only"]],
  ["tools/check-guides.ts", backend],
  ["docs/unknown/file.md", all],
  ["unknown.md", all],
  ["tools/proofs/verify-search-fallback/code-facts.tsv", all],
  [".agents/skills/linear/unknown.md", all],
  ["apps/api/src/lib/deck/deck-list.ts", backend],
  ["apps/api/test/fixtures/moxfield-deck.json", backend],
  ["apps/api/test/fixtures/suggest-golden.json", backend],
  [".github/weekly_health.py", all],
] as const;

const deletedCases = [
  ["docs/research/deleted.md", ["docs_only"]],
  ["docs/api/deleted.ts", all],
  ["apps/web/test/deleted.test.tsx", web],
  ["apps/api/src/db/deleted.ts", daemon],
  ["packages/contracts/old.ts", both],
] as const;

// Build all test commits in one git fast-import pass and run the exact ci.yml script
// across a small parallel pool of Bash subshells instead of 1,000+ serial git/bash forks.
let cwd: string;
const results = new Map<string, string[]>();

beforeAll(async () => {
  cwd = mkdtempSync(join(tmpdir(), "lcb-ci-changes-"));
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", "--template="], { cwd, env });

  let mark = 0;
  const lines: string[] = [];
  const nextMark = () => ++mark;
  const commit = (ref: string, fromMark: number | undefined, ops: string[]) => {
    const m = nextMark();
    lines.push(
      `commit ${ref}`,
      `mark :${m}`,
      `committer Fixture <fixture@example.com> ${1_700_000_000 + m} +0000`,
      "data 1\nx",
      ...(fromMark ? [`from :${fromMark}`] : []),
      ...ops,
      "",
    );
    return m;
  };
  const addFile = (path: string) => `M 100644 inline ${fastImportPath(path)}\ndata 5\nedit\n`;
  const delFile = (path: string) => `D ${fastImportPath(path)}`;

  const baseMark = commit("refs/heads/main", undefined, []);
  const pending: [id: string, spec: ChangeCase][] = [];
  let caseNum = 0;
  const addSingle = (id: string, path: string) => {
    const ref = `refs/cases/c${++caseNum}`;
    commit(ref, baseMark, [addFile(path)]);
    pending.push([id, { base: "refs/heads/main", head: ref }]);
  };

  for (const path of daemonFiles) addSingle(`daemon:${path}`, path);
  for (const [path] of singlePathCases) addSingle(`single:${path}`, path);
  for (const [from, to] of moveCases) {
    const beforeRef = `refs/cases/c${++caseNum}`;
    const afterRef = `refs/cases/c${++caseNum}`;
    const m1 = commit(beforeRef, baseMark, [addFile(from)]);
    commit(afterRef, m1, [delFile(from), addFile(to)]);
    pending.push([`move:${from}->${to}`, { base: beforeRef, head: afterRef }]);
  }
  for (const [path] of deletedCases) {
    const beforeRef = `refs/cases/c${++caseNum}`;
    const afterRef = `refs/cases/c${++caseNum}`;
    const m1 = commit(beforeRef, baseMark, [addFile(path)]);
    commit(afterRef, m1, [delFile(path)]);
    pending.push([`del:${path}`, { base: beforeRef, head: afterRef }]);
  }

  // Multi-commit chains for the combination tests.
  const cWeb = commit("refs/cases/comb-1", baseMark, [addFile("apps/web/app/layout.tsx")]);
  const cReadme = commit("refs/cases/comb-2", cWeb, [addFile("README.md")]);
  const cApi = commit("refs/cases/comb-3", cReadme, [addFile("apps/api/src/app/layout.tsx")]);
  commit("refs/cases/comb-4", cApi, [addFile("unknown.file")]);
  const cMetadata = commit("refs/cases/meta-1", baseMark, metadata.map(addFile));
  commit("refs/cases/meta-web", cMetadata, [addFile("apps/web/app/layout.tsx")]);
  commit("refs/cases/meta-api", cMetadata, [addFile("apps/api/src/app/layout.tsx")]);
  commit("refs/cases/meta-ci", cMetadata, [addFile(".github/workflows/ci.yml")]);
  commit("refs/cases/meta-unknown", cMetadata, [addFile("unknown.file")]);
  for (const name of ["1", "web", "api", "ci", "unknown"]) {
    pending.push([`meta:${name}`, { base: "refs/heads/main", head: `refs/cases/meta-${name}` }]);
  }
  pending.push(
    ["comb:web-push", { base: "refs/heads/main", head: "refs/cases/comb-1", event: "push" }],
    [
      "comb:web-queue",
      { base: "refs/heads/main", head: "refs/cases/comb-1", event: "merge_group" },
    ],
    ["comb:web-sched", { base: "refs/heads/main", head: "refs/cases/comb-1", event: "schedule" }],
    ["comb:web-readme", { base: "refs/heads/main", head: "refs/cases/comb-2" }],
    ["comb:both", { base: "refs/heads/main", head: "refs/cases/comb-3" }],
    ["comb:all", { base: "refs/heads/main", head: "refs/cases/comb-4" }],
  );

  execFileSync("git", ["fast-import", "--quiet"], { cwd, env, input: lines.join("\n") });

  const scriptPath = join(cwd, "changes.sh");
  writeFileSync(scriptPath, script);

  // Run the verbatim script in a small pool of Bash processes (each case in a subshell).
  const WORKERS = 8;
  const buckets = Array.from({ length: WORKERS }, () => [] as [string, ChangeCase][]);
  pending.forEach((item, index) => buckets[index % WORKERS]!.push(item));

  await Promise.all(
    buckets.map(async (bucket, worker) => {
      if (bucket.length === 0) return;
      const tmp = join(cwd, `w${worker}`);
      mkdirSync(tmp);
      const manifest = bucket
        .map(([, { base, head, event = "pull_request" }], idx) => `${idx}|${base}|${head}|${event}`)
        .join("\n");
      const manifestPath = join(tmp, "cases.txt");
      writeFileSync(manifestPath, `${manifest}\n`);
      const runner = `
while IFS='|' read -r idx base head event; do
  out="${tmp}/out-$idx"
  : > "$out"
  (
    export GITHUB_EVENT_NAME="$event" BASE="$base" GITHUB_SHA="$head"
    export GITHUB_OUTPUT="$out" RUNNER_TEMP="${tmp}"
    set -e
    source "${scriptPath}"
  ) >/dev/null
done < "${manifestPath}"
`;
      await execFileAsync("bash", ["-ec", runner], { cwd, env });
      for (let idx = 0; idx < bucket.length; idx++) {
        const [id] = bucket[idx]!;
        const raw = readFileSync(join(tmp, `out-${idx}`), "utf8").trim();
        const parsed = raw
          ? raw
              .split("\n")
              .filter((line) => line.endsWith("=true"))
              .map((line) => line.split("=")[0]!)
          : [];
        results.set(id, parsed);
      }
    }),
  );
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

it.each(daemonFiles)("runs the daemon checks for %s", (path) => {
  expect(results.get(`daemon:${path}`)).toEqual(daemon);
});

it.each(moveCases)("checks both names when moving %s to %s", (from, to, expected) => {
  expect(results.get(`move:${from}->${to}`)).toEqual(expected);
});

it.each(singlePathCases)("selects the checks for %s", (path, expected) => {
  expect(results.get(`single:${path}`)).toEqual(expected);
});

it("starts for the merge queue", () => {
  expect(workflow).toMatch(/^on:\n(?: .*\n)*  merge_group:\n    types: \[checks_requested\]\n/m);
});

it("reads the queued PR's text, and fails when it can't or when the run holds another PR", () => {
  // main, then two commits that beforeAll made on it.
  const head = "refs/cases/comb-2";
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
  const read = ({ pr = 12, base = sha(`${head}^`), PULL = pull, COMMITS = commits }) => {
    const output = join(cwd, "outputs");
    writeFileSync(output, "");
    const { status } = spawnSync("bash", ["-ec", stepScript("queued-pr")], {
      cwd,
      env: {
        ...env,
        PATH: `${cwd}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "example/api",
        GITHUB_SHA: sha(head),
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
  for (const missing of [{ PULL: "" }, { COMMITS: "" }, { pr: 13 }, { base: sha(`${head}~2`) }]) {
    expect(read(missing), JSON.stringify(missing)).toEqual({ status: 1, output: "" });
  }
});

it("combines independent changes and never narrows a merge queue or nightly run", () => {
  expect(results.get("comb:web-push")).toEqual(web);
  expect(results.get("comb:web-queue")).toEqual(all);
  expect(results.get("comb:web-sched")).toEqual(all);
  expect(results.get("comb:web-readme")).toEqual(web);
  expect(results.get("comb:both")).toEqual(both);
  expect(results.get("comb:all")).toEqual(all);
});

it("keeps other changes' checks beside PR metadata", () => {
  expect(results.get("meta:1")).toEqual(["docs_only"]);
  expect(results.get("meta:web")).toEqual(web);
  expect(results.get("meta:api")).toEqual(backend);
  expect(results.get("meta:ci")).toEqual(all);
  expect(results.get("meta:unknown")).toEqual(all);
});

it("guards what the skipped tests check in the PR workflows", () => {
  const title = ".github/workflows/pr-title.yml";
  const labeler = ".github/workflows/labeler.yml";
  const hook = "tools/git-hooks/commit-msg";
  const guard = stepScript("pr-workflow-guards");
  const run = (edit: (source: string) => string = (source) => source, extra = "") => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-pr-guards-"));
    try {
      for (const path of [title, labeler, hook])
        mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, title), edit(read(title)));
      writeFileSync(join(dir, hook), read(hook));
      if (extra) writeFileSync(join(dir, labeler), extra);
      return spawnSync("bash", ["-ec", guard], { cwd: dir, env }).status;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  expect(run()).toBe(0);
  expect(run(undefined, "jobs:\n")).toBe(0);
  expect(run(undefined, "        continue-on-error: true\n")).toBe(1);
  for (const [from, to] of [
    ["pattern='^", "pattern='"],
    ["pattern=", "other="],
    ["    name: PR title", "    name: Title"],
    ["- name: Check for", "- name: Look for"],
    ["        continue-on-error: true\n", ""],
    ["continue-on-error: true", "continue-on-error: false"],
  ] as const) {
    expect(
      run((source) => source.replace(from, to)),
      from,
    ).toBe(1);
  }
  // The key moves from the title step to another one.
  const moved = (source: string) =>
    source
      .replace("        continue-on-error: true\n", "")
      .replace(
        "    steps:\n",
        "    steps:\n      - name: Other\n        continue-on-error: true\n",
      );
  expect(run(moved)).toBe(1);
});

it.each(deletedCases)("checks the deleted path %s", (path, expected) => {
  expect(results.get(`del:${path}`)).toEqual(expected);
});
