import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";

type Step = {
  id?: string;
  name?: string;
  if?: string;
  "continue-on-error"?: boolean;
  env?: Record<string, string>;
  run?: string;
  uses?: string;
};
type Job = {
  if?: string;
  needs?: string[];
  permissions?: Record<string, string>;
  "timeout-minutes"?: number;
  outputs?: Record<string, string>;
  steps: Step[];
};
const read = (file: string) => parse(readFileSync(`.github/workflows/${file}`, "utf8"));
const { jobs } = read("ci.yml") as { jobs: Record<string, Job> };
const script = jobs["tree-check"]?.steps.find((step) => step.id === "receipt")?.run;
const ciSteps = jobs.ci?.steps ?? [];
const record = ciSteps.find((step) => step.id === "tested-tree");

// Stands in for gh: answers `gh api [--paginate] <path> --jq <query>` from $ANSWERS, and
// fails like a GitHub error for a path with no answer. An answer of {"pages": [...]} is
// read whole with --paginate, and only its first page without.
const FAKE_GH = `#!/bin/bash
shift
while [ $# -gt 0 ]; do
  case "$1" in
    --paginate) paginate=1 ;;
    --jq) query=$2; shift ;;
    *) path=$1 ;;
  esac
  shift
done
answer=$(jq -ce --arg path "$path" '.[$path]' "$ANSWERS") || exit 1
if jq -e 'type == "object" and has("pages")' <<< "$answer" > /dev/null; then
  [ -n "$paginate" ] && pages='.pages[]' || pages='.pages[0]'
  jq -c "$pages" <<< "$answer" | while read -r page; do jq -r "$query" <<< "$page"; done
else
  jq -r "$query" <<< "$answer"
fi
`;
// Stands in for sleep: logs the wait, and GitHub's answers move to $ANSWERS.later if there is one.
const FAKE_SLEEP = `#!/bin/bash
echo "$1" >> "$ANSWERS.waits"
[ ! -f "$ANSWERS.later" ] || mv "$ANSWERS.later" "$ANSWERS"
`;

