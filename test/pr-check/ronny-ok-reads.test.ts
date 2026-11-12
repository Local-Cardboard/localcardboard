import { describe, expect, it } from "vitest";
import { questions } from "@/tools/pr-check/conditions/questions";
import { ronnyOk } from "@/tools/pr-check/conditions/ronny-ok";
import { githubReader } from "@/tools/pr-check/github";
import { LAST_COMMIT, ranPrReady } from "./stand-in";

// The reads #318 added to github.ts (labels, openPullRequests), each a plain
// `gh api` GET, through pr:ready with the two conditions that use them.
const REPO = "repos/{owner}/{repo}";
const PR = { head: { sha: LAST_COMMIT }, state: "open", merged: false };
const conditions = [ronnyOk, questions];

/** A gh that answers these paths and fails on any other, noting every call. */
function gh(answers: Record<string, unknown>) {
  const calls: string[][] = [];
  const github = githubReader((args) => {
    calls.push(args);
    // #361: pr:ready reads the comments for Sol's reads; none unless a test gives some.
    const none = /\/issues\/\d+\/comments\?/.test(args[1]!) ? [] : undefined;
    const answer = answers[args[1]!] ?? none;
    if (answer === undefined) throw new Error(`no answer for gh ${args.join(" ")}`);
    return JSON.stringify(answer);
  });
  return { github, calls };
}

const open = (number: number, body: string | null, login = "lcb-claude[bot]") => ({
  number,
  user: { login },
  body,
});

describe("pr:ready, reading labels and open PRs through gh", () => {
  it("reads the labels and every page of open PRs, a question on page 2 included", async () => {
    const filler = Array.from({ length: 100 }, (_, i) => open(1000 + i, null));
    const { github, calls } = gh({
      [`${REPO}/pulls/340`]: PR,
      [`${REPO}/issues/340/labels?per_page=100&page=1`]: [{ name: "ronny-ok" }],
      [`${REPO}/pulls?state=open&per_page=100&page=1`]: filler,
      [`${REPO}/pulls?state=open&per_page=100&page=2`]: [
        open(337, "## Your decision, Ronny\n\nKeep it?"),
        { number: 338, user: null, body: "## Your decision, Ronny" },
      ],
    });

    const { printed } = await ranPrReady(["340"], github, { conditions });

    expect(printed).toBe(
      "#340 at 43d59a8 waits for:\n" + '- Ronny\'s answer under "Your decision, Ronny" in #337',
    );
    for (const args of calls) expect(args).toEqual(["api", args[1]]);
  });

  it("waits for the ok when GitHub lists the needs-ok label", async () => {
    const { github } = gh({
      [`${REPO}/pulls/340`]: PR,
      [`${REPO}/issues/340/labels?per_page=100&page=1`]: [{ name: "build" }, { name: "needs-ok" }],
      [`${REPO}/pulls/340/files?per_page=100&page=1`]: [{ filename: "src/lib/http-client.ts" }],
      [`${REPO}/pulls?state=open&per_page=100&page=1`]: [],
    });

    expect((await ranPrReady(["340"], github, { conditions })).printed).toBe(
      "#340 at 43d59a8 waits for:\n- Ronny's ok (the ronny-ok label): it is labelled needs-ok",
    );
  });
});
