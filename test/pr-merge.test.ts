import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const head = "43d59a8c229d801b587f6890f9e2e51aacfe9921";
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Check = {
  id: number;
  name: string;
  app: { slug: string };
  status: string;
  conclusion: string | null;
};
const ci = (conclusion: string | null, status = "completed"): Check => ({
  id: 1,
  name: "CI",
  app: { slug: "github-actions" },
  status,
  conclusion,
});

function run(
  checks: Check[],
  options: {
    changedPackage?: boolean;
    pushed?: boolean;
    hookFails?: boolean;
    pullFails?: boolean;
    args?: string[];
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "pr-merge-"));
  folders.push(dir);
  const calls = join(dir, "calls.jsonl");
  const data = { head, checks, ...options };
  for (const command of ["gh", "git", "npx"]) {
    const file = join(dir, command);
    writeFileSync(
      file,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const data = ${JSON.stringify(data)};
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ command: ${JSON.stringify(command)}, args, cwd: process.cwd() }) + '\\n');
if (${JSON.stringify(command)} === 'gh') {
  if (args[0] === 'pr' && args[1] === 'merge') {
    if (data.pushed) { console.error('Head branch was modified.'); process.exit(1); }
  } else if (args[1] === 'repos/{owner}/{repo}/pulls/408') {
    console.log(JSON.stringify({ head: { sha: data.head }, state: 'open' }));
  } else if (args[1] === 'repos/{owner}/{repo}/commits/' + data.head + '/check-runs?per_page=100') {
    console.log(JSON.stringify([{ check_runs: data.checks }]));
  } else if (args[1] === 'repos/{owner}/{repo}/pulls/408/files?per_page=100') {
    console.log(JSON.stringify([data.changedPackage ? [{ filename: 'package.json' }] : []]));
  } else { console.error('Unexpected gh call: ' + args.join(' ')); process.exit(1); }
} else if (${JSON.stringify(command)} === 'git') {
  if (args[0] === 'rev-parse') console.log(${JSON.stringify(join(dir, ".git"))});
  else if (args.includes('--abbrev-ref')) console.log('main');
  else if (args.includes('pull') && data.pullFails) { console.error('fatal: Not possible to fast-forward, aborting.'); process.exit(128); }
} else if (data.hookFails) console.log('[ERROR] hook install failed');
`,
    );
    chmodSync(file, 0o755);
  }
  const result = spawnSync(
    process.execPath,
    [
      resolve("node_modules/tsx/dist/cli.mjs"),
      resolve("src/tools/pr-merge.ts"),
      ...(options.args ?? ["408"]),
    ],
    {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
    },
  );
  return {
    code: result.status,
    printed: result.stdout.trim(),
    stderr: result.stderr.trim(),
    calls: (existsSync(calls) ? readFileSync(calls, "utf8") : "")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { command: string; args: string[]; cwd: string }),
  };
}

describe("the merge command", () => {
  it.each([[], ["main"], ["408", "extra"]])(
    "refuses invalid arguments: %j",
    (...args: string[]) => {
      const result = run([], { args });
      expect(result.code).toBe(2);
      expect(result.printed).toBe("Usage: npm run pr:merge <PR number>");
      expect(result.calls).toEqual([]);
    },
  );

  it("reports a failed local hook install without claiming the merge failed", () => {
    const result = run([ci("success")], { changedPackage: true, hookFails: true });
    expect(result.code).toBe(0);
    expect(result.printed).toBe(
      "Merged #408 at 43d59a8.\nCouldn't refresh main and its shared git hook: [ERROR] hook install failed",
    );
  });

  it("reports a failed pull of main without claiming the merge failed, and installs no hook", () => {
    const result = run([ci("success")], { changedPackage: true, pullFails: true });
    expect(result.code).toBe(0);
    expect(result.printed).toBe(
      "Merged #408 at 43d59a8.\nCouldn't refresh main and its shared git hook: fatal: Not possible to fast-forward, aborting.",
    );
    expect(result.calls.some((call) => call.command === "npx")).toBe(false);
  });

  it("fails if a push changes the PR head between the check and merge", () => {
    const result = run([ci("success")], { pushed: true, changedPackage: true });
    expect(result.code).not.toBe(0);
    expect(result.printed).toBe(
      "Merge call failed: Head branch was modified.; check #408 on GitHub before retrying.",
    );
    expect(result.calls.find((call) => call.args[0] === "pr")?.args).toContain(head);
    expect(result.calls.some((call) => call.command !== "gh")).toBe(false);
  });

  it.each([
    [],
    [ci(null, "in_progress")],
    [ci("skipped")],
    [{ ...ci("success"), name: "Other" }],
    [{ ...ci("success"), app: { slug: "someone-else" } }],
  ])("refuses missing, unfinished, skipped or unrelated CI: %j", (...checks: Check[]) => {
    const result = run(checks);
    expect(result.code).not.toBe(0);
    expect(result.printed).toBe("Not merged: CI has not passed on 43d59a8.");
    expect(result.calls.some((call) => call.args[0] === "pr")).toBe(false);
  });

  it("refuses a newer queued rerun even when an earlier run passed", () => {
    const result = run([ci("success"), { ...ci(null, "queued"), id: 2 }]);
    expect(result.code).not.toBe(0);
    expect(result.printed).toBe("Not merged: CI has not passed on 43d59a8.");
    expect(result.calls.some((call) => call.args[0] === "pr")).toBe(false);
  });

  it("pulls main and reinstalls its hook after a package.json change", () => {
    const result = run([ci("success")], { changedPackage: true });
    expect(result.code).toBe(0);
    expect(result.printed).toMatch(
      /^Merged #408 at 43d59a8.\nReinstalled the shared git hook in .+\.$/,
    );
    expect(result.calls.filter((call) => call.command === "git").map((call) => call.args)).toEqual([
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      [
        "-C",
        result.calls.find((call) => call.command === "npx")!.cwd,
        "rev-parse",
        "--abbrev-ref",
        "HEAD",
      ],
      [
        "-C",
        result.calls.find((call) => call.command === "npx")!.cwd,
        "pull",
        "--ff-only",
        "--quiet",
      ],
    ]);
    expect(result.calls.find((call) => call.command === "npx")?.args).toEqual(["simple-git-hooks"]);
  });

  it("squash-merges exactly the last commit when CI passed", () => {
    const result = run([ci("success")]);
    expect(result.code).toBe(0);
    expect(result.printed).toBe("Merged #408 at 43d59a8.");
    expect(result.calls.filter((call) => call.args[0] === "pr")).toEqual([
      {
        command: "gh",
        args: ["pr", "merge", "408", "--squash", "--match-head-commit", head],
        cwd: process.cwd(),
      },
    ]);
  });
  it("refuses when CI has not passed on the last commit", () => {
    const result = run([ci("failure")]);
    expect(result.code).not.toBe(0);
    expect(result.printed).toBe("Not merged: CI has not passed on 43d59a8.");
    expect(result.calls.some((call) => call.args[0] === "pr" && call.args[1] === "merge")).toBe(
      false,
    );
  });
});
