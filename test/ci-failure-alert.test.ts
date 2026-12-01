import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Event,
  type Failure,
  fileEvent,
  fileFailure,
  linear,
  nameFailure,
} from "../.github/ci-failure-alert";

const RUN = {
  name: "CI",
  html_url: "https://github.com/o/r/actions/runs/1",
  event: "push",
  head_branch: "main",
  head_sha: "abc123",
};

// A job as GitHub's jobs API lists it, its steps in order.
function job(conclusion: string, steps: [string, string, string?][]) {
  return {
    id: 7,
    name: "CI",
    html_url: "https://github.com/o/r/actions/runs/1/job/7",
    conclusion,
    steps: steps.map(([name, stepConclusion, started]) => ({
      name,
      conclusion: stepConclusion,
      started_at: started ?? "2026-11-30T10:00:00Z",
    })),
  };
}

const TEST_FAILED = job("failure", [
  ["Lint", "success"],
  ["Test", "failure", "2026-11-30T10:01:00Z"],
  ["Build", "skipped"],
]);

// GitHub's log of a job: each line starts with its time, and Vitest colours its summary.
const LOG = [
  "2026-11-30T10:00:30.1234567Z  FAIL  test/lint.test.ts > printed by an earlier step",
  "2026-11-30T10:01:20.0000000Z  \u001b[41m FAIL \u001b[49m test/a.test.ts > reads printings",
  "2026-11-30T10:01:20.5000000Z  FAIL  test/b.test.ts > a later failure",
].join("\n");

const reader = (annotations: string[], log = LOG) => ({
  annotations: () => annotations,
  log: () => log,
});

describe("naming a failure", () => {
  it("names the workflow, job, failing step and first test Vitest reports failed in that step", () => {
    const verdict = nameFailure(RUN, [job("success", []), TEST_FAILED], reader([]));
    expect(verdict).toMatchObject({
      file: true,
      failure: { title: "CI failure: CI / CI / Test / test/a.test.ts > reads printings" },
    });
  });

  it("names the failing step when GitHub won't hand over the job's log", () => {
    const verdict = nameFailure(RUN, [TEST_FAILED], {
      annotations: () => [],
      log: () => {
        throw new Error("HTTP 404");
      },
    });
    expect(verdict).toMatchObject({ file: true, failure: { title: "CI failure: CI / CI / Test" } });
  });

  it("stops at the step when the log names no failed test", () => {
    const verdict = nameFailure(RUN, [TEST_FAILED], reader([], "2026-11-30T10:01:05.0Z error"));
    expect(verdict).toMatchObject({ file: true, failure: { title: "CI failure: CI / CI / Test" } });
  });

  it("files a job that ran past its timeout, which GitHub ends cancelled", () => {
    const timedOut = job("cancelled", [["Run every word", "cancelled"]]);
    const verdict = nameFailure({ ...RUN, name: "Every word", event: "schedule" }, [timedOut], {
      annotations: () => [
        "The job has exceeded the maximum execution time of 15m0s",
        "The operation was canceled.",
      ],
      log: () => expect.unreachable("a timeout's name doesn't read the log"),
    });
    expect(verdict).toMatchObject({
      file: true,
      failure: { title: "CI timeout: Every word / CI / Run every word", timedOut: true },
    });
  });

  // The nightly run calls the alert once per failed job, each call naming its job.
  it("names the failure of the job it's given, so two failed jobs make two names", () => {
    const deep = {
      ...job("failure", [["Prove search text, deep scope", "failure", "2026-11-30T10:02:00Z"]]),
      id: 8,
      name: "Deep scope",
    };
    const jobs = [{ ...job("success", []), name: "PGlite" }, TEST_FAILED, deep];
    const names = ["CI", "Deep scope"].map((only) => nameFailure(RUN, jobs, reader([]), only));
    expect(names).toMatchObject([
      {
        file: true,
        failure: { title: "CI failure: CI / CI / Test / test/a.test.ts > reads printings" },
      },
      {
        file: true,
        failure: { title: "CI failure: CI / Deep scope / Prove search text, deep scope" },
      },
    ]);
  });

  it("files nothing for a job it's given that passed or isn't in the run", () => {
    const jobs = [{ ...job("success", []), name: "PGlite" }, TEST_FAILED];
    expect(nameFailure(RUN, jobs, reader([]), "PGlite")).toMatchObject({ file: false });
    expect(nameFailure(RUN, jobs, reader([]), "Every word")).toMatchObject({ file: false });
  });

  it("files nothing for a run a newer push cancelled", () => {
    const superseded = job("cancelled", [["Test", "cancelled"]]);
    const verdict = nameFailure(
      RUN,
      [superseded],
      reader([
        "Canceling since a higher priority waiting request for CI-refs/heads/main exists",
        "The operation was canceled.",
      ]),
    );
    expect(verdict).toMatchObject({ file: false });
  });
});

