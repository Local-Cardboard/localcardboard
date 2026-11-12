import { describe, expect, it } from "vitest";
import { conditionsWithout } from "@/tools/pr-check/conditions";
import { recheckAsked } from "@/tools/pr-check/conditions/recheck-asked";
import { githubReader } from "@/tools/pr-check/github";
import { greptile } from "@/tools/pr-check/reviewers";
import type { CheckRun, PrComment } from "@/tools/pr-check/types";
import { COMMITTED_AT, LAST_COMMIT, prComment, ranPrReady, standIn, type Facts } from "./stand-in";

// #348: a re-check asked for and not yet read holds the merge
// (src/tools/pr-check/conditions/recheck-asked.ts), through pr:ready's run function.
const EARLIER = "b53a5746a35818b993b029140a43087f96476611";
const AFTER_PUSH = "2026-11-12T17:16:30Z"; // COMMITTED_AT is 17:13:40
const BEFORE_PUSH = "2026-11-12T17:02:05Z";
const URL = "https://github.com/Local-Cardboard/localcardboard/pull/329#issuecomment-7";

const run = (facts: Facts, conditions = [recheckAsked]) =>
  ranPrReady(["329"], standIn({ commits: [EARLIER, LAST_COMMIT], ...facts }), { conditions });

/** Our comment asking for a review, posted at that time. */
const ask = (body: string, createdAt: string, fields: Partial<PrComment> = {}) =>
  prComment("lcb-claude[bot]", body, { createdAt, url: URL, ...fields });

/** Both reviewers have read the earlier commit, and only that one. */
const readEarlier: Facts = {
  checkRunsOn: { [EARLIER]: [coderabbit()] },
  comments: [greptileSummary(EARLIER)],
};

