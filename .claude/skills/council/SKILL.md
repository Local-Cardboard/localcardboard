---
name: council
description: Three reviewers, one each from Claude, GPT and Gemini, review a Paper board, a PR or a plan and each give a score out of 10. Use when Ronny says "council", and before a Paper board goes to him for approval.
---

# Council

Three reviewers from three vendors read the same work and each score it out of 10. Different vendors miss different things, which is the point: never fill two seats from one vendor.

## Before you call it

Fix what you already know is wrong, and for a board run the measurement audit in `docs/agents/design.md`. The council reviews your best version; a known fault costs a round.

## The seats

| Seat | Target |
| --- | --- |
| Claude | `claudeAgent/claude-opus-5-5`, `effort=high` |
| GPT | `codex/gpt-6.2-sol`, `reasoningEffort=high` |
| Gemini | `antigravity/gemini-4-neon`, `thought_level=high` |

Members Ronny names replace these. If a seat cannot run, report which one and stop: never substitute, and never count your own review as a seat.

Start all three in one message with `delegate_task`, `role: "review"`, `mode: "async"`, following the Subagents section of pstack's `poteto-mode` skill (the `worker.md` first line, a `clientRequestId` per call). End your turn; each result wakes you.

## The brief

A reviewer sees only its brief. Give it, by absolute path or id:

- the goal of the work, in one sentence;
- what to review: the Paper fileId and board node, or the PR number;
- `DESIGN.md` and `docs/agents/design.md`; for design work, `.claude/skills/design-router/SKILL.md` and the step in hand, so it loads the same Emil skill you did;
- "Inspect only. Change no file and nothing in Paper.";
- the report format below.

Ask each reviewer for:

1. **Findings.** Each one names what is wrong, where, and the read that shows it: for a board, the `get_jsx`, `get_computed_styles` or `get_node_info` value, never a screenshot; for code, the command and its output. A finding with no read is dropped.
2. **Opinions**, labelled as opinions: taste, and anything it could not measure. These go to Ronny as they are. Never act on one yourself.
3. **A score out of 10** for the work against its goal.

## When results arrive

Check each finding against the board or the code as it comes in; do not wait for all three. Do not change the work while a reviewer still reads it.

Fix every finding you confirm. Then start a new round with three fresh reviewers and the same brief plus what changed. A round is one full pass by all three. Stop when no reviewer has a confirmed finding left.

Keep the scope where it started. A finding about something the work did not set out to do goes in the report as out of scope, and is not fixed here.

## The record

If the work ends in a PR, put this in the PR description, before the closing line. Edit the description; do not post a comment. With no PR, put it in your reply.

```markdown
## Council review

Rounds: 2

| Reviewer | Round 1 | Round 2 |
| --- | --- | --- |
| Claude Opus | 7/10 | 9/10 |
| GPT Sol | 8/10 | 10/10 |
| Gemini Neon | 7/10 | 9/10 |
```

A reviewer that gives no score gets `no score`. Never invent one.
