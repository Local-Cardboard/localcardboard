---
name: opus-loop
description: Use when the user says "opus loop".
---

# opus-loop

Have a second model review your code in a loop before (or after) opening a PR.

Make the smallest possible changes to satisfy the reviewer. Push back on scope
creep. If the PR size starts to grow meaningfully from review changes, stop
immediately.

## Reviewer

Use Anthropic's latest Claude Opus model (via `delegate_task` with `role: "review"` in
T3 Code), unless the user names another
model. Round 1 sends three reviewers at once, one for each [focus](#focus).
Later rounds send one. Reviewers must not start subagents.

## Budget

- Up to 3 rounds (up to 5 for security, auth, permissions, data loss, or
  concurrency, or if the user asks).
- Stop early if a round only has nits, or if your edits are only docs,
  comments, formatting, or deleting redundant tests.

## 1. Scope

Check `git status --short` and keep unrelated changes out of scope (stop and
ask if they overlap). Find the base commit (`git merge-base HEAD
origin/<base-branch>` after `git fetch origin`, or `HEAD` for uncommitted work
only). Run the relevant checks before sending for review.

## 2. Review brief

Send this brief in round 1, to one reviewer for each focus below:

```
Review only. Do not edit, commit, push, comment on PRs, write to Linear, or start subagents.
Repo: <abs path>
Base: <sha> (diff with `git diff <base> [-- <paths>]`, plus untracked files in `git status --short`)
Intent: <1-2 sentences>
Out of scope: <scope>
Checks: <results; note missing or pre-failing>

Read AGENTS.md and every guide it names for the changed areas first. A change that breaks one of their rules has a bug.
Find every real bug in the diff: broken intent, broken callers, regressions. Your first finds are no sign that you are done. Go through the diff file by file and read the code around each change. Two other reviewers cover the rest, so spend your effort on this focus, and report what else you come across:
<focus>
Run code to settle a doubt. Report each bug you confirm or can argue from the code, small ones too.
Skip style. Favor the smallest fix. Flag unneeded code, guards or low-value tests (say whether to delete, trim or fold).

Severity: blocker (intent is broken), should (real bug callers will hit), nit (everything else).
Reply format:
VERDICT: APPROVE or CHANGES
S1 [blocker|should|nit] <file>:<line> <issue>. Fix: <suggestion>
COVERED: one line per changed file: what you tried against it, and what you left unchecked
```

### Focus

- **When things go wrong.** Take every step, call, lock, file and process in the diff. What happens when
  it is stopped or crashes halfway, and on the next run? When another worktree, process, request or
  publisher does the same at once? When what it calls fails, is cancelled, or answers empty, late, partly
  or with only its first page: does that count as success, hide the reason, or stop optional work from
  being optional? When settings, files, data or running services from before this change are still there?
- **What people and callers get.** Take every input, output, screen and caller. Which inputs did the old
  code handle that this drops, refuses or answers differently? What does the largest, slowest or strangest
  input cost? What does a player or operator see in each state (empty, loading, error, closed, made-up
  data, a short or narrow window, storage blocked), and is it true, complete and reachable? Which options,
  fields, cursors and labels get lost on the way?
- **Whether the proof holds.** Take every test, check, benchmark, lint rule and instruction. Name a break
  in the code that each should catch, make that break in a copy, and see whether it fails. Does it run the
  real code or a stand-in that says yes? Does it leak timers, ports, rows, locks or modules into the next
  test, or depend on this machine's OS, speed or permissions? Which valid cases does a rule reject, and
  which bad ones slip through? Do numbers and messages say what really happened? Do instructions agree with
  each other and with the guides?

## 3. Handle findings

Verify each finding and its severity yourself. Rare edge cases, other paths,
or bare "add a test" asks are nits no matter how they are labeled.

- **Agree:** Make the smallest fix (prefer deleting or narrowing code over
  adding helpers, caches, or options) and prove it works. Keep a permanent test
  only if it clears the repo's testing bar.
- **Disagree:** Reply with concrete evidence (`file:line`, test, or output).
- **Nit or out of scope:** Decline in one line. If it's a confirmed problem with
  real impact, file it with the [linear](../linear/SKILL.md) skill.

Re-run checks and `git diff --shortstat <base>`. If the PR grew meaningfully
from review changes, stop immediately and check with the user before doing more.

## 4. Follow-up rounds

Run another round only if a blocker or `should` is still open, or if behavior
code changed after the last review.

Send a fresh review task (or follow up the saved subagent) with the original
brief, what you fixed or disputed (with evidence), and the diff since the last
round. Ask the reviewer to check only open findings and changed code, and mark
each old ID as `resolved` or `still open: <reason>`.

## 5. Finish

- **Approved:** No open blockers or `should` items on the current diff.
- **Stuck or out of rounds:** Summarize both sides in 2-3 lines each and let
  the user decide. Hitting the round limit is not approval.

Do not push during the loop. Push after approval only if asked. When pushing to
a PR, add above the model blurb:

`Reviewed with opus-loop: <N> rounds with <model display name>. Verdict: approved.`

Summarize: rounds, model used, diff size before/after, what changed, declined
findings (with any filed LCB numbers), and whether you pushed.
