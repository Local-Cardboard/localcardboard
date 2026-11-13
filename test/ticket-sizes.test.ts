import { describe, expect, it } from "vitest";
import { runTicketSizes, type MergedPr, type SizeReader } from "@/tools/ticket-sizes";
import { mapAtMost } from "@/tools/pr-check/github-async";

// ticket:sizes (src/tools/ticket-sizes.ts) through its run function, with a
// stand-in for GitHub.
type Pr = MergedPr & {
  firstCommit: number;
  files: { path: string; additions: number }[];
};

function standIn(prs: Pr[], tickets: Record<number, string> = {}): SizeReader {
  return {
    async mergedPullRequests() {
      return prs.map(({ number, milestone, body }) => ({ number, milestone, body }));
    },
    async firstCommitAdditions(pr) {
      return prs.find((p) => p.number === pr)!.firstCommit;
    },
    async fileAdditions(pr) {
      return prs.find((p) => p.number === pr)!.files;
    },
    async issueBody(issue) {
      return tickets[issue] ?? null;
    },
  };
}

async function ran(args: string[], github: SizeReader, env: Record<string, string> = {}) {
  const lines: string[] = [];
  const code = await runTicketSizes(args, { github, env, print: (line) => lines.push(line) });
  return { code, lines };
}

const HEADER = "| Ticket | PR | Estimate | First commit | Source | Tests | Docs | All |";

// PR #335 as it merged for ticket #316 (M13), files cut down to one of each kind.
const pr335: Pr = {
  number: 335,
  milestone: "M13: Tighten the agent workflow",
  body: "Closes #316\n\nWhat it does.",
  firstCommit: 519,
  files: [
    { path: "src/tools/pr-ready.ts", additions: 75 },
    { path: "package.json", additions: 1 },
    { path: "test/pr-ready.test.ts", additions: 193 },
    { path: "src/tools/pr-check/ci.test.ts", additions: 20 },
    { path: "docs/agents/pull-requests.md", additions: 12 },
  ],
};

describe("ticket:sizes", () => {
  it("prints a merged PR's ticket, first commit, and source, tests and docs at merge", async () => {
    const { code, lines } = await ran([], standIn([pr335]));

    expect(lines).toEqual([
      HEADER,
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      "| #316 | #335 |  | 519 | 76 | 213 | 12 | 301 |",
    ]);
    expect(code).toBe(0);
  });

  it("takes the estimate from the closed ticket's Estimate: line, and leaves it blank without one", async () => {
    const pr338: Pr = { ...pr335, number: 338, body: "Closes #317", files: [] };
    const pr339: Pr = { ...pr335, number: 339, body: "No closing line.", files: [] };
    const tickets = {
      316: "## Size\n\n- Estimate: 110 source / about 260 with tests. Beside: the hook (#289).\n",
      317: "## Size\n\nNo estimate here.\n",
    };

    const { lines } = await ran([], standIn([pr339, pr338, pr335], tickets));

    expect(lines.slice(2)).toEqual([
      "| #316 | #335 | 110 source / about 260 with tests | 519 | 76 | 213 | 12 | 301 |",
      "| #317 | #338 |  | 519 | 0 | 0 | 0 | 0 |",
      "|  | #339 |  | 519 | 0 | 0 | 0 | 0 |",
    ]);
  });

  // #376: #353's own row printed the prose after a mid-sentence "Estimate:".
  it("reads the estimate from the line that starts with Estimate:, not from a sentence", async () => {
    const pr338: Pr = { ...pr335, number: 338, body: "Closes #317", files: [] };
    const tickets = {
      316: 'Prints the "Estimate:" line of the ticket it closes.\n\n- Estimate: 100 source / about 300 with tests.\n',
      317: 'Prints the "Estimate:" line of the ticket it closes, and nothing else.\n',
    };

    const { lines } = await ran([], standIn([pr338, pr335], tickets));

    expect(lines.slice(2).map((line) => line.split(" | ")[2])).toEqual([
      "100 source / about 300 with tests",
      "",
    ]);
  });

  it("limits the rows to the milestone --milestone names, however npm passes it", async () => {
    const pr293: Pr = { ...pr335, number: 293, milestone: "M12: Agent tools", files: [] };
    const pr308: Pr = { ...pr335, number: 308, milestone: null, files: [] };
    const github = standIn([pr293, pr308, pr335]);
    const m13 = "M13: Tighten the agent workflow";

    // After npm's `--`, as npm passes it when it took the flag as its own, and as
    // `--milestone=<title>`, which npm takes whole.
    for (const { lines } of [
      await ran(["--milestone", m13], github),
      await ran([m13], github, { npm_config_milestone: "true" }),
      await ran([], github, { npm_config_milestone: m13 }),
    ])
      expect(lines.slice(2).map((line) => line.split(" | ")[1])).toEqual(["#335"]);

    expect((await ran(["M13"], github)).code).toBe(2);
    expect((await ran(["stray"], github, { npm_config_milestone: m13 })).code).toBe(2);
    expect((await ran(["--milestone", "M99"], github)).lines).toEqual(["No merged PR in M99."]);
  });
});

describe("mapAtMost", () => {
  it("starts no new item after one fails, and throws the first error", async () => {
    // #377 fix round: ticket:sizes stopped reading PRs once it had reported a failure.
    const started: number[] = [];
    const work = async (item: number) => {
      started.push(item);
      await new Promise((done) => setTimeout(done, item === 1 ? 1 : 5));
      if (item === 1) throw new Error("first");
      return item; // item 2 is still running when 1 fails, and finishes after
    };

    await expect(mapAtMost([1, 2, 3, 4, 5], 2, work)).rejects.toThrow("first");
    await new Promise((done) => setTimeout(done, 20));
    expect(started).toEqual([1, 2]);
  });
});
