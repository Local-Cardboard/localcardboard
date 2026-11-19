---
status: accepted
date: Oct 27, 2026
---

# Dependabot for security updates only

Dependabot security alerts and security-update PRs only; no routine version-update PRs

**Why:** not recorded in the repo or its PRs.

**Changes:**

- Nov 19, 2026, narrowed by decision 86: the repository has no `package-lock.json` now, only `bun.lock`. Dependabot does not make security-update PRs for Bun, and GitHub may raise alerts only for the direct dependencies in `package.json`. CI's `bun audit` step checks every installed package in their place.
