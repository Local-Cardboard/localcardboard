import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitIn, runPrBrief } from "@/tools/pr-brief";

// pr:brief (src/tools/pr-brief.ts) against real git, in temporary repositories
// made here: never this repository's own worktrees.
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pr-brief-")));
  made.push(dir);
  return dir;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function commit(cwd: string, file: string, text: string) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", file);
  return git(cwd, "rev-parse", "HEAD");
}

/**
 * A main checkout on main with a GitHub origin (main as origin/main), and a
 * builder's worktree at `where` on branch m14-359 two commits ahead.
 */
function repository(where: "outside" | "inside") {
  const main = tempDir();
  git(main, "init", "-q", "-b", "main");
  git(main, "remote", "add", "origin", "https://github.com/Local-Cardboard/localcardboard.git");
  writeFileSync(join(main, ".gitignore"), ".claude/\n");
  const base = commit(main, "package-lock.json", '{"lockfileVersion": 3}\n');
  git(main, "update-ref", "refs/remotes/origin/main", base);
  const tree =
    where === "outside" ? join(tempDir(), "builder") : join(main, ".claude/worktrees/m14-359");
  git(main, "worktree", "add", "-q", "-b", "m14-359", tree, base);
  const fixed = commit(tree, "a.ts", "one\n");
  const head = commit(tree, "b.ts", "two\n");
  return { main, tree, base, fixed, head };
}

// The opening paragraph CLAUDE.md asks of a Codex or Antigravity brief.
const graphify =
  'Run `graphify query "<task question>"` before any grep or file read (run `graphify update .` ' +
  "first if graphify-out/graph.json is missing), and run `graphify update .` after changing code.";

async function ran(args: string[], cwd: string) {
  const lines: string[] = [];
  const code = await runPrBrief(args, { git: gitIn, cwd, print: (line) => lines.push(line) });
  return { code, printed: lines.join("\n") };
}

