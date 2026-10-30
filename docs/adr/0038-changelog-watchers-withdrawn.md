---
status: withdrawn
date: Oct 28, 2026
---

# Daily changelog watchers (withdrawn)

Every outside data source gets a daily changelog watcher

**Why:** why it was proposed was not recorded in the repo or its PRs. Why it was withdrawn:

- “**Withdrawn by Ronny after the build:** low risk, and not worth the setup. On the home server, a scheduled session would also have run the start-up hook (switch to `main` and pull) in the shared folder, mid-build. Format changes are still caught by G2 the night they ship, and reported by G3.” ([`SPEC.md` as of 5f14bad, “Decisions”](https://github.com/healingpro/localcardboard/blob/5f14bad/SPEC.md#decisions))
- “Ronny judged it low risk and not worth the setup.” ([PR #17](https://github.com/healingpro/localcardboard/pull/17))

**Changes:**

- Oct 28, 2026, withdrawn the same day: not worth the setup for the risk. Format changes fail loudly through shape checks (decision 39), and M7's import alert reports failed runs
