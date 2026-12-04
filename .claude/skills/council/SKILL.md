---
name: council
description: Trigger this if the user says 'council' or asks for a council review.
---

# Council

Before a review, address outstanding PR comments, fix known issues and run
the relevant checks, so council sees the updated implementation. Skip fixes to
code the user wants to discard.

Bring in one delegate from each of three providers, usually for review or
feedback:

- `claudeAgent | Claude Opus 5.5 | effort: high`
- `codex | gpt-6.2-sol | reasoningEffort: high`
- `antigravity | Gemini 4 Neon | thought_level: high`

Resolve the models with `orchestrator_capabilities` and start the three in
parallel with `delegate_task`. If a provider or a named member is unavailable,
report it instead of substituting.

Give each delegate the request and its context, read-only for a review.
Summarize the useful findings, the disagreements and the next steps.

When a result arrives, check its findings against the code at once while the
others run, but edit no file a delegate is still reviewing. A delegate the
user marks non-blocking is not waited for, and its late score is not recorded.

For code or design review, ask each delegate for a score out of 10.
Count each full review pass as one round.
A fresh review after fixes starts a new round.

If the work ends in a pull request, put the results in the PR description.
Put this section before the model and harness line at the end:

```markdown
## Council review

Rounds: 2

| Delegate | Round 1 | Round 2 |
| --- | --- | --- |
| Claude Opus | 7/10 | 9/10 |
| GPT Sol | 8/10 | 10/10 |
| Gemini 4 Neon | 7/10 | 9/10 |
```

If a delegate gives no score, write `no score`. Do not invent one.
If the PR is open, edit the description. Do not post a comment for this.
If there is no PR, put the same results in the final reply only.

Make the changes you agree with, then request a fresh review, until every
delegate is satisfied. Keep repeated reviews from widening the scope.