const FAILURE: Failure = {
  title: "CI failure: CI / CI / Test / test/a.test.ts > reads printings",
  timedOut: false,
  workflow: "CI",
  job: "CI",
  step: "Test",
  test: "test/a.test.ts > reads printings",
  runUrl: RUN.html_url,
  jobUrl: TEST_FAILED.html_url,
  event: "push",
  branch: "main",
  sha: "abc123",
};

// Answers each request with the next answer, and keeps what was sent.
function linearStandIn(issues: { identifier: string; createdAt: string; type: string }[]) {
  const sent: { query: string; variables: Record<string, unknown> }[] = [];
  const send = async (query: string, variables: Record<string, unknown>) => {
    sent.push({ query, variables });
    if (query.includes("issues(")) {
      const nodes = issues.map(({ identifier, createdAt, type }) => ({
        id: `id-${identifier}`,
        identifier,
        url: `https://linear.app/lcb/issue/${identifier}`,
        createdAt,
        state: { type },
      }));
      return { issues: { nodes } };
    }
    if (query.includes("issueCreate(")) {
      return {
        issueCreate: { success: true, issue: { id: "new", identifier: "LCB-9", url: "u" } },
      };
    }
    return { issueRelationCreate: { success: true } };
  };
  return { sent, send };
}

