import { describe, expect, it } from "vitest";
import { findingsAnswered } from "@/tools/pr-check/conditions/findings-answered";
import { GithubError, githubReader } from "@/tools/pr-check/github";
import type { Condition, PrReader } from "@/tools/pr-check/types";
import { LAST_COMMIT, WORDING, ranPrReady, standIn } from "./pr-check/stand-in";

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
    expect(code).toBe(0);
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

    const conditions = [waitsFor("met", [])];

    expect((await ranPrReady(["#329"], github, { conditions })).printed).toBe(
      "#329 at 43d59a8: ready",
    );
    for (const args of [[], ["main"], ["329", "330"]]) {
      const { code, printed } = await ranPrReady(args, github, { conditions });
      expect(printed).toBe("Usage: npm run pr:ready <PR number>");
      expect(code).toBe(2);
    }
  });

  // #375: one reader of a PR number for the four PR tools.
  it("refuses 0 and a number too long to hold exactly without asking GitHub", async () => {
    for (const arg of ["0", "12345678901234567890"]) {
      const github = standIn({ checkRuns: passed });
      const { code, printed } = await ranPrReady([arg], github);
      expect(printed).toBe("Usage: npm run pr:ready <PR number>");
      expect(github.asked).toEqual([]);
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
        // #319: no stray closing words.
        title: "pr:ready reads GitHub",
        body: "Closes #316",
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
      // Outside reviewers (#331): both read an earlier commit; one finding, answered.
      "repos/{owner}/{repo}/pulls/329/commits?per_page=100&page=1": [
        { sha: EARLIER, commit: { message: "Earlier (#316)" }, parents: [{}] },
        { sha: LAST_COMMIT, commit: { message: "Last (#316)\n\nBody." }, parents: [{}] },
      ],
      [`repos/{owner}/{repo}/commits/${EARLIER}/check-runs?per_page=100`]: {
        check_runs: [
          {
            name: "CodeRabbit",
            app: { slug: "coderabbitai" },
            status: "completed",
            conclusion: "success",
            started_at: "2026-11-12T17:10:00Z",
            output: { title: "Finished" },
          },
        ],
      },
      "repos/{owner}/{repo}/pulls/329/comments?per_page=100&page=1": [
        ghComment(2, "coderabbitai[bot]", null),
        ghComment(3, "lcb-claude[bot]", 2, { created_at: "2026-11-12T17:30:00Z" }),
      ],
      // #317: a ticket PR with a review of ours of its last commit, not behind main.
      "repos/{owner}/{repo}/pulls/329/files?per_page=100&page=1": [
        { filename: "src/tools/pr-ready.ts" },
      ],
      "repos/{owner}/{repo}/issues/329/comments?per_page=100&page=1": [
        ghComment(1, "greptile-apps[bot]", null, {
          body: `<!-- greptile_summary -->\n<sub>Reviews (1) · Last reviewed commit: ["Earlier"](https://github.com/local-cardboard/localcardboard/commit/${EARLIER})</sub>`,
        }),
        ghComment(4, "lcb-claude[bot]", null, { body: `Our review: Sol read ${LAST_COMMIT}` }),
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

    // Outside reviewers (#331).
    it("reads a PR's review comments past the first page of 100", async () => {
      const ours = Array.from({ length: 100 }, (_, i) => ghComment(i + 1, "lcb-claude[bot]", null));
      const github = githubReader(([, path]) => {
        if (path === "repos/{owner}/{repo}/pulls/329/comments?per_page=100&page=1")
          return JSON.stringify(ours);
        if (path === "repos/{owner}/{repo}/pulls/329/comments?per_page=100&page=2")
          return JSON.stringify([ghComment(500, "coderabbitai[bot]", null)]);
        throw new Error(`no answer for ${path}`);
      });

      const { printed } = await ranPrReady(["329"], standInWith(github), {
        conditions: [findingsAnswered],
      });

      expect(printed).toBe(
        "#329 at 43d59a8 waits for:\n- a reply from us to CodeRabbit's comment " +
          "https://github.com/Local-Cardboard/localcardboard/pull/329#discussion_r500",
      );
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

// Outside reviewers (#331).
/** The stand-in's PR, with its review comments read through this reader. */
function standInWith(github: PrReader): PrReader {
  return { ...standIn(), reviewComments: (pr) => github.reviewComments(pr) };
}

const EARLIER = "b53a5746a35818b993b029140a43087f96476611";

/** A comment as GitHub's REST API gives it. */
function ghComment(
  id: number,
  login: string,
  inReplyTo: number | null,
  more: Record<string, unknown> = {},
) {
  return {
    id,
    user: { login },
    body: "",
    created_at: "2026-11-12T17:20:00Z",
    html_url: `https://github.com/Local-Cardboard/localcardboard/pull/329#discussion_r${id}`,
    ...(inReplyTo !== null && { in_reply_to_id: inReplyTo }),
    ...more,
  };
}

// #377 (B3): the size line after the verdict.
describe("pr:ready's size line", () => {
  const met = [waitsFor("met", [])];
  // PR #335's files at merge, cut down to one of each kind, as test/ticket-sizes.test.ts has them.
  const files = [
    { path: "src/tools/pr-ready.ts", additions: 75 },
    { path: "package.json", additions: 1 },
    { path: "test/pr-ready.test.ts", additions: 193 },
    { path: "src/tools/pr-check/ci.test.ts", additions: 20 },
    { path: "docs/agents/pull-requests.md", additions: 12 },
  ];
  const tickets = {
    377: 'Prints the "Estimate:" line.\n\n- Estimate: 450 source / about 1,250 with tests. Part A 120 / 370.\n',
  };
  const added = "Added: 76 source, 213 tests, 12 docs, 301 in all";

  it("prints the PR's added lines beside the estimate of the ticket it closes", async () => {
    const wording = { ...WORDING, body: "Closes #377\nCloses #376\n\n## Summary" };
    const github = standIn({ checkRuns: passed, wording, files, tickets });

    const { code, printed } = await ranPrReady(["329"], github, { conditions: met });

    expect(printed).toBe(
      `#329 at 43d59a8: ready\n${added}; #377's estimate: 450 source / about 1,250 with tests`,
    );
    expect(code).toBe(0);
  });

  it("prints the numbers alone for a PR that closes no ticket", async () => {
    const wording = { ...WORDING, body: "## Summary\n\nNo ticket." };
    const github = standIn({ checkRuns: passed, wording, files, tickets });

    const { printed } = await ranPrReady(["329"], github, { conditions: met });

    expect(printed).toBe(`#329 at 43d59a8: ready\n${added}`);

    // #377 fix round: #0 and a number too long to hold exactly name no ticket.
    const odd = { 0: "- Estimate: 5", 1e20: "- Estimate: 6" };
    for (const body of ["Closes #0", "Closes #99999999999999999999"]) {
      const named = standIn({
        checkRuns: passed,
        wording: { ...WORDING, body },
        files,
        tickets: odd,
      });
      const ran = await ranPrReady(["329"], named, { conditions: met });
      expect(ran.printed).toBe(`#329 at 43d59a8: ready\n${added}`);
    }
  });

  it("prints the verdict without the line when a read of it fails", async () => {
    const github: PrReader = {
      ...standIn({ checkRuns: passed, files, tickets }),
      async issueBody() {
        throw new GithubError("gh: HTTP 502 Bad Gateway", false);
      },
    };

    const { code, printed } = await ranPrReady(["329"], github, { conditions: met });

    expect(printed).toBe("#329 at 43d59a8: ready");
    expect(code).toBe(0);
  });
});
