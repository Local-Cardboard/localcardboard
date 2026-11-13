import { describe, expect, it } from "vitest";
import type { Gh } from "@/tools/pr-check/github";
import { githubPoster, runPrReply } from "@/tools/pr-reply";

// pr:reply (src/tools/pr-reply.ts) through its run function, with a stand-in for
// gh: it records each run, fails a run whose last argument (a post's `body=<text>`,
// a read's path) `fails` names as many times as it gives, and answers a read of a
// comment `threads` names with that thread's first comment as `in_reply_to_id`.
function standIn(fails: Record<string, number> = {}, threads: Record<number, number> = {}) {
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
    const read = /comments\/(\d+)$/.exec(body);
    const first = read && threads[Number(read[1])];
    return JSON.stringify(first ? { in_reply_to_id: first } : {});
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

const readArgs = (id: number) => ["api", `repos/{owner}/{repo}/pulls/comments/${id}`];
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

    expect(runs).toEqual([readArgs(4556107848), replyArgs, commentArgs]);
    expect(lines).toEqual([
      "posted: reply to 4556107848",
      "posted: PR comment (entry 2)",
      "Posted 2 of 2.",
    ]);
    expect(code).toBe(0);

    for (const [args, file] of [
      [["346"], replies],
      [["0", "replies.json"], replies],
      [["12345678901234567890", "replies.json"], replies],
      [["346", "replies.json", "extra"], replies],
      [["346", "replies.json"], "not json"],
      [["346", "replies.json"], JSON.stringify([["4556107848", "a string id"]])],
      [["346", "replies.json"], JSON.stringify([[4556107848, ""]])],
    ] as const) {
      const nothing = standIn();
      const wrong = await ran([...args], file, nothing.run);
      expect(wrong.lines.at(-1)).toMatch(/^Usage: npm run pr:reply /);
      expect(nothing.runs).toEqual([]);
      expect(wrong.code).toBe(2);
    }
    const unreadLines: string[] = [];
    const unread = await runPrReply(["346", "gone.json"], {
      github: githubPoster(standIn().run),
      readFile: () => {
        throw new Error("ENOENT: no such file or directory, open 'gone.json'");
      },
      print: (line) => unreadLines.push(line),
    });
    expect(unreadLines[0]).toBe(
      "Couldn't read gone.json: ENOENT: no such file or directory, open 'gone.json'",
    );
    expect(unread).toBe(2);
  });

  // #375: one reader of a PR number for the four PR tools.
  it("takes the PR as #346 too", async () => {
    const { run, runs } = standIn();

    const { code, lines } = await ran(["#346", "replies.json"], replies, run);

    expect(runs).toEqual([readArgs(4556107848), replyArgs, commentArgs]);
    expect(lines.at(-1)).toBe("Posted 2 of 2.");
    expect(code).toBe(0);
  });

  it("tries a post that fails once again, and counts it as posted", async () => {
    const { run, runs } = standIn({ "body=Fixed in 1a2b3c4.": 1 });

    const { code, lines } = await ran(["346", "replies.json"], replies, run);

    expect(runs).toEqual([
      ...[readArgs(4556107848), replyArgs],
      readArgs(4556107848),
      replyArgs,
      commentArgs,
    ]);
    expect(lines).toEqual([
      "posted: reply to 4556107848 (on the second try; the first: HTTP 502: Bad Gateway (https://api.github.com/...))",
      "posted: PR comment (entry 2)",
      "Posted 2 of 2.",
    ]);
    expect(code).toBe(0);
  });

  it("reports a post that fails twice by its id, still posts the rest, and exits non-zero", async () => {
    const three = JSON.stringify([
      [4556107848, "Fixed in 1a2b3c4."],
      ["pr", "Both findings answered."],
      [4556107999, "Turned down: the file is generated."],
    ]);
    const { run, runs } = standIn({
      "body=Fixed in 1a2b3c4.": 2,
      "body=Both findings answered.": 2,
    });

    const { code, lines } = await ran(["346", "replies.json"], three, run);

    expect(runs).toHaveLength(8);
    expect(runs.at(-1)?.[3]).toBe("repos/{owner}/{repo}/pulls/346/comments/4556107999/replies");
    expect(lines).toEqual([
      "not posted: reply to 4556107848 (twice: HTTP 502: Bad Gateway (https://api.github.com/...))",
      "not posted: PR comment (entry 2) (twice: HTTP 502: Bad Gateway (https://api.github.com/...))",
      "posted: reply to 4556107999",
      "Posted 1 of 3. Not posted: reply to 4556107848, PR comment (entry 2).",
    ]);
    expect(code).toBe(1);
  });

  it("posts a reply to a reply in its thread's first comment, labelled by the file's id", async () => {
    const toReply = JSON.stringify([
      [4556157218, "Agreed, fixed in 5d6e7f8."],
      [4556157300, "Fixed too."],
    ]);
    const { run, runs } = standIn(
      { "repos/{owner}/{repo}/pulls/comments/4556157300": 2 },
      { 4556157218: 4556124151 },
    );

    const { code, lines } = await ran(["346", "replies.json"], toReply, run);

    expect(runs.slice(0, 2)).toEqual([
      readArgs(4556157218),
      [
        ...["api", "--method", "POST"],
        "repos/{owner}/{repo}/pulls/346/comments/4556124151/replies",
        ...["-f", "body=Agreed, fixed in 5d6e7f8."],
      ],
    ]);
    expect(runs.slice(2)).toEqual([readArgs(4556157300), readArgs(4556157300)]);
    expect(lines).toEqual([
      "posted: reply to 4556157218",
      "not posted: reply to 4556157300 (twice: HTTP 502: Bad Gateway (https://api.github.com/...))",
      "Posted 1 of 2. Not posted: reply to 4556157300.",
    ]);
    expect(code).toBe(1);
  });
});
