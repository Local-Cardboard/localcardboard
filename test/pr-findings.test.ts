import { describe, expect, it } from "vitest";
import {
  runPrFindings,
  type ConversationComment,
  type FindingsReader,
  type Review,
  type ThreadComment,
} from "@/tools/pr-findings";

// pr:findings (src/tools/pr-findings.ts) through its run function, with a
// stand-in for GitHub.
function standIn(
  comments: ThreadComment[],
  reviews: Review[] = [],
  conversation: ConversationComment[] = [], // #377 (A3)
): FindingsReader {
  return {
    async threadComments() {
      return comments;
    },
    async reviews() {
      return reviews;
    },
    async conversationComments() {
      return conversation;
    },
  };
}

async function ran(args: string[], github: FindingsReader, env: Record<string, string> = {}) {
  const lines: string[] = [];
  const code = await runPrFindings(args, { github, env, print: (line) => lines.push(line) });
  return { code, lines };
}

// A finding on PR #346 and a reply to it, cut down.
const finding: ThreadComment = {
  id: 4556107848,
  author: "greptile-apps[bot]",
  path: "src/tools/pr-check/tidy.ts",
  line: 87,
  inReplyTo: null,
  createdAt: "2026-11-12T20:44:24Z",
  body: "P1: the branch is removed\nbefore the worktree.",
};
const reply: ThreadComment = {
  id: 4556190001,
  author: "lcb-claude[bot]",
  path: "src/tools/pr-check/tidy.ts",
  line: 87,
  inReplyTo: 4556107848,
  createdAt: "2026-11-12T21:02:10Z",
  body: "Fixed in 1a2b3c4.",
};

describe("pr:findings", () => {
  it("prints a thread comment with its id, author, file, line and body, and a reply with the id it answers", async () => {
    const { code, lines } = await ran(["346"], standIn([reply, finding]));

    expect(lines).toEqual([
      "comment 4556107848 by greptile-apps[bot] on src/tools/pr-check/tidy.ts:87 at 2026-11-12T20:44:24Z",
      "  P1: the branch is removed",
      "  before the worktree.",
      "",
      "comment 4556190001 by lcb-claude[bot] on src/tools/pr-check/tidy.ts:87, reply to 4556107848, at 2026-11-12T21:02:10Z",
      "  Fixed in 1a2b3c4.",
      "",
    ]);
    expect(code).toBe(0);
  });

  it("prints a finding written in a review's body, and leaves out a review with none", async () => {
    const reviews: Review[] = [
      {
        id: 5881752763,
        author: "coderabbitai[bot]",
        state: "COMMENTED",
        submittedAt: "2026-11-12T20:46:03Z",
        body: "Outside the diff: tidy.ts never checks the exit code.",
      },
      {
        id: 5881732108,
        author: "greptile-apps[bot]",
        state: "COMMENTED",
        submittedAt: "2026-11-12T20:44:25Z",
        body: "",
      },
    ];

    const { lines } = await ran(["346"], standIn([finding], reviews));

    expect(lines.slice(4)).toEqual([
      "review 5881752763 by coderabbitai[bot] (COMMENTED) at 2026-11-12T20:46:03Z",
      "  Outside the diff: tidy.ts never checks the exit code.",
      "",
    ]);
  });

  it("prints only what was posted after --since, however npm passes it", async () => {
    const github = standIn([reply, finding]);
    const since = "2026-11-12T21:00:00Z";

    // After npm's `--`; as npm passes it when it took the flag as its own; and as
    // `--since=<time>`, which npm takes whole.
    for (const { code, lines } of [
      await ran(["346", "--since", since], github),
      await ran(["346", since], github, { npm_config_since: "true" }),
      await ran(["346"], github, { npm_config_since: since }),
    ]) {
      expect(lines[0]).toMatch(/^comment 4556190001 /);
      expect(lines.filter((line) => /^\S/.test(line))).toHaveLength(1);
      expect(code).toBe(0);
    }

    expect((await ran(["346", "--since", "yesterday"], github)).code).toBe(2);
    expect((await ran(["346", "--since"], github)).code).toBe(2);
    expect((await ran(["346", since], github)).code).toBe(2);
  });

  // #375: one reader of a PR number for the four PR tools.
  it("takes 346 or #346, and refuses 0 and a number too long to hold exactly without asking GitHub", async () => {
    for (const arg of ["346", "#346"]) {
      const { code, lines } = await ran([arg], standIn([finding]));
      expect(lines[0]).toMatch(/^comment 4556107848 /);
      expect(code).toBe(0);
    }
    for (const arg of ["0", "12345678901234567890"]) {
      const asked: string[] = [];
      const github: FindingsReader = {
        async threadComments(pr) {
          asked.push(`threadComments ${pr}`);
          return [];
        },
        async reviews(pr) {
          asked.push(`reviews ${pr}`);
          return [];
        },
        async conversationComments(pr) {
          asked.push(`conversationComments ${pr}`);
          return [];
        },
      };
      const { code, lines } = await ran([arg], github);
      expect(lines).toEqual(["Usage: npm run pr:findings <PR number> [--since <ISO time>]"]);
      expect(asked).toEqual([]);
      expect(code).toBe(2);
    }
  });

  // #377 (A3): the PR's conversation comments, a reviewer's summary among them.
  describe("conversation comments", () => {
    const summary: ConversationComment = {
      id: 3530112233,
      author: "coderabbitai[bot]",
      createdAt: "2026-11-12T20:50:00Z",
      body: "Walkthrough\nOne finding.",
    };
    const early: ConversationComment = {
      id: 3530100001,
      author: "greptile-apps[bot]",
      createdAt: "2026-11-12T20:40:00Z",
      body: "Greptile summary",
    };

    it("prints them in time order with the line comments, each marked as one", async () => {
      const { code, lines } = await ran(["346"], standIn([reply, finding], [], [summary, early]));

      expect(lines.filter((line) => /^\S/.test(line))).toEqual([
        "conversation comment 3530100001 by greptile-apps[bot] at 2026-11-12T20:40:00Z",
        "comment 4556107848 by greptile-apps[bot] on src/tools/pr-check/tidy.ts:87 at 2026-11-12T20:44:24Z",
        "conversation comment 3530112233 by coderabbitai[bot] at 2026-11-12T20:50:00Z",
        "comment 4556190001 by lcb-claude[bot] on src/tools/pr-check/tidy.ts:87, reply to 4556107848, at 2026-11-12T21:02:10Z",
      ]);
      expect(lines.slice(8, 11)).toEqual(["  Walkthrough", "  One finding.", ""]);
      expect(code).toBe(0);
    });

    it("leaves out one posted before --since", async () => {
      const github = standIn([finding], [], [early, summary]);

      const { code, lines } = await ran(["346", "--since", "2026-11-12T20:45:00Z"], github);

      expect(lines.filter((line) => /^\S/.test(line))).toEqual([
        "conversation comment 3530112233 by coderabbitai[bot] at 2026-11-12T20:50:00Z",
      ]);
      expect(code).toBe(0);
    });
  });
});