describe("pr:brief", () => {
  it("prints each role's doc, worktree, branch, head, base and diff command", async () => {
    const { main, tree, base, fixed, head } = repository("outside");
    const ticket = "`gh issue view 359 --json title,body,comments`";
    const worktree = `- Worktree: ${tree}, branch \`m14-359\`, head ${head}`;
    const baseDiff = `- Base diff: \`git diff ${base}...${head}\``;

    expect((await ran(["builder", "359", "--branch", "m14-359"], main)).printed).toBe(
      [
        "You are the builder for ticket #359 in Local-Cardboard/localcardboard. Your brief is " +
          `\`docs/agents/builder-brief.md\` in ${main}; read it first and follow it ` +
          "(your own worktree, test-first with the tdd skill, no pushing, no PR).",
        "",
        `- Ticket: ${ticket}`,
        "- Your branch: make it, named `m14-359`",
        "",
        "Particulars:",
      ].join("\n"),
    );

    expect((await ran(["tester", "359", "--worktree", tree], main)).printed).toBe(
      [
        "You are the tester for ticket #359 in Local-Cardboard/localcardboard (role in " +
          '`docs/agents/models.md`, "Roles": you didn\'t write the code; never edit code). ' +
          "Run the full suite and the ticket's own examples for real, and report what you saw.",
        "",
        worktree,
        `- Base: ${base}`,
        baseDiff,
        `- Ticket: ${ticket}`,
        "",
        "Run each command as its own plain Bash call from there, in the foreground.",
        "",
        "Particulars:",
      ].join("\n"),
    );

    expect((await ran(["sol", "359", "--worktree", tree], main)).printed).toBe(
      [
        graphify,
        "",
        "You are Sol, reviewing ticket #359 in Local-Cardboard/localcardboard before its PR " +
          `opens. Your brief is \`docs/agents/sol-review.md\` in ${main}; read it first and ` +
          "follow it, including its report form.",
        "",
        worktree,
        `- Base: ${base}`,
        baseDiff,
        `- Ticket: ${ticket}`,
        "",
        "The spec sections to read are under Particulars.",
        "",
        "Particulars:",
      ].join("\n"),
    );

    const fix = await ran(["sol-fix", "359", "--worktree", tree, "--since", fixed], main);
    expect(fix.printed).toBe(
      [
        graphify,
        "",
        "You are Sol, reviewing a fix round of ticket #359 in Local-Cardboard/localcardboard. " +
          `Your brief is \`docs/agents/sol-review.md\` in ${main}; read ` +
          'it first and follow its "A fix round", including its report form.',
        "",
        worktree,
        `- Base: ${base}`,
        baseDiff,
        `- Change since your last read (${fixed}): \`git diff ${fixed} ${head}\``,
        `- Ticket: ${ticket}`,
        "",
        "The ledger, the findings turned down and the spec sections are under Particulars.",
        "",
        "Particulars:",
      ].join("\n"),
    );

    // Without --worktree, the folder it was run in is the worktree.
    const here = await ran(["sol", "359"], tree);
    expect(here.printed).toBe((await ran(["sol", "359", "--worktree", tree], main)).printed);

    for (const wrong of [
      [],
      ["planner", "359", "--worktree", tree],
      ["sol", "0", "--worktree", tree],
      ["builder", "359"],
      ["sol-fix", "359", "--worktree", tree],
      ["sol", "359", "--worktree", tree, "extra"],
    ]) {
      const refused = await ran(wrong, main);
      expect(refused.printed).toMatch(/Usage: npm run pr:brief /);
      expect(refused.code).toBe(2);
    }
  });

  it("gives Hydrogen a review worktree at the head when the builder's is outside the repository", async () => {
    const { main, tree, base, head } = repository("outside");
    const review = join(main, ".claude/worktrees/review-359");
    const opening =
      "You are Hydrogen, reviewing ticket #359 in Local-Cardboard/localcardboard once, beside " +
      `Sol, before its PR opens. Your brief is \`docs/agents/hydrogen-review.md\` in ${main}; ` +
      "read it first and follow it, including its report form, and read the worktree's " +
      "`AGENTS.md` (Antigravity doesn't load it ahead of the task).";
    const rest = (at: string, lock: string[]) => [
      "",
      `- Worktree: ${review}, detached at ${at} (the builder's is ${tree}, branch \`m14-359\`)`,
      `- Base: ${base}`,
      `- Base diff: \`git diff ${base}...${at}\``,
      "- Ticket: `gh issue view 359 --json title,body,comments`",
      "",
      "Run every command with the worktree as its working folder; `npm test -- <file>` runs " +
        "there with the main checkout's node_modules.",
      ...lock,
      `When the review is done the session removes the worktree: \`git -C ${main} worktree ` +
        `remove ${review}\`.`,
      "",
      "Particulars:",
    ];

    const first = await ran(["hydrogen", "359", "--worktree", tree], main);
    expect(first.printed).toBe([graphify, "", opening, ...rest(head, [])].join("\n"));
    expect(git(review, "rev-parse", "HEAD")).toBe(head);

    // #377 fix round: an earlier `npm ci` left a node_modules there, which Node uses first.
    mkdirSync(join(review, "node_modules"));
    const own = await ran(["hydrogen", "359", "--worktree", tree], main);
    const ownCi =
      "It has a node_modules of its own, which Node uses before the main checkout's: run " +
      "`npm ci` there first.";
    expect(own.printed).toBe([graphify, "", opening, ...rest(head, [ownCi])].join("\n"));
    rmSync(join(review, "node_modules"), { recursive: true });

    // The builder moves on and changes the lockfile: the same worktree is moved.
    const later = commit(tree, "package-lock.json", '{"lockfileVersion": 3, "changed": 1}\n');
    const again = await ran(["hydrogen", "359", "--worktree", tree], main);
    const ci = "Its package-lock.json differs from the main checkout's: run `npm ci` there first.";
    expect(again.printed).toBe([graphify, "", opening, ...rest(later, [ci])].join("\n"));
    expect(git(review, "rev-parse", "HEAD")).toBe(later);
    expect(git(main, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(3);
  });

  it("names a worktree inside the repository as it is", async () => {
    const { main, tree, base, head } = repository("inside");

    const { code, printed } = await ran(["hydrogen", "359", "--worktree", tree], main);

    expect(printed).toContain(`- Worktree: ${tree}, branch \`m14-359\`, head ${head}\n`);
    expect(printed).toContain(`- Base diff: \`git diff ${base}...${head}\`\n`);
    expect(printed).toMatch(/\n\nYou are Hydrogen, reviewing ticket #359 /);
    expect(printed).not.toContain("review-359");
    expect(git(main, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
    expect(code).toBe(0);
  });

  it("opens Sol's and Hydrogen's briefs as the brief-guard hook asks", async () => {
    const { main, tree, fixed } = repository("inside");
    // The hook run as Claude Code runs it, on a delegate_task call with this task.
    const guard = (task: string, providerInstanceId: string) => {
      const tool_input = { role: "review", target: { providerInstanceId }, task };
      const input = JSON.stringify({ tool_name: "mcp__t3-code__delegate_task", tool_input });
      const ran = spawnSync("node", [resolve(".claude/hooks/brief-guard.mjs")], { input });
      return { code: ran.status, said: String(ran.stderr) };
    };
    const passes = { code: 0, said: "" };

    const sol = (await ran(["sol", "359", "--worktree", tree], main)).printed;
    expect(guard(sol, "codex")).toEqual(passes);
    const fix = await ran(["sol-fix", "359", "--worktree", tree, "--since", fixed], main);
    expect(guard(fix.printed, "codex")).toEqual(passes);
    const hydrogen = (await ran(["hydrogen", "359", "--worktree", tree], main)).printed;
    expect(guard(hydrogen, "antigravity")).toEqual(passes);
  });
});
