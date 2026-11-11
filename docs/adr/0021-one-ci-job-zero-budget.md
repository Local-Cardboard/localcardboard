---
status: accepted
date: Oct 27, 2026
---

# One CI workflow and job, with a $0 Actions budget

CI: one workflow and one job with cost guardrails, required on `main`, Actions budget $0 with stop usage

**Why:**

- “The old attempt at this project used about 11,500 Actions minutes in October 2026, around $48 billed. That came from many jobs per push, a 13–17-minute test suite, Docker image builds and several sessions pushing at once. Every rule below exists to stop that happening again.” ([`SPEC.md` as of 1c8831b, “CI”](https://github.com/healingpro/localcardboard/blob/1c8831b/SPEC.md#ci))
- “an earlier attempt at this project spent about $48 of Actions minutes in a month.” ([`CLAUDE.md`, “Workflow”](https://github.com/healingpro/localcardboard/blob/136b21d/CLAUDE.md#workflow))
- “A required check that a filter skips waits forever, which would block docs-only PRs.” ([`SPEC.md` as of 1c8831b, “CI”](https://github.com/healingpro/localcardboard/blob/1c8831b/SPEC.md#ci))

**Changes:**

- Nov 11, 2026 (Ronny): CI moves to Blacksmith's runners, on its free 3,000 minutes a month, which are counted in 2-CPU minutes; the job runs on the 2-CPU runner so they last longest. Still one workflow and one job. The $0 GitHub Actions budget no longer covers the runs; Blacksmith bills on its own, and has spending alerts but no hard stop. Blacksmith works only for GitHub organizations, so the repo moves from Ronny's account into the `Local-Cardboard` organization, on GitHub's free plan.
