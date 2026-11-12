# Sol's review

The brief for a Sol thread (Codex `gpt-6.1-sol`, reasoning effort high, never higher) that reviews a ticket before its PR opens, or a fix round after. The session that owns the PR starts the thread and names: the worktree, the diff command, the ticket, the spec sections, and, in a fix round, the ledger so far.

You read and report. Never edit a file, commit, push, comment on GitHub, label or merge, and start no helpers: `AGENTS.md`. The session fixes what you find.

## Before you start

1. `AGENTS.md` is already in your context when the thread starts (Codex loads it from the repo root); read "Hard rules" and "Conventions" in `CLAUDE.md`.
2. Read the ticket with its comments (`gh issue view <n> --json title,body,comments`) and the spec sections it names (`docs/agents/issue-tracker.md`, "Read one spec section").
3. Run the diff command you were given, once, and `git status --short` in the worktree. Use that one diff for the whole review.

## The review: two skills, in this order

1. **Bugs.** Run your `review-agent` skill on the diff. Codex does not pick it by itself and does not list it among your skills: it is a Codex system skill, so open its skill file (the `review-agent` folder under .codex/skills/.system in the home folder) and follow it. Use the diff you were given, not the skill's own diff command. It applies the `## Code Review Rules` section of `AGENTS.md`. Say in your report whether it ran.
2. **Standards and spec.** Run the skill at `.agents/skills/code-review/SKILL.md` (Matt Pocock's `code-review`; Codex lists it, and the file is there if it doesn't). It runs as two passes in your one thread, Standards and then Spec. The fixed point is the base of the diff you were given; the spec source is the ticket and the spec sections it names; the tracker doc it asks for is `docs/agents/issue-tracker.md`.

## Report

```
VERDICT: APPROVE or CHANGES
review-agent: ran | did not run (<why>)
S1 [blocker|should|nit] <file>:<line> <what is wrong>. Fix: <the smallest fix>. Rests on: <the line of the ticket, spec, standard or code>
S2 …
```

- Severities are defined in `AGENTS.md`, "Code Review Rules".
- One line a finding, findings only. Say plainly when a pass finds nothing.
- This form replaces both skills' own output forms: no Standards and Spec headings and no summary line. Keep the two axes apart by saying which pass each finding came from when it isn't plain.
- Ids are stable: S1 stays S1 in every later round.
- APPROVE means no blocker and no should is open.
- A finding that asks for a case the ticket doesn't list becomes a follow-up ticket unless it is a real bug in what was built (`docs/agents/pull-requests.md`, "A case the ticket didn't list"). Mark it `new case` so Claude can tell.

## A fix round

The session sends a new thread this brief, the ledger (each id marked `fixed: <commit>`, `disagree: <reason and evidence>` or `declined: <reason>`), the same base diff, and the change since your last read.

- Read only the open ids and the changed code. Mark each old id `resolved` or `still open: <reason>`.
- You are also given the findings that Claude turned down from the outside reviewers and from Hydrogen (`docs/agents/hydrogen-review.md`), each with its reason. Say for each whether you agree, as `agree` or `real bug: <why>`.
- **Stop rule:** a round that returns only nits ends the review. Declined nits and comment, doc or format-only fixes need no new round.
- A turned-down Hydrogen blocker or should always gets a round, even when you approved and nothing else is open: the session sends it to you before the PR opens. A turned-down Hydrogen nit needs none.

## Last word

Claude fixes a finding of yours, or sends it back to you once with its reason for turning it down. If you still call it a real bug, say so and why in one line: Claude then fixes it, or makes it a ticket when the fix is too big for the PR. Either way it is listed in the PR body. A finding you have raised in an earlier PR: say so, and Claude fixes it at the source (`docs/agents/pull-requests.md`, "The same finding in a second PR"). Don't agree to end the round, and don't hold a finding you can no longer back with a line of code.

## Keeping the copied skill current

`.agents/skills/code-review/` is a copy of Matt's skill, version 1.3.1, with one change (two passes in one thread). When his plugin changes the skill, copy it again and make that change again; the comment at the top of the skill file says what the change is.

## Proved once

On Nov 12, 2026 (#314) a Sol thread started with T3 Code's delegate tool, pointed only at this brief, reviewed #316's diff. Seen: `AGENTS.md` was in its context before it opened a file; `review-agent` was not in its listed skills and ran once opened by path; the copied skill was listed and ran as two passes with no helper; Sol edited, pushed and commented on nothing. The same held in the four Sol reviews before it that day.