describe("pr:ready, a re-check asked for and not yet read", () => {
  it("waits for a re-check asked for after the last push, naming the reviewer and when", async () => {
    const { code, printed } = await run({
      ...readEarlier,
      comments: [greptileSummary(EARLIER), ask("@greptileai review", AFTER_PUSH)],
    });

    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        `- Greptile to read 43d59a8: a re-check asked for at ${AFTER_PUSH} (${URL})`,
    );
    expect(code).toBe(0);
  });

  it("waits for each reviewer asked, CodeRabbit too", async () => {
    const { printed } = await run({
      ...readEarlier,
      comments: [
        greptileSummary(EARLIER),
        ask("@greptileai review", AFTER_PUSH),
        ask("@coderabbitai review\n", AFTER_PUSH),
      ],
    });

    expect(printed).toContain("- Greptile to read 43d59a8");
    expect(printed).toContain(
      `- CodeRabbit to read 43d59a8: a re-check asked for at ${AFTER_PUSH}`,
    );
  });

  it("still waits when the commit's own date is later than the request but its push is earlier", async () => {
    // A clock ahead on the machine that made the commit: GitHub's push time decides.
    const { code, printed } = await run({
      ...readEarlier,
      comments: [greptileSummary(EARLIER), ask("@greptileai review", AFTER_PUSH)],
      committedAt: new Date("2026-11-12T17:20:00Z"),
      pushedAt: new Date("2026-11-12T17:14:00Z"),
    });

    expect(printed).toContain("- Greptile to read 43d59a8");
    expect(code).toBe(0);
  });

  it("still waits for a request made between the push and GitHub's first check, with a clock ahead", async () => {
    const { code, printed } = await run({
      ...readEarlier,
      comments: [greptileSummary(EARLIER), ask("@greptileai review", "2026-11-12T17:14:01Z")],
      committedAt: new Date("2026-11-12T17:20:00Z"),
      pushedAt: new Date("2026-11-12T17:14:09Z"),
    });

    expect(printed).toContain("- Greptile to read 43d59a8");
    expect(code).toBe(0);
  });

  it("still waits when the clock is only seconds ahead of a request made right after the push", async () => {
    const { code, printed } = await run({
      ...readEarlier,
      comments: [greptileSummary(EARLIER), ask("@greptileai review", "2026-11-12T17:14:01Z")],
      committedAt: new Date("2026-11-12T17:14:05Z"),
      pushedAt: new Date("2026-11-12T17:14:09Z"),
    });

    expect(printed).toContain("- Greptile to read 43d59a8");
    expect(code).toBe(0);
  });

  it("is ready once the reviewer has read the last commit", async () => {
    const { printed } = await run({
      checkRuns: [coderabbit()],
      comments: [
        ask("@greptileai review", AFTER_PUSH),
        ask("@coderabbitai review", AFTER_PUSH),
        greptileSummary(LAST_COMMIT),
      ],
    });

    expect(printed).toBe("#329 at 43d59a8: ready");
  });

  it("doesn't count a request made before the last push (fix round 2)", async () => {
    const { printed } = await run({
      ...readEarlier,
      comments: [
        greptileSummary(EARLIER),
        ask("@greptileai review", BEFORE_PUSH),
        ask("@coderabbitai review", BEFORE_PUSH),
      ],
    });

    expect(printed).toBe("#329 at 43d59a8: ready");
  });

  it("goes by the newest request: an older one after the push still counts", async () => {
    const { printed } = await run({
      ...readEarlier,
      comments: [
        greptileSummary(EARLIER),
        ask("@greptileai review", AFTER_PUSH),
        ask("@greptileai review", "2026-11-12T17:18:00Z"),
      ],
    });

    expect(printed).toContain("a re-check asked for at 2026-11-12T17:18:00Z");
  });

  it("waits for no re-check when none was asked for", async () => {
    expect((await run(readEarlier)).printed).toBe("#329 at 43d59a8: ready");
  });

  it("counts only a whole comment of ours that is the request", async () => {
    const { printed } = await run({
      ...readEarlier,
      comments: [
        greptileSummary(EARLIER),
        ask("@greptileai review the tests too", AFTER_PUSH),
        ask("Fixed in 43d59a8. @coderabbitai review", AFTER_PUSH),
        ask("@greptileai review", AFTER_PUSH, { author: "rhuddleston" }),
      ],
    });

    expect(printed).toBe("#329 at 43d59a8: ready");
  });

  it("counts every request when GitHub gives the commit no date and no push time", async () => {
    const { printed } = await run({
      ...readEarlier,
      committedAt: null,
      pushedAt: null,
      comments: [greptileSummary(EARLIER), ask("@greptileai review", BEFORE_PUSH)],
    });

    expect(printed).toContain("- Greptile to read 43d59a8");
  });

  it("drops the wait for a reviewer that is out, not for the other", async () => {
    const recheckOnly = conditionsWithout([greptile]).filter(
      (c) => c.name === "re-checks asked for",
    );

    const { printed } = await run(
      {
        ...readEarlier,
        comments: [
          greptileSummary(EARLIER),
          ask("@greptileai review", AFTER_PUSH),
          ask("@coderabbitai review", AFTER_PUSH),
        ],
      },
      recheckOnly,
    );

    expect(recheckOnly).toHaveLength(1);
    expect(printed).toBe(
      "#329 at 43d59a8 waits for:\n" +
        `- CodeRabbit to read 43d59a8: a re-check asked for at ${AFTER_PUSH} (${URL})`,
    );
  });

  it("reads the commit's committer date through gh", async () => {
    const REPO = "repos/{owner}/{repo}";
    const answers: Record<string, unknown> = {
      [`${REPO}/commits/${LAST_COMMIT}`]: {
        commit: { committer: { date: COMMITTED_AT.toISOString() } },
      },
    };
    const calls: string[][] = [];
    const github = githubReader((args) => {
      calls.push(args);
      return JSON.stringify(answers[args[1]!]);
    });

    expect(await github.committedAt(LAST_COMMIT)).toEqual(COMMITTED_AT);
    expect(calls).toEqual([["api", `${REPO}/commits/${LAST_COMMIT}`]]);
  });
});

/** Greptile's summary comment, its footer naming the commit it last read. */
function greptileSummary(commit: string): PrComment {
  return prComment(
    "greptile-apps[bot]",
    "<!-- greptile_summary -->\n\n<h3>Greptile Summary</h3>\n\n" +
      '<sub>Reviews (1) · Last reviewed commit: ["…"]' +
      `(https://github.com/local-cardboard/localcardboard/commit/${commit})</sub>`,
    { id: 4553815000 },
  );
}

/** CodeRabbit's check of a finished review. */
function coderabbit(): CheckRun {
  return {
    name: "CodeRabbit",
    app: "coderabbitai",
    status: "completed",
    conclusion: "success",
    startedAt: "2026-11-12T17:14:45Z",
    title: "Finished",
  };
}
