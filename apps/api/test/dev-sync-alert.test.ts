import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { file, fileStreak } from "../../../.github/dev-sync-alert";

const STREAK = {
  reason: "Dev update stopped: contract changes need a compatibility check, from a to b.",
  since: "2026-12-16T09:00:00Z",
  api: "1".repeat(40),
  served: "2".repeat(40),
};

const TITLE = "The dev API sync failed";
const OLD_TITLE = "The dev API sync has been failing for over an hour";

function linear(existing: { title: string; state: string; identifier: string }[] = []) {
  const created: { title: string; description: string }[] = [];
  const send = async (query: string, variables: Record<string, unknown>) => {
    if (query.startsWith("query Search(")) {
      return {
        issues: {
          nodes: existing
            .filter((issue) => issue.title === variables.title)
            .map((issue, n) => ({
              identifier: issue.identifier,
              url: `https://linear.app/${issue.identifier}`,
              createdAt: `2026-12-0${n + 1}T00:00:00Z`,
              state: { type: issue.state },
            })),
        },
      };
    }
    // Linear's answer when the key can create issues but not write anything else.
    if (!query.includes("issueCreate(")) throw new Error("Invalid scope: write required");
    created.push(variables.input as { title: string; description: string });
    return {
      issueCreate: {
        success: true,
        issue: { identifier: "LCB-9", url: "https://linear.app/LCB-9" },
      },
    };
  };
  return { send, created };
}

describe("the dev sync alert", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("files one Tooling issue with the fixed title, reason, both commits and start time", async () => {
    const { send, created } = linear();
    expect(await fileStreak(STREAK, send)).toBe("Filed LCB-9: https://linear.app/LCB-9");
    expect(created).toHaveLength(1);
    const [issue] = created;
    expect(issue).toMatchObject({
      title: TITLE,
      projectId: "8372f281-7ab5-44e2-9fd1-82e3134d1b8e",
    });
    const text = issue!.description;
    expect(text).not.toMatch(/hour|every run/i);
    expect(text).toMatch(/^\*\*What's wrong:\*\* /);
    for (const part of [STREAK.reason, STREAK.since, STREAK.api, STREAK.served]) {
      expect(text).toContain(part);
    }
    expect(text).toContain(
      "https://github.com/Local-Cardboard/localcardboard/blob/main/docs/agents/local-dev.md#update-the-dev-api",
    );
    expect(text).toContain("docs/agents/local-dev.md#check-a-changed-contract");
    expect(text).toContain("-u lcb-dev-sync.service -u lcb-dev-upgrade.service");
    expect(text).toContain("The shared dev API may be behind main.");
    expect(text).toContain("**Done when:**");
    expect(text).toContain("Filed by: GitHub Actions");
  });

  it.each([TITLE, OLD_TITLE])("adds nothing while %s is open", async (title) => {
    const { send, created } = linear([{ title, state: "started", identifier: "LCB-5" }]);
    expect(await fileStreak(STREAK, send)).toMatch(/^LCB-5 is open/);
    expect(created).toEqual([]);
  });

  it.each([TITLE, OLD_TITLE])("files again and passes when %s is closed", async (title) => {
    const { send, created } = linear([{ title, state: "completed", identifier: "LCB-5" }]);
    const post = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const { query, variables } = JSON.parse(init!.body as string);
      return Response.json({ data: await send(query, variables) });
    });
    const env = { NODE_ENV: "test", LINEAR_API_KEY: "key", GITHUB_REF: "refs/heads/main" } as const;
    expect(await file(env, false)).toBe(0);
    expect(console.log).toHaveBeenCalledExactlyOnceWith(
      "::notice::Filed LCB-9: https://linear.app/LCB-9",
    );
    expect(created).toHaveLength(1);
    expect(created[0]!.description).toContain(
      "filed before as [LCB-5](https://linear.app/LCB-5), now closed",
    );
    // Two searches and the new issue, with no request to relate it.
    expect(post).toHaveBeenCalledTimes(3);
  });

  it("refuses to file from a ref other than main", async () => {
    const post = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("sent"));
    const env = {
      NODE_ENV: "test",
      LINEAR_API_KEY: "key",
      GITHUB_REF: "refs/heads/feature",
    } as const;
    expect(await file(env, false)).toBe(1);
    expect(post).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/Only a run from main/));
  });
});