describe("filing a failure in Linear", () => {
  it("files a failure LCB has no issue for in Triage, labelled Bug, tooling and backend, with no priority", async () => {
    const linear = linearStandIn([]);
    expect(await fileFailure(FAILURE, linear.send)).toBe("Filed LCB-9: u");
    expect(linear.sent.map(({ query }) => query.match(/(issues|issueCreate)\(/)?.[1])).toEqual([
      "issues",
      "issueCreate",
    ]);
    expect(linear.sent[0]!.variables.title).toBe(FAILURE.title);
    const { input } = linear.sent[1]!.variables as { input: Record<string, unknown> };
    expect(input).toMatchObject({
      title: FAILURE.title,
      stateId: "b909cdf1-b30b-47aa-ad31-e1c764eebe35",
      labelIds: [
        "6de5a7a3-fb5a-4334-82e4-b02f08a741b5",
        "10f0f46f-a69b-4044-989b-62e977d0765b",
        "66849860-6faa-48d0-a798-7cb07c4ac24a",
      ],
    });
    expect(input).not.toHaveProperty("priority");
    expect(input.description).toContain(`**Found while:** CI failure alert, run ${RUN.html_url}.`);
  });

  it("adds nothing while an issue for the same failure is open", async () => {
    const linear = linearStandIn([
      { identifier: "LCB-3", createdAt: "2026-11-01", type: "completed" },
      { identifier: "LCB-5", createdAt: "2026-11-20", type: "triage" },
    ]);
    expect(await fileFailure(FAILURE, linear.send)).toContain("LCB-5 is open");
    expect(linear.sent).toHaveLength(1);
  });

  it.each(["completed", "canceled", "duplicate"])(
    "files the failure again once its issue is %s, linked to the latest closed one",
    async (closed) => {
      const linear = linearStandIn([
        { identifier: "LCB-3", createdAt: "2026-11-01", type: "completed" },
        { identifier: "LCB-5", createdAt: "2026-11-20", type: closed },
      ]);
      expect(await fileFailure(FAILURE, linear.send)).toContain("Filed LCB-9, linked to LCB-5");
      expect(linear.sent[2]!.variables.input).toEqual({
        issueId: "new",
        relatedIssueId: "id-LCB-5",
        type: "related",
      });
      // The new issue names the old one itself, so a relation Linear refuses loses no link.
      const { description } = linear.sent[1]!.variables.input as { description: string };
      expect(description).toContain("[LCB-5](https://linear.app/lcb/issue/LCB-5)");
    },
  );
});

const EVENT: Event = {
  title: "Budget guard: deep off until Jan 1, 2027",
  text: "**What's wrong:** The budget guard turned deep off.",
};

describe("filing an event in Linear", () => {
  it("files the caller's title and text in Triage, labelled Improvement, tooling and backend", async () => {
    const linear = linearStandIn([]);
    expect(await fileEvent(EVENT, linear.send)).toBe("Filed LCB-9: u");
    expect(linear.sent[0]!.variables.title).toBe(EVENT.title);
    expect(linear.sent[1]!.variables.input).toMatchObject({
      title: EVENT.title,
      description: EVENT.text,
      stateId: "b909cdf1-b30b-47aa-ad31-e1c764eebe35",
      labelIds: [
        "58daeebf-c179-484a-82b7-be93492227d0",
        "10f0f46f-a69b-4044-989b-62e977d0765b",
        "66849860-6faa-48d0-a798-7cb07c4ac24a",
      ],
    });
  });

  // The guard sends an event on every run until one gets through, so an issue with its
  // title, even one closed since, is that event filed already.
  it("files an event once: nothing once an issue in any state has its title", async () => {
    for (const type of ["triage", "completed", "canceled"]) {
      const linear = linearStandIn([{ identifier: "LCB-5", createdAt: "2026-12-02", type }]);
      expect(await fileEvent(EVENT, linear.send)).toContain("LCB-5 has this event's title");
      expect(linear.sent).toHaveLength(1);
    }
  });
});

describe("the event command", () => {
  function nameEvent(event: string) {
    const dir = mkdtempSync(join(tmpdir(), "alert-"));
    const output = join(dir, "output");
    const result = spawnSync(process.execPath, [".github/ci-failure-alert.ts", "event"], {
      encoding: "utf8",
      env: { ...process.env, EVENT: event, GITHUB_OUTPUT: output },
    });
    const written = existsSync(output) ? readFileSync(output, "utf8") : "";
    rmSync(dir, { recursive: true, force: true });
    return { result, written };
  }

  it("hands the file job the event, keyed by its title", () => {
    const { result, written } = nameEvent(JSON.stringify(EVENT, null, 2));
    expect(result.status).toBe(0);
    expect(written).toMatch(/^file=true\nkey=[0-9a-f]{16}\nfailure=/);
    expect(JSON.parse(written.split("failure=")[1]!)).toEqual(EVENT);
  });

  it("fails red on an event with no text", () => {
    const { result } = nameEvent(JSON.stringify({ title: EVENT.title }));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("::error::EVENT needs a title and a text.");
  });
});

describe("Linear's answers", () => {
  const answer = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status });

  it("fails on an errors field even with HTTP 200", async () => {
    const send = linear("key", answer(200, { data: null, errors: [{ message: "Bad label" }] }));
    await expect(send("query", {})).rejects.toThrow(
      "Linear answered with errors (HTTP 200): Bad label.",
    );
  });

  it("says plainly when Linear rejects the key", async () => {
    const body = {
      errors: [
        { message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } },
      ],
    };
    await expect(linear("key", answer(400, body))("query", {})).rejects.toThrow(
      "Linear rejected LINEAR_API_KEY (HTTP 400): Authentication required.",
    );
  });
});

// The command a workflow step runs, with no network: a missing key stops it first.
function file(env: Record<string, string>, ...args: string[]) {
  return spawnSync(process.execPath, [".github/ci-failure-alert.ts", "file", ...args], {
    encoding: "utf8",
    env: { ...process.env, FAILURE: JSON.stringify(FAILURE), ...env },
  });
}

describe("the file command", () => {
  it("fails red and says so when LINEAR_API_KEY is missing", () => {
    const result = file({ LINEAR_API_KEY: "" });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("::error::LINEAR_API_KEY is missing");
  });

  it("files an event the event command named, by its own path", () => {
    const result = file({ FAILURE: JSON.stringify(EVENT) }, "--dry-run");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("58daeebf-c179-484a-82b7-be93492227d0");
    expect(result.stdout).not.toContain("6de5a7a3-fb5a-4334-82e4-b02f08a741b5");
  });

  it("prints the GraphQL it would send on a dry run, with no key", () => {
    const result = file({}, "--dry-run");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("mutation Create($input: IssueCreateInput!)");
    expect(result.stdout).toContain(JSON.stringify(FAILURE.title));
  });
});
