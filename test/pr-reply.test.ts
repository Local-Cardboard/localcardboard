import { describe, expect, it } from "vitest";
import type { Gh } from "@/tools/pr-check/github";
import { githubPoster, runPrReply } from "@/tools/pr-reply";

// pr:reply (src/tools/pr-reply.ts) through its run function, with a stand-in for
// gh: it records each run, and fails a post of `-f body=<text>` as many times as
// `fails` gives for that `body=<text>`.
function standIn(fails: Record<string, number> = {}) {
  const runs: string[][] = [];
  const left = { ...fails };
  const run: Gh = (args) => {
    runs.push(args);
    const body = args.at(-1) ?? "";
    if ((left[body] ?? 0) > 0) {
      left[body] = (left[body] ?? 0) - 1;
      throw Object.assign(new Error("gh failed"), {
        stderr: "HTTP 502: Bad Gateway (https://api.github.com/...)\n",
      });
    }
    return "{}";
  };
  return { run, runs };
}

async function ran(args: string[], file: string, run: Gh) {
  const lines: string[] = [];
  const code = await runPrReply(args, {
    github: githubPoster(run),
    readFile: () => file,
    print: (line) => lines.push(line),
  });
  return { code, lines };
}

const replies = JSON.stringify([
  [4556107848, "Fixed in 1a2b3c4."],
  ["pr", "Both findings answered."],
]);

const replyArgs = [
  ...["api", "--method", "POST"],
  "repos/{owner}/{repo}/pulls/346/comments/4556107848/replies",
  ...["-f", "body=Fixed in 1a2b3c4."],
];
const commentArgs = [
  ...["api", "--method", "POST", "repos/{owner}/{repo}/issues/346/comments"],
  ...["-f", "body=Both findings answered."],
];

describe("pr:reply", () => {
  it("posts a thread reply in its thread and a PR comment on the PR", async () => {
    const { run, runs } = standIn();

    const { code, lines } = await ran(["346", "replies.json"], replies, run);

    expect(runs).toEqual([replyArgs, commentArgs]);
    expect(lines).toEqual([
      "posted: reply to 4556107848",
      "posted: PR comment (entry 2)",
      "Posted 2 of 2.",
    ]);
    expect(code).toBe(0);

    for (const [args, file] of [
      [["346"], replies],
      [["#346", "replies.json"], replies],
      [["346", "replies.json", "extra"], replies],
      [["346", "replies.json"], "not json"],
      [["346", "replies.json"], JSON.stringify([["4556107848", "a string id"]])],
      [["346", "replies.json"], JSON.stringify([[4556107848, ""]])],
    ] as const) {
      const wrong = await ran([...args], file, standIn().run);
      expect(wrong.code).toBe(2);
    }
  });

  it("tries a post that fails once again, and counts it as posted", async () => {
    const { run, runs } = standIn({ "body=Fixed in 1a2b3c4.": 1 });

    const { code, lines } = await ran(["346", "replies.json"], replies, run);

    expect(runs).toEqual([replyArgs, replyArgs, commentArgs]);
    expect(lines).toEqual([
      "posted: reply to 4556107848 (on the second try; the first: HTTP 502: Bad Gateway (https://api.github.com/...))",
      "posted: PR comment (entry 2)",
      "Posted 2 of 2.",
    ]);
    expect(code).toBe(0);
  });
});
