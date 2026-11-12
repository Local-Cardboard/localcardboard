import { describe, expect, it } from "vitest";
import { ci as ciCondition } from "@/tools/pr-check/conditions/ci";
import { ranPrReady as ranAll, standIn } from "./stand-in";

// Only this condition, so the other conditions' facts needn't be given.
const ranPrReady = (...[args, github, options]: Parameters<typeof ranAll>) =>
  ranAll(args, github, { conditions: [ciCondition], ...options });

// The CI condition (src/tools/pr-check/conditions/ci.ts), through pr:ready's run
// function: CI on the PR's last commit finished and passed. The stand-in was pushed
// at 17:14:09 and it is 17:20 now, unless a test says otherwise.
describe("pr:ready, CI", () => {
  it("is ready once CI passed on the last commit", async () => {
    const github = standIn({ checkRuns: [ci("completed", "success")] });

    const { code, printed } = await ranPrReady(["329"], github);

    expect(printed).toBe("#329 at 43d59a8: ready");
    expect(code).toBe(0);
  });

  // #360: a PR that only waits was still checked, so it exits 0; the lines say it waits.
  it("waits while CI is running, printing its lines and exiting 0", async () => {
    const github = standIn({ checkRuns: [ci("in_progress", null)] });

    const { code, printed } = await ranPrReady(["329"], github);

    expect(printed).toBe("#329 at 43d59a8 waits for:\n- CI to finish on 43d59a8");
    expect(code).toBe(0);
  });

  // #360: only a check that couldn't run exits non-zero, saying why.
  it("exits non-zero, saying why, when GitHub can't be read or there is no such PR", async () => {
    const unreachable = standIn({ failing: "error connecting to api.github.com" });

    expect(await ranPrReady(["329"], unreachable)).toEqual({
      code: 4,
      printed: "Couldn't read GitHub: error connecting to api.github.com",
    });
    expect(await ranPrReady(["329"], standIn({ state: null }))).toEqual({
      code: 2,
      printed: "There is no PR #329.",
    });
  });

  it("waits for CI that hasn't started yet", async () => {
    const github = standIn({ checkRuns: [] });

    expect((await ranPrReady(["329"], github)).printed).toBe(
      "#329 at 43d59a8 waits for:\n- CI to start on 43d59a8",
    );
  });

  it("refuses a PR whose CI failed, saying how it ended", async () => {
    const failed = await ranPrReady(["329"], standIn({ checkRuns: [ci("completed", "failure")] }));
    const cancelled = await ranPrReady(
      ["329"],
      standIn({ checkRuns: [ci("completed", "cancelled")] }),
    );

    expect(failed.printed).toBe(
      "#329 at 43d59a8 waits for:\n- CI to pass on 43d59a8: it ended failure",
    );
    expect(failed.code).toBe(0);
    expect(cancelled.printed).toContain("CI to pass on 43d59a8: it ended cancelled");
  });

  it("counts a skipped CI, as on a draft, as not passed", async () => {
    const { printed } = await ranPrReady(
      ["329"],
      standIn({ checkRuns: [ci("completed", "skipped")] }),
    );

    expect(printed).toContain("CI to pass on 43d59a8: it ended skipped");
  });

  it("says so when CI is still running 30 minutes after the push", async () => {
    const github = standIn({ checkRuns: [ci("queued", null)] });

    const at29 = await ranPrReady(["329"], github, { now: new Date("2026-11-12T17:43:59Z") });
    const at34 = await ranPrReady(["329"], github, { now: new Date("2026-11-12T17:48:30Z") });

    expect(at29.printed).toBe("#329 at 43d59a8 waits for:\n- CI to finish on 43d59a8");
    expect(at34.printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        "- CI to finish on 43d59a8: still not done 34 minutes after the push; tell Ronny in chat",
    );
  });

  it("says so when CI hasn't even started 30 minutes after the push", async () => {
    const { printed } = await ranPrReady(["329"], standIn({ checkRuns: [] }), {
      now: new Date("2026-11-12T17:50:00Z"),
    });

    expect(printed).toContain(
      "CI to start on 43d59a8: still not done 35 minutes after the push; tell Ronny in chat",
    );
  });

  it("goes by the latest run when CI was rerun on the same commit", async () => {
    const failedThenPassed = standIn({
      checkRuns: [
        ci("completed", "success", "2026-11-12T17:30:00Z"),
        ci("completed", "failure", "2026-11-12T17:14:33Z"),
      ],
    });
    const passedThenRunning = standIn({
      checkRuns: [
        ci("completed", "success", "2026-11-12T17:14:33Z"),
        ci("in_progress", null, "2026-11-12T17:30:00Z"),
      ],
    });

    expect((await ranPrReady(["329"], failedThenPassed)).printed).toBe("#329 at 43d59a8: ready");
    expect((await ranPrReady(["329"], passedThenRunning)).printed).toContain(
      "CI to finish on 43d59a8",
    );
  });

  it("reads only our CI job, not other apps' checks", async () => {
    const github = standIn({
      checkRuns: [
        {
          name: "CodeRabbit",
          app: "coderabbitai",
          status: "in_progress",
          conclusion: null,
          startedAt: "2026-11-12T17:14:45Z",
        },
        {
          name: "CI",
          app: "some-other-app",
          status: "completed",
          conclusion: "success",
          startedAt: "2026-11-12T17:14:40Z",
        },
        {
          name: "Greptile Review",
          app: "greptile-apps",
          status: "completed",
          conclusion: "failure",
          startedAt: "2026-11-12T17:14:26Z",
        },
      ],
    });

    expect((await ranPrReady(["329"], github)).printed).toBe(
      "#329 at 43d59a8 waits for:\n- CI to start on 43d59a8",
    );
  });
});

function ci(status: string, conclusion: string | null, startedAt = "2026-11-12T17:14:33Z") {
  return { name: "CI", app: "github-actions", status, conclusion, startedAt };
}
