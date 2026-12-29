import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { file } from "../../../../.github/dev-sync-alert";
import { runs } from "./runs";
import { readRoot, ROOT, stepsOf } from "./tools-deploy-a-selector";

describe("the dev updater's alert in Linear", () => {
  // The only names Linear knows here, as they were checked on Dec 22, 2026.
  const TEAM = "84f7db38-ff6d-42a0-a87a-40090dc41845";
  const TOOLING = "8372f281-7ab5-44e2-9fd1-82e3134d1b8e";
  const TRIAGE = "b909cdf1-b30b-47aa-ad31-e1c764eebe35";
  const BUG = "6de5a7a3-fb5a-4334-82e4-b02f08a741b5";
  const TITLE = "The dev API sync failed";
  const OPEN = ["triage", "backlog", "unstarted", "started"];
  const CLOSED = ["completed", "canceled", "duplicate"];

  type Issue = { title: string; state: string };
  type Input = Record<string, unknown> & { labelIds: string[]; description: string };

  /** A Linear that lets this key search and file issues, and refuses anything else. */
  function linear(issues: Issue[], known: string[]) {
    const filed: Input[] = [];
    const refused = (message: string) => Response.json({ errors: [{ message }] });
    const answer = (query: string, variables: Record<string, unknown>) => {
      if (query.startsWith("query ")) {
        const nodes = issues.flatMap(({ title, state }, k) =>
          title === variables.title && variables.team === TEAM
            ? [
                {
                  ...{ identifier: `LCB-${k + 1}`, url: `https://linear.app/LCB-${k + 1}` },
                  createdAt: `2026-12-${10 + k}T00:00:00Z`,
                  state: { type: state },
                },
              ]
            : [],
        );
        return Response.json({ data: { issues: { nodes } } });
      }
      if (!/\bissueCreate\(/.test(query) || /\b(?!issueCreate\b)\w+(?:Create|Update)\(/.test(query))
        return refused("Invalid scope: write required");
      const input = variables.input as Input;
      const names = [input.teamId, input.projectId, input.stateId, ...input.labelIds] as string[];
      const unknown = names.find((name) => name !== undefined && !known.includes(name));
      if (unknown) return refused(`Entity not found: ${unknown}`);
      filed.push(input);
      const issue = { identifier: "LCB-99", url: "https://linear.app/LCB-99" };
      return Response.json({ data: { issueCreate: { success: true, issue } } });
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const { query, variables } = JSON.parse(init!.body as string);
      return answer(query, variables);
    });
    return filed;
  }

  let printed: string[];
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));
  });
  afterEach(() => vi.restoreAllMocks());

  const issue = (states: string[]) =>
    fc.record({ title: fc.constant(TITLE), state: fc.constantFrom(...states) });
  const history = fc.oneof(
    { arbitrary: fc.array(issue(CLOSED), { maxLength: 5 }), weight: 2 },
    fc.array(issue([...CLOSED, ...OPEN]), { maxLength: 5 }),
  );
  const commit = fc.oneof(fc.stringMatching(/^[0-9a-f]{40}$/), fc.constantFrom("unknown", ""));
  const markdown = fc.constantFrom(
    "`",
    "```",
    "\n",
    "**",
    "[a](b)",
    "| ",
    "$(x)",
    "+++",
    "é",
    "a ",
  );
  const streak = fc.record({
    reason: fc.array(markdown, { maxLength: 40 }).map((parts) => parts.join("")),
    since: fc.constantFrom("2026-12-16T09:00:00Z", "unknown"),
    ...{ api: commit, served: commit },
  });

  it("files exactly one Tooling issue unless one is open, with only what the key may do (#1127, #1151, #1166)", async () => {
    // Without the label, as after someone deletes it.
    const known = fc.constantFrom<string[]>([TEAM, TOOLING, TRIAGE, BUG], [TEAM, TOOLING, TRIAGE]);
    await fc.assert(
      fc.asyncProperty(
        history,
        streak,
        known,
        async (issues, { reason, since, api, served }, known) => {
          printed = [];
          const filed = linear(issues, known);
          const key = { LINEAR_API_KEY: "key", GITHUB_REF: "refs/heads/main" };
          const inputs = { REASON: reason, SINCE: since, API: api, SERVED: served };
          const code = await file({ NODE_ENV: "test", ...key, ...inputs }, false);
          if (issues.some(({ state }) => OPEN.includes(state))) {
            expect({ code, filed, said: printed[0] }).toEqual({
              ...{ code: 0, filed: [] },
              said: expect.stringMatching(/^::notice::LCB-\d is open/),
            });
          } else if (!known.includes(BUG)) {
            expect({ code, filed, said: printed[0] }).toEqual({
              ...{ code: 1, filed: [] },
              said: expect.stringMatching(/^::error::.*Entity not found/),
            });
          } else {
            expect({ code, said: printed[0], filed }).toEqual({
              ...{ code: 0, said: "::notice::Filed LCB-99: https://linear.app/LCB-99" },
              filed: [
                {
                  ...{ teamId: TEAM, projectId: TOOLING, stateId: TRIAGE, labelIds: [BUG] },
                  ...{ title: TITLE, description: expect.any(String) },
                },
              ],
            });
            for (const part of [reason, since, api, served]) {
              expect(filed[0]!.description).toContain(part);
            }
            // It names the latest closed one instead of relating the two.
            const last = `LCB-${issues.length}`;
            const named = filed[0]!.description.match(/\[LCB-\d+\](?:\(.*\), now closed)?/g) ?? [];
            expect(named).toEqual(
              issues.length > 0 ? [`[${last}](https://linear.app/${last}), now closed`] : [],
            );
          }
        },
      ),
      runs(200),
    );
  });
});

