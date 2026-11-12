import { describe, expect, it } from "vitest";
import { githubReader } from "@/tools/pr-check/github";
import type { Condition } from "@/tools/pr-check/types";
import { LAST_COMMIT, ranPrReady, standIn } from "./pr-check/stand-in";

// pr:ready (src/tools/pr-ready.ts) through its run function, with a stand-in for
// GitHub. Each condition's own tests are in test/pr-check/.
const passed = [
  {
    name: "CI",
    app: "github-actions",
    status: "completed",
    conclusion: "success",
    startedAt: "2026-11-12T17:14:33Z",
  },
];

/** A stand-in condition that waits for what it is given, and notes the commit it saw. */
function waitsFor(name: string, waits: string[], seen: string[] = []): Condition {
  return {
    name,
    async waits({ commit }) {
      seen.push(commit);
      return waits;
    },
  };
}

describe("pr:ready", () => {
  it("names every condition the PR waits for, not just the first", async () => {
    const conditions = [
      waitsFor("first", ["CI to finish on 43d59a8"]),
      waitsFor("met", []),
      waitsFor("second", ["a review of ours", "Ronny's ok"]),
    ];

    const { code, printed } = await ranPrReady(["329"], standIn(), { conditions });

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n- CI to finish on 43d59a8\n- a review of ours\n- Ronny's ok",
    );
    expect(code).toBe(1);
  });

  it("reads the last commit first and checks every condition against it", async () => {
    const github = standIn({ checkRuns: passed });
    const seen: string[] = [];
    const conditions = [waitsFor("one", [], seen), waitsFor("two", [], seen)];

    await ranPrReady(["329"], github, { conditions });

    expect(github.asked[0]).toBe("lastCommit 329");
    expect(seen).toEqual([LAST_COMMIT, LAST_COMMIT]);
  });

  it("checks CI by default", async () => {
    const { printed } = await ranPrReady(["329"], standIn({ checkRuns: [] }));

    expect(printed).toContain("CI to start on 43d59a8");
  });

  it("takes the PR as 329 or #329, and nothing else", async () => {
    const github = standIn({ checkRuns: passed });

    expect((await ranPrReady(["#329"], github)).printed).toBe("#329 at 43d59a8: ready");
    for (const args of [[], ["main"], ["329", "330"]]) {
      const { code, printed } = await ranPrReady(args, github);
      expect(printed).toBe("Usage: npm run pr:ready <PR number>");
      expect(code).toBe(2);
    }
  });

  it("makes no call that changes anything: every gh call is a plain read", async () => {
    const calls: string[][] = [];
    const answers: Record<string, unknown> = {
      "repos/{owner}/{repo}/pulls/329": { head: { sha: LAST_COMMIT } },
      [`repos/{owner}/{repo}/commits/${LAST_COMMIT}/check-runs?per_page=100`]: {
        check_runs: [
          {
            name: "CI",
            app: { slug: "github-actions" },
            status: "in_progress",
            conclusion: null,
            started_at: "2026-11-12T17:14:33Z",
          },
        ],
      },
      [`repos/{owner}/{repo}/commits/${LAST_COMMIT}/check-suites?per_page=100`]: {
        check_suites: [
          { created_at: "2026-11-12T17:14:24Z" },
          { created_at: "2026-11-12T17:14:09Z" },
        ],
      },
    };
    const github = githubReader((args) => {
      calls.push(args);
      const answer = answers[args[1]!];
      if (!answer) throw new Error(`no answer for gh ${args.join(" ")}`);
      return JSON.stringify(answer);
    });

    const { printed } = await ranPrReady(["329"], github, {
      now: new Date("2026-11-12T17:50:00Z"),
    });

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        "- CI to finish on 43d59a8: still not done 35 minutes after the push; tell Ronny in chat",
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) expect(args).toEqual(["api", args[1]]);
  });
});
