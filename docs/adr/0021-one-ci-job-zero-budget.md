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
- Nov 18, 2026 (Ronny, after an audit of CI's runs): the cost rule ("one workflow, one job, ask before adding anything") becomes a bar: a PR's CI answers in under 5 minutes at p90, and a month stays inside Blacksmith's 3,000 free minutes. The rule came from the $48 month on GitHub's runners; on Blacksmith's 2-CPU runner at $0.004 a minute, Nov 12 to 18 used 694 minutes over 246 jobs, 23% of the month's in seven days, and over 150 runs the job's median was 182 s and its p90 254 s. It stays one job, now for a measured reason: each job is billed rounded up to a whole minute, and splitting lint, typecheck and build out would save about 30 s of wall time for about a minute more billed a run. The runner stays at 2 CPUs: test files take turns on one database and kept 0.78 cores busy, so a bigger runner buys nothing until they run in parallel. Still no path filter. The Next.js build cache step stays: the audit proposed deleting it, and without it the build took 12 s on CI against 2 s with it (one run each, #470). The Nov 11 entry dates the move; the workflow itself moved to Blacksmith on Nov 12 (#308).
- Nov 18, 2026 (Ronny, the same day, after test files were made to run in parallel in #473): the runner stays at 2 CPUs, now from a trial. With each Vitest worker on its own database, the Test step fell from 203 s to 78 s and the whole job from 263 s to 119 s on the 2-CPU runner (the runs on `main` just before and after #473). One run of the same code on the 4-CPU runner took 59 s for Test and 111 s for the job (#475): 8 s sooner, and both are billed 2 minutes, which the 4-CPU runner counts as 4. On two cores, more than two workers were no faster (81 s, 80 s and 82 s for 2, 3 and 4 workers, #473), so 2 CPUs give about half the old Test time and no more. Each figure is one run.
- Nov 21, 2026 (Ronny, keeping the repo private with no merge queue): every PR runs the full suite, a docs-only one included. The rule is that the full suite runs before anything reaches `main`, and with no merge queue a PR's own run is the only one before it merges. Until now a change to only `*.md` or `docs/` skipped lint, typecheck, migrate, Test and Build and ran only the tests that read Markdown; that step and the `test:docs` script are gone. The search text prover is still chosen by path. The cost: about 200 more runner minutes a month, about 2,500 of Blacksmith's 3,000 free ones, so still $0; and a docs-only PR goes from about 25 to 40 s push to finish to about 80 s, the same as a code PR (both inferred from samples of recent runs). A merge queue would run the full suite before `main` itself, and the shortcut could then come back for PR runs.