/** The jobs of a workflow by the names they show, one for each shard of a job that has them, each
 *  with its text. */
function jobsOf(workflow: string): Map<string, string> {
  const [, jobs = ""] = readRoot(`.github/workflows/${workflow}`).split(/^jobs:$/m);
  return new Map(
    jobs.split(/^ {2}(?=[\w-]+:$)/m).flatMap((job) => {
      // The CI job shows another name on a draft PR, where it is skipped.
      const name = /^ {4}name: (?:\$\{\{ .+ \|\| '(\w+)' \}\}|(.+))$/m.exec(job);
      if (!name) return [];
      const shards = /^ {8}shard: \[(.+)\]$/m.exec(job)?.[1]?.split(", ") ?? [""];
      return shards.map((shard): [string, string] => [
        (name[1] ?? name[2]!)
          .replace("${{ matrix.shard }}", shard)
          .replace("${{ strategy.job-total }}", String(shards.length)),
        job,
      ]);
    }),
  );
}

describe("the weekly health report", { timeout: 60_000 }, () => {
  const RESULTS = ["success", "failure", "timed_out", "cancelled", "skipped", "other"];
  // Runs the real report on a made-up week.
  const REPORT = `
import json, sys
from datetime import datetime, timezone
sys.path.insert(0, sys.argv[1])
import weekly_health as health
def report(week):
    def api(path):
        name, rest = path.split("/")[:2]
        page = int(path.split("&page=")[1])
        if name == "workflows":
            runs = week[rest]
            return {"total_count": len(runs), "workflow_runs": runs[(page - 1) * 100:page * 100]}
        jobs = next(run["jobs"] for runs in week.values() for run in runs if run["id"] == int(rest))
        return {"total_count": len(jobs), "jobs": jobs}
    return health.report(datetime(2026, 12, 14, tzinfo=timezone.utc), "a" * 40, api)
print(json.dumps([report(week) for week in json.load(sys.stdin)]))`;

  const warnings = readdirSync(join(ROOT, ".github/workflows")).flatMap((workflow) =>
    stepsOf(workflow)
      .filter(({ text }) => /^ {8}continue-on-error: true$/m.test(text))
      .map(({ name }) => ({ workflow, name })),
  );
  const names = [...new Set(warnings.map(({ name }) => name))];
  // Every job of ci.yml, so that a new or renamed one must be in the report too.
  const ciJobs = jobsOf("ci.yml");
  const checking = [...ciJobs.keys()].filter((name) => !["Tree check", "Audit"].includes(name));
  const JOBS: Record<string, string[]> = {
    "nightly.yml": checking.map((name) => `CI / ${name}`),
    "proofs.yml": [...jobsOf("proofs.yml").keys()],
    "ci.yml": [...ciJobs.keys()],
    "daemon-cache.yml": [...jobsOf("daemon-cache.yml").keys()],
    "dev-sync-alert.yml": ["File it in Linear"],
    "pr-title.yml": ["PR title"],
  };

  const conclusion = fc.constantFrom(...RESULTS.slice(0, 5), "neutral");
  const steps = fc.dictionary(fc.constantFrom(...names, "Set up Bun"), conclusion, { maxKeys: 6 });
  const run = (workflow: string) =>
    fc.record({
      conclusion,
      run_attempt: fc.integer({ min: 1, max: 3 }),
      jobs: fc.array(fc.record({ name: fc.constantFrom(...JOBS[workflow]!), conclusion, steps }), {
        ...{ minLength: 1, maxLength: 3 },
      }),
    });
  const week = fc.record(
    Object.fromEntries(
      Object.keys(JOBS).map((workflow) => [
        workflow,
        // More than the 100 runs GitHub puts on a page, now and then.
        fc.array(run(workflow), { maxLength: workflow === "ci.yml" ? 130 : 6, size: "large" }),
      ]),
    ),
  );

  /** A row's counts, worked out from the results that belong in it. */
  function row(name: string, results: string[]) {
    const counted = RESULTS.map((kind) =>
      String(results.filter((one) => (RESULTS.includes(one) ? one : "other") === kind).length),
    );
    const cells = results.length > 0 ? counted : RESULTS.map(() => "no data");
    return `| ${name} | ${cells.join(" | ")} |`;
  }

  it("counts each result of every step that only warns, and of the alert's workflow (#1109)", () => {
    expect(names).toEqual(expect.arrayContaining(["Secret scan (warning)"]));
    fc.assert(
      fc.property(fc.array(week, { minLength: 1, maxLength: 4 }), (weeks) => {
        let id = 0;
        const input = weeks.map((week) =>
          Object.fromEntries(
            Object.entries(week).map(([workflow, all]) => [
              workflow,
              all.map((run) => ({
                ...{ ...run, id: ++id, created_at: "2026-12-10T12:00:00Z" },
                jobs: run.jobs.map((job) => ({
                  ...{ ...job, id: ++id, run_attempt: 1 },
                  steps: Object.entries(job.steps).map(([name, conclusion]) => ({
                    name,
                    conclusion,
                  })),
                })),
              })),
            ]),
          ),
        );
        const args = ["-B", "-c", REPORT, join(ROOT, ".github")];
        const reports = JSON.parse(
          execFileSync("python3", args, { input: JSON.stringify(input), encoding: "utf8" }),
        ) as string[];
        for (const [k, week] of weeks.entries()) {
          for (const [workflow, runs] of Object.entries(week)) {
            if (runs.length === 0) continue;
            const section = reports[k]!.split(/^## /m).find((part) =>
              part.startsWith(`[${workflow}]`),
            );
            for (const job of JOBS[workflow]!) {
              const jobs = runs.flatMap((run) => run.jobs).filter(({ name }) => name === job);
              // One job's rows, from its own to the next job's.
              const rows = section!
                .split(/^(?=\| \*\*)/m)
                .find((part) => part.startsWith(`| **${job}**`));
              const lines = rows?.split("\n") ?? [];
              expect(lines[0]).toBe(
                row(
                  `**${job}**`,
                  jobs.map(({ conclusion }) => conclusion),
                ),
              );
              // The nightly run calls ci.yml, so its steps show there too.
              const own = workflow === "nightly.yml" ? "ci.yml" : workflow;
              const text = ciJobs.get(job.replace("CI / ", ""));
              const warns = warnings.filter(
                (step) =>
                  step.workflow === own &&
                  (own !== "ci.yml" || text!.includes(`name: ${step.name}\n`)),
              );
              expect(lines).toEqual(
                expect.arrayContaining(
                  warns.map(({ name }) =>
                    row(
                      name,
                      jobs.flatMap(({ steps }) => (name in steps ? [steps[name]!] : [])),
                    ),
                  ),
                ),
              );
            }
          }
        }
      }),
      runs(5),
    );
  });

  it("watches every workflow with a step that only warns (#1109)", () => {
    // The nightly run calls ci.yml, so its steps show there too.
    expect(new Set(warnings.map(({ workflow }) => workflow))).toEqual(
      new Set(["ci.yml", "pr-title.yml"]),
    );
    expect(readRoot(".github/workflows/nightly.yml")).toContain("uses: ./.github/workflows/ci.yml");
  });
});

