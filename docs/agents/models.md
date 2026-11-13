# Which model does what

For the session that orchestrates a build. Agreed with Ronny on Nov 12, 2026 (#302; decision 82); Hydrogen added the same day (#342).

## Roles

| Role | Model | Job |
| --- | --- | --- |
| Orchestrator | Fable, at the effort Ronny sets for the thread | Briefs, watches diffs, integrates, answers reviews, merges. Writes no ticket code except small review fixes (`docs/agents/pull-requests.md`, "A fix of yours"). |
| Explorer | Sonnet 5.5 on high to read and report; Haiku 5.5 for plain lookups | Runs only when a ticket doesn't name its files. |
| Builder | Opus 5.5 on medium; on high for a migration, search grammar, timing or concurrency. Never below medium. | Builds one ticket test-first (`docs/agents/builder-brief.md`). Takes back review fixes too large for the orchestrator. |
| Tester | Sonnet 5.5 on medium; Opus 5.5 on medium for browser and motion checks | Didn't write the code. Runs the full suite and tries the ticket's own examples for real, and reports what it saw. Never edits code. |
| Sol (Codex) | `gpt-6.1-sol`, on high at most | Reviews only (`docs/agents/sol-review.md`): the ticket list once per milestone; each ticket before its PR opens; one read-only second opinion when work is stuck. Never builds. |
| Hydrogen (Antigravity) | `gemini-4-hydrogen`, thinking level high | Reviews only (`docs/agents/hydrogen-review.md`): each code ticket once, beside Sol, before its PR opens, from #320 on. No fix rounds, no last word. No merge waits on it. |
| Antigravity | `gemini-4-argon`, falling back to `gemini-3.8-flash` | A council seat only. No merge waits on it. |

- **Where the roles apply:** building tickets. Design sessions, grillings and doc PRs stay with Fable directly, with an explorer only when needed.
- **What Ronny sees:** he approves the ticket list once at the start, with each ticket's case count beside its estimate, and its model and effort; then one line per merged ticket, and questions only for feature, cost or outside-rule choices.
- **Source-reading fan-outs** keep their split: Sonnet reads, Opus takes the second look, the main session writes. The readers work from a copy of every source fetched beforehand, deleted files' history included, and return exact quotes with links and the part of the claim each quote covers; a script checks each quote word for word against the copy and drops what it can't find.
- **Watching a builder:** read its work in its worktree, not its thread: `git -C <worktree> log --oneline <base>..HEAD`, `git -C <worktree> diff <base>`, and `git -C <worktree> status --short` for files it hasn't added to git yet, which the diff leaves out; read those that matter. Look at natural stops (a wake, a message from Ronny, before the next ticket starts), and write to the thread when the work drifts from the ticket, the spec or the builder brief. Open the thread only to see why a builder is stuck.
- **A builder that stops at its size** (`docs/agents/builder-brief.md`, "Size"): open the PR for the cases it built, and file the cases left as a follow-up ticket in the same milestone, sized like any other; the PR body names it under "Decided". A ticket that was waiting on the stopped one and needs the cases left waits on the follow-up too: add it as a blocker (`docs/agents/issue-tracker.md`, "Blocking").
- **Hydrogen out of quota or unreachable:** the PR goes on with Sol alone, and the PR body says so. A Hydrogen finding the orchestrator turns down goes to Sol in the fix round, like an outside reviewer's; Sol keeps the last word.
- **Sol at its limit:** the review runs on a fresh Claude thread that has seen none of the work, where the bug review is Anthropic's `code-review`, and the PR body says so. No Codex credits are bought.

## Stuck ladder

1. A builder fails the same ticket twice.
2. Sol gives one read-only opinion.
3. Only if that doesn't fix it, a Fable helper on high takes the ticket.

Ronny is told each time the ladder moves a step. The orchestrator may also ask Sol for a second opinion on its own: one thread per problem, mentioned in the report.

## Tickets at once

Up to three. M13 (Nov 12, 2026) was the first milestone on these roles and ran at most two code tickets side by side, mostly one; Sol's quota was never reached and no timing check failed from load, though no motion check ran in it. A milestone whose tickets run timing checks starts at two, and goes to three once two of its tickets built side by side have passed their timing checks. A timing check that fails from load at three sends it back to two for the rest of that milestone. The real limits are Sol's quota (up to three threads a ticket), timing checks under load and Postgres's 20 connections, not memory. One full test run at a time.

## Council

- Only when Ronny says "council". For designs, prototypes and big decisions; not a ticket PR unless he says it on one.
- Seats: Claude Opus 5.5, Codex `gpt-6.1-sol`, Antigravity `gemini-4-argon`, each on high.
- Two rounds, a review and a re-check after fixes, unless he asks for another.
- A member that can't be reached is named, and the council runs with the other two.
- A council on an animation: every member reviews with Emil's `review-animations` skill (`SKILL.md` and `STANDARDS.md`) and reports in its format, score out of 10 on top.

tstack's `council` and `sol-loop` skills are not edited. Where they differ, this doc wins: the seats above, Sol on high at most, two rounds where `council` says "until all delegates are satisfied", and run with two where it says to report and stop.

## Starting a helper

Every helper with a model or effort of its own is started with T3 Code's `delegate_task`; the first call in a thread comes after one `orchestrator_capabilities` call, which lists the providers, models and options on this machine. A helper sees only its task text, so the brief names the files to read: the ticket, the spec sections, and the doc for its role. `npm run pr:brief -- <role> <ticket>` prints that opening with the worktree, base and diff command filled in (usage at the top of `src/tools/pr-brief.ts`); write the ticket's particulars under it.

A hook (`.claude/hooks/brief-guard.mjs`) stops a `codex` or `antigravity` task whose first paragraph isn't CLAUDE.md's graphify line, and an `antigravity` task that doesn't name `AGENTS.md`; `pr:brief` prints both.

| Helper | Target | Also |
| --- | --- | --- |
| Builder | provider `claudeAgent`, model `claude-opus-5-5`, option `effort` | `isolation: "worktree"`, role `implementation` |
| Tester | provider `claudeAgent`, model `claude-sonnet-5-5` (`claude-opus-5-5` for browser and motion checks), option `effort` | the builder's worktree by path; role `test` |
| Explorer | provider `claudeAgent`, model `claude-sonnet-5-5` to read and report, `claude-haiku-5-5` for plain lookups, option `effort` | role `research` |
| Sol | provider `codex`, model `gpt-6.1-sol`, option `reasoningEffort: "high"` | role `review`; one thread per review |
| Hydrogen | provider `antigravity`, model `gemini-4-hydrogen`, option `thinking_level: "high"` | role `review`; one thread per ticket, started with Sol's; everything it needs in the task text; it can't read Claude's scratchpad or a worktree outside the repository's folder, so `pr:brief hydrogen` makes it a review worktree inside the repository's folder to read and run tests in: remove it once Hydrogen has reported, with the line the brief prints |
| Antigravity | provider `antigravity`, model `gemini-4-argon` | role `review`; give its brief inline, it can't read Claude's scratchpad |

The orchestrator doesn't poll a helper: its completion wakes the thread. How T3 Code, Codex and Antigravity behave (what a helper can read, their limits, where each looks for skills) is in `docs/research/t3-code.md` and `docs/research/codex-and-antigravity.md`.
