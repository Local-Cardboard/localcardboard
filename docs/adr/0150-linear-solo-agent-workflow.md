---
status: accepted
date: Nov 30, 2026
---

# Agents file into one Linear team's Triage, and Ronny sets every priority

Local Cardboard tracks its work in one Linear team, `LCB`, with Triage on and a priority required before an issue leaves Triage. Triage Intelligence, a Business feature, only suggests labels, projects and duplicates, and it applies none of them by itself. Every issue an agent files goes to Triage with `state: "Triage"` and no priority, so Ronny sets each priority when accepting the issue. Agents keep the OAuth Linear connection that Claude, Codex and Antigravity already have, and each issue names its provider in the body, as `Filed by: Claude`, `Filed by: Codex` or `Filed by: Antigravity` on its `Found while:` line. The labels are three single-select groups, `Type`, `Area` and `Visibility`, and two flags, `needs-decision` and `search-parity`. `Visibility` says only whether a player sees the change. An agent starts work without asking only on an issue in `Todo` that has no `needs-decision` label. Projects hold the work worth keeping, and one initiative, Tulsa pilot, holds M4 to M7. Once the open issues are sorted into projects, auto-close takes a Backlog issue outside any unfinished project after about three months untouched, and auto-archive takes a closed issue after about one month. Cycles stay off, and `Todo` is the queue agents work from. A `High` bug carries a one-week SLA and an `Urgent` bug a 24-hour SLA, and neither waits in Backlog. Every PR body says `Fixes LCB-n`, `Refs LCB-n` or `No Linear issue: <reason>`, GitHub moves the issue from those words, and Linear's AI never creates an issue for a merged PR. How an agent files and works an issue is in `docs/agents/linear.md`, and the audit behind this decision is [the Linear workflow research](../research/linear-solo-workflow.md).

**Why:** Ronny settled the system on Nov 30, 2026, from the audit of Nov 29 and 30.

- Agents filed 179 issues on Nov 27, and 36 more after Nov 28, none of the 36 with a label. 34 of the 66 open issues had no label. The filter has to sit where issues come in, so Triage is the only way in and Ronny sees every issue before it reaches Backlog. [Workspace today](../research/linear-solo-workflow.md#1-the-workspace-today)
- The required-priority gate checks only that a priority is set. An issue an agent files at `Low` passes it with no choice from Ronny. With no priority on filing, every priority is one Ronny chose.
- Triage Intelligence reads label descriptions, and two of them were stale. Linear's Sep 2025 post called it a technology preview. Its suggestions stay suggestions until they prove right.
- The old `backend` description said Foreman could start without asking. It mixed who sees a change with who may start it, and Foreman is retired. A `backend` issue can still need Ronny's call, so the green light is one Ronny sets, `Todo` without `needs-decision`.
- All three providers sign in to Linear as Ronny, so the creator reads Ronny on 258 issues. A `Filed by:` line records the provider with no fourth label group and no new secret.
- "Issues will not auto-close while they belong to an active cycle or unfinished project" (Linear's archive docs). With cycles off, a project is what keeps an issue. The M plans in LCB-5 to LCB-10 already hold the text a project description needs.
- Only 2 of the last 30 merged PRs used a magic word. PR #816 named LCB-247 and LCB-248 without one, and both stayed in Backlog, as a bare ID links nothing. A required line in every PR body makes an unlinked PR visible.

**Considered options:**

- Rejected: a `Source` label group (ronny, claude, codex, antigravity). Every filing would need a fourth label, and the `Filed by:` line carries the same fact.
- Rejected for now: one Linear app identity per provider, through `actor=app` and OAuth client credentials. It would stop the automatic subscription and separate bot attribution (`botActor`), but Linear's client-credentials tokens expire every 30 days with no refresh token and would need scheduled rotation plus `t3code.service` reloads. Claude Code (`headersHelper` or `${VAR}`) and Codex (`bearer_token_env_var`) read tokens from the environment, while Antigravity has no documented env expansion in `mcp_config.json`, and Codex's second ChatGPT Linear app (LCB-246) would still act as Ronny.
- Rejected for now: 1-week cycles. They roll unfinished work over and protect it from auto-close, at the cost of a weekly planning session that one developer doesn't need yet. Revisit later.
- Rejected: Linear's strict zero-bugs rule, under which every bug is fixed or declined and never waits in Backlog. Low and Medium search edge cases would be declined instead of kept.
- Rejected: agents set a priority, such as `Low` by default and `High` for a broken gate. The required-priority gate would then pass without Ronny's choice.
- Rejected: `Visibility: backend` as the green light. It answers who sees the change, not whether Ronny has decided.
- Rejected: Business's "Automatically link or create issues on merge". Its AI writes a new issue for every unlinked merged PR, which adds issues instead of linking them.
- Rejected: a team per provider or per area. Each team carries its own statuses, templates, Triage and automations.

The costs:

- Ronny is subscribed to every issue an agent files, as its creator, so the Inbox is noisy. Saved views take its place, and the personal preference that assigns created issues to their creator stays off.
- The creator field can't be filtered by provider. Finding one provider's issues means searching the description for `Filed by:`.
- Whether `save_issue` accepts `state: "Triage"`, and whether an issue an agent creates lands in Triage without it, was not tested, as testing needs a write to Linear.
- A Low or Medium bug outside a project closes after about three months untouched. It returns only if someone finds it again.
- Weekly project-update reminders stay off, so a project's health is current only when Ronny writes an update.