describe("the rehearsal box's alert receiver", { timeout: 60_000 }, () => {
  const RECEIVER = join(ROOT, "deploy/check/alert-receiver.mjs");

  function start(address: string | undefined) {
    const folder = mkdtempSync(join(tmpdir(), "lcb-receiver-"));
    const { LCB_ALERT_URL: _, ...rest } = process.env;
    const env = { ...rest, ...(address === undefined ? {} : { LCB_ALERT_URL: address }) };
    const child = spawn(process.execPath, [RECEIVER, folder], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const said = Promise.all([text(child.stdout), text(child.stderr)]).then((parts) =>
      parts.join(""),
    );
    return { child, said, folder };
  }
  async function freePort() {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    server.close();
    await once(server, "close");
    return port;
  }
  /** Waits until the receiver answers, or gives up if it stopped. */
  async function post(child: ChildProcess, url: string) {
    while (child.exitCode === null) {
      const answer = await fetch(url, { method: "POST", body: '{"notice":1}' }).catch(() => null);
      if (answer) return answer.status;
      await delay(5);
    }
    return undefined;
  }

  const secret = fc.stringMatching(/^[0-9a-f]{16}$/);
  // Every way to get the address wrong. The path is the secret in each.
  const REFUSED = [
    ...["127.0.0.1:8099/*/", "//127.0.0.1:8099/*/", "http//127.0.0.1:8099/*/", "/*/", "*"],
    ...["http://127.0.0.1:80 99/*/", "http://[127.0.0.1:8099/*/", "http://127.0.0.1:99999/*/"],
    ...["http://127.0.0.1:port/*/", "http://alerts.example/*/", "http://127.0.0.1@a.example/*/"],
    ...["https://localhost:8099/*/", "file:///*/", "http://*@[::1]:8099/", "http:///*/ x"],
  ];

  it("never prints or saves any of the address, whether it takes it or not (#1167)", async () => {
    const pairs = fc.array(fc.tuple(fc.constantFrom(...REFUSED), secret), {
      ...{ minLength: 5, maxLength: 5 },
    });
    async function refuses(address: string | undefined, hidden: string) {
      const { child, said, folder } = start(address);
      const [code] = await once(child, "exit");
      expect({ address, code, saved: readdirSync(folder) }).toEqual({
        address,
        code: 1,
        saved: [],
      });
      expect((await said).includes(hidden), address).toBe(false);
      expect(await said).toContain("LCB_ALERT_URL needs a 127.0.0.1 address");
      rmSync(folder, { recursive: true });
    }
    async function takes(hidden: string) {
      const port = await freePort();
      const address = `http://127.0.0.1:${port}/${hidden}/`;
      const { child, said, folder } = start(address);
      try {
        expect(await post(child, address)).toBe(200);
        expect(await post(child, `http://127.0.0.1:${port}/${hidden}`)).toBe(404);
      } finally {
        child.kill();
      }
      const saved = readFileSync(join(folder, "received.jsonl"), "utf8");
      expect(saved.trim().split("\n")).toHaveLength(2);
      expect(`${saved}${await said}`).not.toContain(hidden);
      rmSync(folder, { recursive: true });
    }
    await Promise.all([refuses("", "no secret"), refuses(undefined, "no secret")]);
    await fc.assert(
      fc.asyncProperty(pairs, secret, async (refused, taken) => {
        await Promise.all([
          ...refused.map(([address, hidden]) => refuses(address.replace("*", hidden), hidden)),
          takes(taken),
        ]);
      }),
      {
        ...runs(2),
        examples: [[REFUSED.map((one) => [one, "0123456789abcdef"]), "fedcba9876543210"]],
      },
    );
  });
});
