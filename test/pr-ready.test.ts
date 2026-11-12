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

    expect(github.asked[0]).toBe("pullRequest 329");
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

  it("refuses a closed or merged PR before checking anything", async () => {
    for (const [state, line] of [
      ["closed", "#307 at 43d59a8: closed without merging, so there is nothing to check"],
      ["merged", "#307 at 43d59a8: already merged, so there is nothing to check"],
    ] as const) {
      const github = standIn({ state, checkRuns: passed });
      const seen: string[] = [];

      const { code, printed } = await ranPrReady(["307"], github, {
        conditions: [waitsFor("one", [], seen)],
      });

      expect(printed).toBe(line);
      expect(code).toBe(3);
      expect(seen).toEqual([]);
      expect(github.asked).toEqual(["pullRequest 307"]);
    }
  });

  it("says plainly when there is no PR with that number", async () => {
    const { code, printed } = await ranPrReady(["999999"], standIn({ state: null }));

    expect(printed).toBe("There is no PR #999999.");
    expect(code).toBe(2);
  });

  it("ends a failed read of GitHub in one plain line", async () => {
    const { code, printed } = await ranPrReady(
      ["329"],
      standIn({ failing: "gh: HTTP 502 Bad Gateway" }),
    );

    expect(printed).toBe("Couldn't read GitHub: gh: HTTP 502 Bad Gateway");
    expect(code).toBe(4);
  });

  it("makes no call that changes anything: every gh call is a plain read", async () => {
    const calls: string[][] = [];
    const answers: Record<string, unknown> = {
      "repos/{owner}/{repo}/pulls/329": {
        head: { sha: LAST_COMMIT },
        state: "open",
        merged: false,
      },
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
      // #317: a ticket PR with a review of ours of its last commit, not behind main.
      "repos/{owner}/{repo}/pulls/329/files?per_page=100&page=1": [
        { filename: "src/tools/pr-ready.ts" },
      ],
      "repos/{owner}/{repo}/issues/329/comments?per_page=100&page=1": [
        { user: { login: "lcb-claude[bot]" }, body: `Our review: Sol read ${LAST_COMMIT}` },
      ],
      [`repos/{owner}/{repo}/compare/${LAST_COMMIT}...main?per_page=1`]: { files: [] },
      // #318: no label needed (nothing a player sees changes), no question open.
      "repos/{owner}/{repo}/issues/329/labels?per_page=100&page=1": [{ name: "build" }],
      "repos/{owner}/{repo}/pulls?state=open&per_page=100&page=1": [
        { number: 329, user: { login: "lcb-claude[bot]" }, body: "Closes #316" },
      ],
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

  describe("reading GitHub through gh", () => {
    /** A gh that answers the PR read with this, or fails as execFileSync does. */
    const gh = (answer: unknown) =>
      githubReader(() => {
        if (answer instanceof Error) throw answer;
        return JSON.stringify(answer);
      });
    /** How execFileSync fails when gh exits non-zero: gh's message is on stderr. */
    const ghFailed = (stderr: string) =>
      Object.assign(new Error("Command failed: gh api ..."), { status: 1, stderr });

    it("tells a merged PR from one closed without merging", async () => {
      const merged = gh({ head: { sha: LAST_COMMIT }, state: "closed", merged: true });
      const closed = gh({ head: { sha: LAST_COMMIT }, state: "closed", merged: false });

      expect((await ranPrReady(["332"], merged)).printed).toContain("already merged");
      expect((await ranPrReady(["307"], closed)).printed).toContain("closed without merging");
    });

    it("takes GitHub's Not Found as no PR with that number", async () => {
      const github = gh(ghFailed("gh: Not Found (HTTP 404)\n"));

      expect(await ranPrReady(["999999"], github)).toEqual({
        code: 2,
        printed: "There is no PR #999999.",
      });
    });

    it("passes on gh's own first line when anything else fails", async () => {
      const github = gh(
        ghFailed("error connecting to api.github.com\ncheck your internet connection\n"),
      );

      expect(await ranPrReady(["329"], github)).toEqual({
        code: 4,
        printed: "Couldn't read GitHub: error connecting to api.github.com",
      });
    });
  });
});
