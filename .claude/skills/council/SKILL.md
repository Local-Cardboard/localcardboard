---
name: council
description: Trigger this if the user says 'council'.
---

<!-- Our copy of tstack's council skill (t3dotgg/tstack, skills/council/SKILL.md, Nov 13, 2026), changed as Ronny set it in plan #402 and spec #404: only on his word, two seats, a written target, no limit on rounds, a line to him after each round. Keep tstack's wording elsewhere, so a new tstack version can be compared. -->

# Council

A council runs only when Ronny asks for one, for code and design alike. Never
start one on your own.

Before an audit, address outstanding PR comments, fix known issues, and run
relevant checks. Give council the updated implementation; do not defer known
fixes until reviews return. If the user wants to discard the implementation
and explore new ideas, skip fixes to code being replaced.

Bring in two delegates to help with the user's request, usually for review
or feedback: Claude Opus 5.5 and GPT Astra (`gpt-6-astra`), each at high
reasoning effort. If the user's instructions name other council members, use
those.

In T3 Code, use `orchestrator_capabilities` to resolve the models, then
`delegate_task` to start one delegate per model in parallel. Elsewhere, use
the harness's subagent tools. If a member is unavailable, report it instead of
substituting. A delegate that fails (an error, a timeout, a model out of
quota) is reported to Ronny once and not relaunched
(`docs/agents/workflow.md`, "Calls made without asking"); ask him whether to
go on with the other.

Give each delegate the request and relevant context. For review or feedback,
keep their work read-only. Write the whole brief into each delegate's task:
delegates from other providers can read only the project folder and
`~/.t3/userdata/attachments`, not your scratchpad or `~/.claude`, so put any
file they need in one of those two. Collect their responses and summarize the
useful findings, disagreements, and recommended next steps.

## The target

Every brief states the written target the delegates judge against. A finding
outside it is out of scope: list it as a follow-up for Ronny, and do not fix
it in the council.

- **Code:** the ticket or the spec. Fill in `docs/agents/review-brief.md` for
  each delegate, but not its "Stopping" section, which ends a ticket's review:
  a council stops only when both delegates agree.
- **Design:** only after Ronny has seen the look. The target is the behaviour
  list he agreed (`docs/agents/design.md`, "Designing a component") plus
  Emil's standards. The look itself is his: a delegate does not judge it, and
  a finding about it goes to Ronny.

A design brief asks the delegate to run Emil's skill, never to read a copy of
it: `review-animations` for motion, `ui-review` for anything else. Both come
from Emil's plugin, installed for Claude and Codex. `review-animations` runs
only when asked by name, so start the brief with the skill's command and put
the question after it (`/emil:review-animations <question>` for Claude,
`$emil:review-animations <question>` for Codex). A delegate that could not run the
skill has failed.

## Rounds

Do not wait idle. When a result arrives, check its findings against the code
at once and decide what to fix while the other delegate runs. Do not edit
files while a delegate still reviews the same checkout. If the user's
instructions mark a delegate as non-blocking, do not wait for it; treat a
late result as feedback and do not record its score.

For a code review, ask each delegate for a score out of 10. For a design
review, record the verdict Emil's skill gives (Block or Approve; Blocked,
Approve with changes or Ship it).
Count each full review pass as one round.
A fresh review after fixes starts a new round.
There is no limit on rounds. After each round, send Ronny one line saying what
is still open.

If the work ends in a pull request, put the results in the PR description.
Put this section before the model and harness line at the end:

```markdown
## Council review

Rounds: 2

| Delegate | Round 1 | Round 2 |
| --- | --- | --- |
| Claude Opus | 7/10 | 9/10 |
| GPT Astra | 8/10 | 10/10 |
```

If a delegate gives no score, write `no score`. Do not invent one.
If the PR is open, edit the description. Do not post a comment for this.
If there is no PR, put the same results in the final reply only.

If you agree with their recommendations, make the changes and request a fresh
review after. Continue this process until both delegates agree the target is
met: for code, both say APPROVE with no blocker or should open; for design,
both give the skill's passing verdict (Approve, or Ship it).

Do not let repeated reviews result in scope creep. It is your job to fight to
keep scope limited.
