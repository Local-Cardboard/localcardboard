import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { snapshotAgeSeconds } from "../src/tools/budget-guard";
import dispatch from "./fixtures/budget-guard-dispatch.json";

type Step = { id?: string; if?: string; run?: string; uses?: string };
type Job = {
  if?: string;
  needs?: string[];
  permissions?: Record<string, string>;
  "timeout-minutes"?: number;
  outputs?: Record<string, string>;
  steps: Step[];
};
const read = (file: string) => parse(readFileSync(`.github/workflows/${file}`, "utf8"));
const { jobs, permissions } = read("ci.yml") as {
  jobs: Record<string, Job>;
  permissions: Record<string, string>;
};
const script = jobs["tree-check"]?.steps.find((step) => step.id === "receipt")?.run;
const guardScript = jobs["tree-check"]?.steps.find((step) => step.id === "guard")?.run;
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
const fromCi = { path: ".github/workflows/ci.yml" };
const testedTree = (tree: string) => ({
  path: ".github",
  annotation_level: "notice",
  title: "Tested tree",
  message: tree,
});
// GitHub's answers when PR #7's head has the landed tree and its CI job passed on it.
const green = {
  [pulls]: [{ number: 7, head: { sha: "head" } }],
  [headCommit]: { tree: { sha: "tree" } },
  [checkRuns]: { check_runs: [ciRun(1)] },
  [workflowRun(1)]: fromCi,
  [annotations(1)]: [testedTree("tree")],
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-tree-check-"));
  writeFileSync(join(dir, "gh"), FAKE_GH, { mode: 0o755 });
  writeFileSync(join(dir, "sleep"), FAKE_SLEEP, { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function treeCheck(answers: object, tree = "tree", later?: object, seconds?: string) {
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
    answers: { ...green, [annotations(1)]: [testedTree("merge-with-old-base")] },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the only green run came through a second PR sharing the head",
    answers: {
      ...green,
      [checkRuns]: { check_runs: [ciRun(1, "failure"), ciRun(2)] },
      [workflowRun(2)]: fromCi,
      [annotations(1)]: [],
      [annotations(2)]: [testedTree("merge-with-other-base")],
    },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "the run carries a second Tested tree notice",
    answers: {
      ...green,
      [annotations(1)]: [testedTree("merge-with-old-base"), testedTree("tree")],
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
      [annotations(1)]: { pages: [[testedTree("tree")], [testedTree("merge-with-old-base")]] },
    },
    says: "miss: tested tree differs, PR #7 head head",
  },
  {
    when: "a second Tested tree notice is empty, as a recorder that lost its tree would print",
    answers: { ...green, [annotations(1)]: [testedTree("tree"), testedTree("")] },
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
])("records $says when $when, without failing", ({ answers, tree, says, seconds }) => {
  expect(treeCheck(answers, tree, undefined, seconds)).toMatchObject({
    notice: `::notice title=Tree check::${says}\n`,
    output: `receipt=${says.split(":")[0]}\n`,
  });
});

it("asks again for the PR while GitHub hasn't linked a fresh merge to it", () => {
  expect(treeCheck({ ...green, [pulls]: [] }, "tree", green)).toEqual({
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
  const recorded = execFileSync("bash", ["-e", "-c", record.run], { encoding: "utf8" });
  const [, title, message] = /^::notice title=([^:]+)::(.+)\n$/.exec(recorded) ?? [];
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
  expect(message).toBe(tree);
  // A checkout git can't read fails the step, so the job writes no record.
  expect(() =>
    execFileSync("bash", ["-e", "-c", record.run!], {
      env: { ...process.env, GIT_DIR: "/dev/null" },
      stdio: "ignore",
    }),
  ).toThrow();

  expect(
    treeCheck({ ...green, [annotations(1)]: [{ ...testedTree(""), title, message }] }, tree).output,
  ).toBe("receipt=hit\n");
});

describe("the budget guard wake", () => {
  const caches =
    "repos/o/r/actions/caches?ref=refs/heads/main&key=guard-&sort=created_at&direction=desc&per_page=1";
  const now = Date.parse("2026-12-20T12:00:00Z");
  const final = "guard-2026-12-46676297680-1-final";
  const time = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const entry = (key: string, created_at: string) => ({ key, created_at });

  function guardOutput(answers: object, timedOut = false) {
    if (!guardScript) throw new Error("Read the tree-check job's guard step from ci.yml");
    writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
    if (timedOut)
      writeFileSync(join(dir, "timeout"), "#!/bin/bash\nexit 124\n", {
        mode: 0o755,
      });
    writeFileSync(
      join(dir, "date"),
      `#!/bin/sh\nif [ "$1" = '+%s' ]; then echo ${now / 1000}; else exec /usr/bin/date "$@"; fi\n`,
      { mode: 0o755 },
    );
    const output = join(dir, "output");
    execFileSync("bash", ["-e", "-c", guardScript], {
      stdio: "ignore",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        ANSWERS: join(dir, "answers.json"),
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: "o/r",
      },
    });
    return readFileSync(output, "utf8");
  }

  it.each([
    {
      when: "one second before six hours",
      newest: entry(final, new Date(now - 21_599_000).toISOString()),
      expected: 21_599,
    },
    { when: "exactly six hours", newest: entry(final, time(6)), expected: 21_600 },
    { when: "missing", newest: undefined, expected: -1 },
    { when: "pending", newest: entry("guard-2026-12-1-1-pending-2", time(1)), expected: -1 },
    {
      when: "last month's key",
      newest: entry("guard-2026-11-1-1-final", time(1)),
      expected: -1,
    },
    { when: "malformed key", newest: entry("guard-2026-12-x-final", time(1)), expected: -1 },
    { when: "malformed timestamp", newest: entry(final, "today"), expected: -1 },
    { when: "future timestamp", newest: entry(final, time(-1)), expected: -1 },
  ])(
    "both CI and the nightly report an age of $expected seconds when $when",
    ({ newest, expected }) => {
      expect(guardOutput({ [caches]: { actions_caches: newest ? [newest] : [] } })).toBe(
        `age=${expected}\n`,
      );
      expect(snapshotAgeSeconds(newest, now)).toBe(expected);
    },
  );

  it.each([false, true])("requests a run on an unsuccessful read (timeout %s)", (timedOut) => {
    expect(guardOutput({}, timedOut)).toBe("age=-1\n");
  });

  it("checks in the existing main job and can wake after failed CI", () => {
    const treeCheck = jobs["tree-check"]!;
    expect(read("ci.yml").on.push.branches).toEqual(["main"]);
    expect(treeCheck.if).toBe("github.event_name == 'push'");
    expect(treeCheck.steps[0]!.id).toBe("guard");
    expect(treeCheck.outputs?.["snapshot-age"]).toBe("${{ steps.guard.outputs.age }}");
    expect(jobs["wake-guard"]).toMatchObject({
      needs: ["tree-check", "ci"],
      if: "!cancelled() && github.event_name == 'push'",
      with: { "snapshot-age": "${{ fromJSON(needs.tree-check.outputs.snapshot-age || '-1') }}" },
      uses: "./.github/workflows/wake-budget-guard.yml",
    });
  });

  it("isolates the payload-free dispatch in the one job that needs write access", () => {
    const writers = Object.entries(jobs)
      .filter(([, job]) => Object.values(job.permissions ?? permissions).includes("write"))
      .map(([id]) => id);
    expect(writers).toEqual(["wake-guard"]);
    const wake = read("wake-budget-guard.yml").jobs.dispatch;
    expect(wake.if).toBe("inputs.snapshot-age < 0 || inputs.snapshot-age >= 21600");
    expect(wake.permissions).toEqual({ contents: "write" });
    expect(wake["timeout-minutes"]).toBe(1);
    expect(wake.steps).toHaveLength(1);
    expect(wake.steps[0]!.uses).toBeUndefined();

    writeFileSync(join(dir, "gh"), '#!/bin/bash\nprintf "%s\\n" "$@" >> "$CALLS"\n', {
      mode: 0o755,
    });
    const calls = join(dir, "calls");
    execFileSync("bash", ["-e", "-c", wake.steps[0]!.run!], {
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        CALLS: calls,
        GITHUB_REPOSITORY: "o/r",
      },
    });
    const { types } = read("budget-guard.yml").on.repository_dispatch;
    expect(types).toEqual(Object.values(dispatch));
    const fields = Object.entries(dispatch).flatMap(([name, value]) => ["-f", `${name}=${value}`]);
    expect(readFileSync(calls, "utf8").trimEnd().split("\n")).toEqual([
      "api",
      "repos/o/r/dispatches",
      ...fields,
    ]);
  });
});
