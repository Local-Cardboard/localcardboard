import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkWrite } from "../../../tools/collaboration-hook";

const example = new URL("postgresql://db.invalid/test");
example.username = "fixture";
example.password = "example";

const issue = {
  title: "Search stalls",
  project: { id: "tooling" },
  state: { type: "triage" },
  labels: [{ name: "Bug" }],
};
const call = (name: string, input: unknown) => ({
  tool_name: `mcp__linear__${name}`,
  tool_input: input,
});
const check = (input: unknown, tool = "CreateIssue") =>
  checkWrite(call(tool, input))?.hookSpecificOutput.permissionDecision;

describe("Linear preflight", () => {
  it("does not need the agent's transcript or a skill for routine work", () => {
    expect(check({ queries: ["a title"] }, "SearchEntities")).toBeUndefined();
    expect(
      check({ state: { name: "Todo" }, labels: [{ name: "Needs testing" }] }, "UpdateIssue"),
    ).toBeUndefined();
    expect(
      check({
        ...issue,
        labels: [{ name: "Type › Improvement" }, { name: "Needs decision" }],
        relationships: [{ isRelatedTo: "other" }],
      }),
    ).toBeUndefined();
    expect(
      check({
        ...issue,
        state: { id: "b909cdf1-b30b-47aa-ad31-e1c764eebe35" },
        labels: [{ id: "716646e1-c275-440b-969f-1cac5560bc78" }],
      }),
    ).toBeUndefined();
  });
  it.each([
    { project: undefined },
    { state: { type: "completed" } },
    { priority: 2 },
    { labels: [] },
    { labels: [{ name: "Feature" }, { name: "Bug" }] },
    { labels: [{ name: "Bug" }, { id: "b221c9e5-7b3b-4d06-b498-ce4e7c820569" }] },
  ])("rejects malformed new issue fields %j", (change) => {
    expect(check({ ...issue, ...change })).toBe("deny");
  });
  it.each([
    "/home/example/app/file.ts",
    "/Users/example/project/",
    "C:\\Users\\example\\file",
    "t3-thread://private",
    example.href,
    "LINEAR_API_KEY=value",
  ])("keeps private material out of every part of a write (%s)", (text) => {
    for (const tool of ["CreateIssue", "UpdateIssue", "AddComment"]) {
      const result = checkWrite(call(tool, { ...issue, description: [{ text }] }));
      expect(result?.hookSpecificOutput.permissionDecision).toBe("deny");
      expect(JSON.stringify(result)).not.toContain(text);
    }
  });
  it.each([
    { priority: 1 },
    { state: { type: "completed" } },
    { parent: { id: "new" } },
    { issueRelations: [{ isDuplicateOf: "other" }] },
  ])("asks before a sensitive update (%j)", (change) => {
    expect(check(change, "UpdateIssue")).toBe("ask");
  });
  it("runs the configured entry point and fails closed on broken input", () => {
    const settings = JSON.parse(readFileSync("../../.claude/settings.json", "utf8")) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };
    const hook = settings.hooks.PreToolUse.find((h) =>
      new RegExp(h.matcher).test("mcp__linear__CreateIssue"),
    );
    expect(hook?.hooks[0]?.command).toContain("tools/collaboration-hook.ts");
    const run = (input: string) =>
      spawnSync(process.execPath, ["../../tools/collaboration-hook.ts"], {
        input,
        encoding: "utf8",
      });
    expect(run("{").status).toBe(2);
    expect(run(JSON.stringify(call("CreateIssue", issue)))).toMatchObject({
      status: 0,
      stdout: "",
    });
    expect(run(JSON.stringify(call("CreateIssue", {}))).stdout).toContain('"deny"');
  });
});

describe("pull request preflight", () => {
  const note = "> [!NOTE]\n> 🤖 **Model responding on behalf of user**\n\nFixed in the route.";
  const post = (operation: string, input: unknown, server = "t3-code") =>
    checkWrite({
      tool_name: `mcp__${server}__pull_request_${operation}`,
      tool_input: input,
    })?.hookSpecificOutput.permissionDecision;

  it("checks replies and every inline comment, with an exception for verbatim requests", () => {
    expect(post("respond", { body: note })).toBeUndefined();
    expect(post("respond", { body: note.replaceAll("\n", "\r\n") })).toBeUndefined();
    expect(post("respond", { resolved: true })).toBeUndefined();
    expect(post("review", { comments: [{ body: note }, { body: note }] })).toBeUndefined();
    expect(post("review", { comments: [{ body: note }, { body: "> [!NOTE]" }] })).toBe("ask");
    expect(post("respond", { body: note + note }, "t3_code")).toBe("ask");
    expect(post("respond", { body: "The exact supplied text." })).toBe("ask");
    expect(post("review", { comments: [{ body: note + " /home/example/orders" }] })).toBe("deny");
  });
  it("checks the subject, leaves descriptions unsigned, and ignores read operations", () => {
    expect(
      post("create", { title: "fix(api-v2)!: use the new endpoint", body: "Evidence" }),
    ).toBeUndefined();
    expect(post("update", { body: "Changes" })).toBeUndefined();
    expect(post("read", { title: "missing" })).toBeUndefined();
    for (const title of [
      "fix: missing scope",
      "docs(API): capital",
      "fix(api):  extra",
      "fix(api): first\nlast",
    ]) {
      expect(post("create", { title })).toBe("deny");
      expect(post("update", { title })).toBe("deny");
    }
  });
  it("rejects an unpinned merge or a different merge strategy", () => {
    const expectedHeadSha = "a".repeat(40);
    expect(post("merge", { method: "squash", expectedHeadSha })).toBeUndefined();
    expect(post("merge", { method: "squash", expectedHeadSha: "abc1234" })).toBe("deny");
    expect(post("merge", { method: "merge", expectedHeadSha })).toBe("deny");
  });
});
