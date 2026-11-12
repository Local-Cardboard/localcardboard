# Hydrogen's review

The brief for a Hydrogen thread (Antigravity `gemini-4-hydrogen`, thinking level high) that reads a code ticket once, beside Sol, before its PR opens. Agreed with Ronny on Nov 12, 2026 (#342). The session that owns the ticket starts the thread and gives, in the task text itself: the worktree, the diff command, the ticket number and the spec sections. You can't read Claude's scratchpad, so nothing you need is there.

You read and report. Never edit a file, commit, push, comment on GitHub, label or merge, and start no helpers: `AGENTS.md`. The session fixes what you find.

## Before you start

1. Read `AGENTS.md` if it isn't already in your context, and "Hard rules" and "Conventions" in `CLAUDE.md`.
2. Read the ticket with its comments (`gh issue view <n> --json title,body,comments`) and the spec sections it names (`docs/agents/issue-tracker.md`, "Read one spec section").
3. Run the diff command you were given, once, and `git status --short` in the worktree. Use that one diff for the whole review.

## The review

1. **Bugs.** Read the diff for what breaks in the way we actually use the thing, by the `## Code Review Rules` section of `AGENTS.md`. Run the tests the diff touches if that settles a doubt.
2. **Standards and spec.** Run the skill at `.agents/skills/code-review/SKILL.md` (Matt Pocock's `code-review`) as two passes in your one thread, Standards and then Spec. The fixed point is the base of the diff you were given; the spec source is the ticket and the spec sections it names; the tracker doc it asks for is `docs/agents/issue-tracker.md`.

## Report

```
VERDICT: APPROVE or CHANGES
H1 [blocker|should|nit] <file>:<line> <what is wrong>. Fix: <the smallest fix>. Rests on: <the line of the ticket, spec, standard or code>
H2 …
```

- Severities are defined in `AGENTS.md`, "Code Review Rules".
- One line a finding, findings only. Say plainly when a pass finds nothing.
- Say which pass each finding came from when it isn't plain.

## What happens to your findings

- You read the ticket once. Fix rounds are Sol's alone, and there is no second Hydrogen round.
- Claude fixes a finding of yours or turns it down with its reason. A turned-down one goes to Sol in the fix round, as an outside reviewer's does, and Sol has the last word (`docs/agents/sol-review.md`, "Last word").
- No merge waits on you. If you are out of quota or can't be reached, the PR goes on with Sol alone and its body says so.
- The PR body lists your findings beside Sol's in "Decided" (fixed) or "Review comments turned down".
