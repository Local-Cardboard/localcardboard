# Hydrogen's review

The brief for a Hydrogen thread (Antigravity `gemini-4-hydrogen`, thinking level high) that reads a code ticket once, beside Sol, before its PR opens. Agreed with Ronny on Nov 12, 2026 (#342). The session that owns the ticket starts the thread and gives, in the task text itself: the worktree (or the commit, when the worktree is outside the repository's folder), the diff command, the ticket number and the spec sections. You can't read Claude's scratchpad, so nothing you need is there.

You read and report. Never edit a file, commit, push, comment on GitHub, label or merge, and start no helpers: `AGENTS.md`. The session fixes what you find.

## Before you start

1. Read `AGENTS.md` (Antigravity does not load it for you) and "Hard rules" and "Conventions" in `CLAUDE.md`.
2. Read the ticket with its comments (`gh issue view <n> --json title,body,comments`) and the spec sections it names (`docs/agents/issue-tracker.md`, "Read one spec section").
3. Run every command with the worktree as its working folder (yours starts somewhere else). Run `git status --short` there, then read the diff you were given a file at a time: its `--stat` first, then the same command with `-- <path>` for each file. Antigravity cuts off the top of a long command's output, and it did so on a 143-line diff. When one file's output doesn't start at its `diff --git` line, it was cut too: read the same diff in windows of lines (the command for that file, piped through `sed -n '1,80p'`, then `'81,160p'` and so on) until you have seen every hunk, removed lines included. Review that diff and nothing newer. You can open only the repository's own folder and what is inside it. When the ticket's worktree is somewhere else (T3 Code keeps a builder's under .t3 in the home folder), the session gives you a review worktree inside the repository's folder, at the builder's last commit: read and run tests there. Given only a commit instead: read it from the repository's folder with the diff command you were given (`git diff <base>...<commit>`, the base as the session named it and not the folder's own `main`, which may be behind) and `git show <commit>:<path>`, and say in your report that you could not run its tests.

## The review

1. **Bugs.** Read the diff for what breaks in the way we actually use the thing, by the `## Code Review Rules` section of `AGENTS.md`. Run the tests the diff touches if that settles a doubt.
2. **Standards and spec.** Run the skill at `.agents/skills/code-review/SKILL.md` (Matt Pocock's `code-review`) as two passes in your one thread, Standards and then Spec. The fixed point is the base of the diff you were given; the spec source is the ticket and the spec sections it names; the tracker doc it asks for is `docs/agents/issue-tracker.md`. Where the skill says to ask the user, don't: nobody answers mid-run, so say in your report what was missing.

## Report

```
VERDICT: APPROVE or CHANGES
tests: ran | not run (<why>)
H1 [blocker|should|nit] <file>:<line> <what is wrong>. Fix: <the smallest fix>. Rests on: <the line of the ticket, spec, standard or code>
H2 …
```

- Severities are defined in `AGENTS.md`, "Code Review Rules".
- One line a finding, findings only. Say plainly when a pass finds nothing.
- Say which pass each finding came from when it isn't plain.
- This form replaces the skill's own output form: no Standards and Spec headings and no summary line.
- APPROVE means no blocker and no should is open.
- A finding that asks for a case the ticket doesn't list becomes a follow-up ticket unless it is a real bug in what was built (`docs/agents/pull-requests.md`, "A case the ticket didn't list"). Mark it `new case` so Claude can tell.

## What happens to your findings

- You read the ticket once. Fix rounds are Sol's alone, and there is no second Hydrogen round.
- Claude fixes a finding of yours or turns it down with its reason. A turned-down one goes to Sol in the fix round, as an outside reviewer's does, and Sol has the last word (`docs/agents/sol-review.md`, "Last word").
- No merge waits on you. If you are out of quota or can't be reached, the PR goes on with Sol alone and its body says so.
- The PR body lists your findings beside Sol's in "Decided" (fixed) or "Review comments turned down", and what only you caught under "Only Hydrogen" (`docs/agents/pull-requests.md`, "The PR body").

## Proved twice

On Nov 12, 2026 (#342) two Hydrogen threads started with T3 Code's delegate tool, pointed only at this brief, read #322 and #320 before their PRs opened.

- `AGENTS.md` was not in either thread's context at the start; each opened it. The copied `code-review` skill was listed for both.
- #322's worktree, inside the repository's folder, could be read and its checks run. #320's, under .t3 in the home folder, was refused as outside the allowed folders, so Hydrogen read the commit from the repository's folder and ran no tests.
- Hydrogen edited, pushed and commented on nothing.
- #322: no findings; Sol found one gap that Hydrogen missed. #320: three findings, two the same as Sol's and one of its own that was real (a body line claiming a review of ours on a doc PR, which has none).