const pulls = "repos/o/r/commits/merge/pulls";
const headCommit = "repos/o/r/git/commits/head";
const checkRuns = "repos/o/r/commits/head/check-runs?check_name=CI&filter=all&per_page=100";
const workflowRun = (id: number) => `repos/o/r/actions/runs/${100 + id}`;
const annotations = (run: number) => `repos/o/r/check-runs/${run}/annotations?per_page=100`;
const ciRun = (id: number, conclusion = "success", app = "github-actions") => ({
  id,
  name: "CI",
  conclusion,
  app: { slug: app },
  html_url: `https://github.com/o/r/actions/runs/${100 + id}/job/${id}`,
});
const fromCi = { path: ".github/workflows/ci.yml", event: "pull_request" };
// Commit and tree IDs, as git prints them.
const id = (digit: string) => digit.repeat(40);
const TREE = id("a");
const BEFORE = id("b");
const OTHER_TREE = id("c");
const OTHER_MAIN = id("d");
// The record: the tree the job checked out, then the main it compared the change with.
const testedTree = (tree: string, base = BEFORE) => ({
  path: ".github",
  annotation_level: "notice",
  title: "Tested tree",
  message: base ? `${tree} ${base}` : tree,
});
// GitHub's answers when PR #7's head has the landed tree and its CI job passed on it.
const green = {
  [pulls]: [{ number: 7, head: { sha: "head" } }],
  [headCommit]: { tree: { sha: TREE } },
  [checkRuns]: { check_runs: [ciRun(1)] },
  [workflowRun(1)]: fromCi,
  [annotations(1)]: [testedTree(TREE)],
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-tree-check-"));
  writeFileSync(join(dir, "gh"), FAKE_GH, { mode: 0o755 });
  writeFileSync(join(dir, "sleep"), FAKE_SLEEP, { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function treeCheck(
  answers: object,
  tree = TREE,
  later?: object,
  seconds?: string,
  before = BEFORE,
) {
  if (!script) throw new Error("Read the tree-check job's receipt step from ci.yml");
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
  if (later) writeFileSync(join(dir, "answers.json.later"), JSON.stringify(later));
  const output = join(dir, "output");
  const notice = execFileSync("bash", ["-e", "-c", script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      ANSWERS: join(dir, "answers.json"),
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: "o/r",
      SHA: "merge",
      TREE: tree,
      BEFORE: before,
      ...(seconds ? { SECONDS: seconds } : {}),
    },
  });
  const waits = existsSync(join(dir, "answers.json.waits"))
    ? readFileSync(join(dir, "answers.json.waits"), "utf8").split("\n").filter(Boolean)
    : [];
  return { notice, output: readFileSync(output, "utf8"), waits };
}

it.each([
  {
    when: "the head's CI job recorded the landed tree",
    answers: green,
    says: "hit: CI passed on this tree, PR #7 head head",
  },
  { when: "GitHub links no PR", answers: { ...green, [pulls]: [] }, says: "miss: no PR" },
  {
    when: "GitHub links two PRs",
    answers: { ...green, [pulls]: [...green[pulls], { number: 8, head: { sha: "other" } }] },
    says: "miss: more than one PR",
  },
  {
    when: "the head was a draft, whose run skips the job",
    answers: { ...green, [checkRuns]: { check_runs: [ciRun(1, "skipped")] } },
    says: "miss: no green CI on the head, PR #7 head head",
  },
  {
    when: "the green CI job is on a later page of the head's checks",
    answers: {
      ...green,
      [checkRuns]: { pages: [{ check_runs: [ciRun(2, "failure")] }, { check_runs: [ciRun(1)] }] },
    },
    says: "hit: CI passed on this tree, PR #7 head head",
  },
  {
    when: "the green CI check comes from another app",
    answers: { ...green, [checkRuns]: { check_runs: [ciRun(1, "success", "other-ci")] } },
    says: "miss: no green CI on the head, PR #7 head head",
  },
  {
    when: "the PR passed against another base and was retargeted to main, or a rerun kept an older merge",
    answers: { ...green, [annotations(1)]: [testedTree(OTHER_TREE)] },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the PR passed on the same files against another main, so its change differs",
    answers: { ...green, [annotations(1)]: [testedTree(TREE, OTHER_MAIN)] },
    says: "miss: tested on another main, PR #7 head head",
  },
  {
    when: "a rerun passed against this main after a run against another",
    answers: {
      ...green,
      [checkRuns]: { check_runs: [ciRun(1), ciRun(2)] },
      [workflowRun(2)]: fromCi,
      [annotations(1)]: [testedTree(TREE, OTHER_MAIN)],
      [annotations(2)]: [testedTree(TREE)],
    },
    says: "hit: CI passed on this tree, PR #7 head head",
  },
  {
    when: "the run is from before the ci job recorded its main",
    answers: { ...green, [annotations(1)]: [testedTree(TREE, "")] },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the record has a tab where its space belongs",
    answers: { ...green, [annotations(1)]: [{ ...testedTree(""), message: `${TREE}\t${BEFORE}` }] },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the record carries more after its two IDs",
    answers: {
      ...green,
      [annotations(1)]: [{ ...testedTree(""), message: `${TREE} ${BEFORE}\nand more` }],
    },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the record ends in a newline",
    answers: {
      ...green,
      [annotations(1)]: [{ ...testedTree(""), message: `${TREE} ${BEFORE}\n` }],
    },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "a push run on the head recorded the same tree and main",
    answers: { ...green, [workflowRun(1)]: { ...fromCi, event: "push" } },
    says: "miss: no tested tree recorded, PR #7 head head",
  },
  {
    when: "the push made the branch, so no main came before it",
    answers: { ...green, [annotations(1)]: [testedTree(TREE, id("0"))] },
    before: id("0"),
    says: "miss: no main before the push",
  },
  {
    when: "the only green run came through a second PR sharing the head",
    answers: {
      ...green,
      [checkRuns]: { check_runs: [ciRun(1, "failure"), ciRun(2)] },
      [workflowRun(2)]: fromCi,
      [annotations(1)]: [],
      [annotations(2)]: [testedTree(id("e"))],
    },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the run carries a second Tested tree notice",
    answers: {
      ...green,
      [annotations(1)]: [testedTree(OTHER_TREE), testedTree(TREE)],
    },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the green CI job with the record is in another workflow",
    answers: { ...green, [workflowRun(1)]: { path: ".github/workflows/other.yml" } },
    says: "miss: no tested tree recorded, PR #7 head head",
  },
  {
    when: "a second Tested tree notice is on a later page of the run's notices",
    answers: {
      ...green,
      [annotations(1)]: { pages: [[testedTree(TREE)], [testedTree(OTHER_TREE)]] },
    },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "a second Tested tree notice is empty, as a recorder that lost its tree would print",
    answers: { ...green, [annotations(1)]: [testedTree(TREE), testedTree("")] },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the lookup has run out of time",
    answers: green,
    seconds: "180",
    says: "miss: out of time",
  },
  {
    when: "the run's workflow can't be read",
    answers: { ...green, [workflowRun(1)]: undefined },
    says: "miss: lookup failed, PR #7 head head",
  },
  {
    when: "the run is from before the ci job recorded its tree",
    answers: { ...green, [annotations(1)]: [] },
    says: "miss: no tested tree recorded, PR #7 head head",
  },
  {
    when: "the push carries no tree, against a run with no record",
    answers: { ...green, [annotations(1)]: [] },
    tree: "",
    says: "miss: no tree in the push",
  },
  {
    when: "the check runs can't be read",
    answers: { [pulls]: green[pulls] },
    says: "miss: lookup failed, PR #7 head head",
  },
  {
    when: "the run's notices can't be read",
    answers: { ...green, [annotations(1)]: undefined },
    says: "miss: lookup failed, PR #7 head head",
  },
])("records $says when $when, without failing", ({ answers, tree, says, seconds, before }) => {
  expect(treeCheck(answers, tree, undefined, seconds, before)).toMatchObject({
    notice: `::notice title=Tree check::${says}\n`,
    output: `receipt=${says.split(":")[0]}\n`,
  });
});

it("asks again for the PR while GitHub hasn't linked a fresh merge to it", () => {
  expect(treeCheck({ ...green, [pulls]: [] }, TREE, green)).toEqual({
    notice: "::notice title=Tree check::hit: CI passed on this tree, PR #7 head head\n",
    output: "receipt=hit\n",
    waits: ["10"],
  });
  rmSync(join(dir, "answers.json.waits"));
  expect(treeCheck({ ...green, [pulls]: [] }).waits).toEqual(["10", "20"]);
});

it("gives a hit on the tree the ci job checked out, recorded only once every step before passed", () => {
  if (!record?.run) throw new Error("Read the ci job's tested-tree step from ci.yml");
  expect(ciSteps.at(-1)).toBe(record);
  expect(record.if).toBeUndefined();
  // The record names the event's commit, which no step can change. A step before it can move
  // HEAD, so here the event's commit is one HEAD isn't on.
  expect(record.env).toEqual({ SHA: "${{ github.sha }}" });
  const git = (rev: string) => execFileSync("git", ["rev-parse", rev], { encoding: "utf8" }).trim();
  const event = git("HEAD^1");
  const env = { ...process.env, SHA: event };
  const recorded = execFileSync("bash", ["-e", "-c", record.run], { encoding: "utf8", env });
  const [, title, message] = /^::notice title=([^:]+)::(.+)\n$/.exec(recorded) ?? [];
  const tree = git(`${event}^{tree}`);
  const base = git(`${event}^1`);
  expect(message).toBe(`${tree} ${base}`);
  // A checkout git can't read fails the step, so the job writes no record.
  expect(() =>
    execFileSync("bash", ["-e", "-c", record.run!], {
      env: { ...env, GIT_DIR: "/dev/null" },
      stdio: "ignore",
    }),
  ).toThrow();

  const recordedBy = { ...green, [annotations(1)]: [{ ...testedTree(""), title, message }] };
  expect(treeCheck(recordedBy, tree, undefined, undefined, base).output).toBe("receipt=hit\n");
});

// Tree check takes a green ci job as proof that every step passed. A step that only some
// events run, or that may fail, isn't covered by that, so each is listed with what covers it.
it("lets only the listed ci steps be skipped or fail in a job that passes", () => {
  // Each is chosen by the change. A hit needs the same main and the same files, so the same
  // change. The audit also runs on every push, and on a hit the audit job runs it. A changed
  // condition fails here: say what covers the step on a hit before changing this.
  const conditions = ciSteps.filter((step) => step.if !== undefined);
  const rust = "steps.changes.outputs.rust == 'true'";
  expect(Object.fromEntries(conditions.map((step) => [step.name, step.if]))).toEqual({
    "Prove search text": "steps.changes.outputs.search_text == 'true'",
    "Restore Cargo cache": rust,
    "Search daemon (warning)": rust,
    "Audit dependencies":
      "github.event_name != 'pull_request' || steps.changes.outputs.dependencies == 'true'",
  });
  // The ARIA rules and the search daemon's checks only warn, so a job that passes says
  // nothing of them. Nothing covers them on a hit either: they block nothing yet.
  expect(ciSteps.filter((step) => step["continue-on-error"]).map((step) => step.name)).toEqual([
    "ARIA rules (warning)",
    "Search daemon (warning)",
  ]);
});

// Only a Tree check that passed and gave a hit skips the ci job. One that failed after it wrote
// its hit runs the ci job, and one that was skipped, as on a PR, does too.
it("skips the ci job, and audits, only after a Tree check that passed with a hit", () => {
  const hit = "needs.tree-check.result == 'success' && needs.tree-check.outputs.receipt == 'hit'";
  expect(jobs.ci).toMatchObject({
    needs: "tree-check",
    if: `!cancelled() && !(${hit}) && (github.event_name == 'push' || !github.event.pull_request.draft)`,
  });
  expect(jobs.audit).toMatchObject({ needs: "tree-check", if: hit });
  // Exactly one of the two runs on a push, and the alert files a failure of either.
  expect(jobs.alert).toMatchObject({
    needs: ["ci", "audit"],
    if: "github.event_name == 'push' && github.ref == 'refs/heads/main' && !cancelled() && (contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled'))",
  });
});
