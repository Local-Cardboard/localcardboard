---
status: superseded by 0083
date: Nov 11, 2026
---

# Each ticket goes into `main` through its own PR, which Claude merges

Every ticket is built on its own short-lived branch made from `main`, and goes into `main` through its own PR. The PR says `Closes #<ticket>`, sits in the ticket's GitHub milestone and is labelled `build`, unless it changes only Markdown: such a doc PR has no label and no review of ours. Claude merges it, squashed, with `npm run pr:merge`, which first checks what the merge needs against the PR's last commit: CI passed; each outside reviewer (decision 78) has read the PR at least once and every finding has a reply; on a ticket PR, a review of ours (Sol's, decision 82) has read every commit made after the last outside read; Ronny's "ok", on a PR that changes what a player or shop sees; the PR is not behind `main` in a file it changes; no question is waiting on Ronny in any open PR; and no stray closing words. A raw `gh pr merge` is denied in the project settings. Ronny reads merged PRs when he can, and asks for a revert or a fix if he wants one. A milestone is the set of issues in its GitHub milestone, not a branch, and it is done only when Ronny says so: its last PR bumps the version when the milestone changed what runs in production (decision 36) and closes the milestone's plan issue, and the GitHub milestone is closed on his word. Before the site is deployed (M6), an unfinished screen on `main` reaches no player; after launch, a screen stays hidden from players until its milestone is done. M6 settles how. How a session does each step is in [`docs/agents/pull-requests.md`](https://github.com/Local-Cardboard/localcardboard/blob/dd8fb1a/docs/agents/pull-requests.md), as it stood before decision 83.

**Why:**

- Ronny, Nov 11, 2026: "if our PR's are 30k lines and 1k is too much, its probably worth taking a closer look at and readjusting our workflow". He chose this flow, and chose that Claude merges.
- A milestone's single build PR grew to about 30,000 lines (decision 78) and stayed open for days or weeks. The sources Ronny asked for, read on Nov 11:
  - Google's code-review guide: "100 lines is usually a reasonable size for a CL, and 1000 lines is usually too large", because small changes are "reviewed more quickly", "less likely to introduce bugs", "easier to merge" and "simpler to roll back" ([Small CLs](https://google.github.io/eng-practices/review/developer/small-cls.html)).
  - Trunk-based development: a branch "should only last a couple of days" ([Short-lived feature branches](https://trunkbaseddevelopment.com/short-lived-feature-branches/)).
  - Martin Fowler: every developer merges into the mainline "at least daily", and "every commit is verified in a reference environment" ([Continuous Integration](https://martinfowler.com/articles/continuousIntegration.html)).
- Our tickets are already about 300 lines each (CLAUDE.md), so each ticket's PR is a reviewable size.
- `main` has no branch protection on the free organization plan (decision 8), so nothing enforces CI before a merge. Claude merges only after `gh pr checks` shows CI passed, and passes the commit it checked to `gh pr merge --match-head-commit`, so a later push can't slip in unchecked.

- CodeRabbit, Nov 11, 2026: Ronny added it as a second reviewer on a 14-day trial (to about Nov 25), to see whether it catches what Greptile doesn't, and decided a ticket's PR waits for both. At the trial's end he decides whether to keep it; Claude reminds him then, with what only CodeRabbit caught (`docs/agents/pull-requests.md`).

**Considered options:**

- Rejected: Ronny merges every ticket PR. That's several a day while a milestone is being built, and the build stalls whenever he's away.
- Rejected: keeping one branch and PR per milestone. That's what produced the 30,000-line PRs.
- Rejected: stacked PRs, each ticket's branch built on the one before it. A ticket that depends on another waits until that one merges, which takes CI plus Greptile, about 10 minutes. Stacking would save that wait but add rebases after every merge.

**Changes:**

- Nov 12, 2026 (Ronny, spec #311; written in #325): the merge rule was "CI and both outside reviews on the same last commit", checked by hand with `gh pr checks` and merged with `gh pr merge --match-head-commit`. It is now the list above, checked and merged by one script, because of Nov 11 (spec #311, "Problem Statement"): each fix push bought another review of both kinds, and Ronny typed "green" four times to get finished PRs merged after the session had stopped looking at them. Added with it: Ronny's "ok" as a label on a PR that changes what players or shops see; no merge while a question waits on him; a late idea is a new ticket, never "that is complete"; and only Ronny calls a milestone done.
- Nov 13, 2026, replaced by decision 83 (Ronny, plan #402, spec #404): one PR per spec, from one branch, opened as a draft with its first ticket; small work with no spec is its own small PR. Claude merges only after Ronny says "merge", with a command whose one check is CI on the PR's last commit. The readiness check's other conditions, Ronny's "ok" label and the CodeRabbit trial are gone. A milestone still groups its issues (decision 75).
