---
status: accepted
date: Oct 27, 2026
---

# Claude writes the code; Ronny merges

Claude writes all code, one milestone per branch, Ronny merges; CI on GitHub Actions

**Why:** a reason was recorded only for running CI on GitHub Actions; none for the rest.

- “GitHub Actions runs tests, builds the site, and deploys to Vultr, keeping memory-heavy Next.js builds off the 4 GB server.” ([`docs/architecture.md`, “6. Cross-cutting concerns”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#6-cross-cutting-concerns))

**Changes:**

- Nov 4, 2026 (Ronny): `main` needs no approval before merging. Ronny still merges each PR himself, once CI passes; a pull request, CI passing, and no force pushes or deletions stay required.
- Nov 11, 2026 (Ronny): `main` is no longer protected. The repo moved to a free GitHub organization (for Blacksmith, decision 21), and the free plan has no branch protection on a private repo; Ronny chose not to pay for it. Nothing on GitHub stops a push to `main` or a merge with failing CI, so Claude never pushes to `main` directly and merges only as `docs/agents/workflow.md` says (until Nov 13, 2026 the page was `docs/agents/pull-requests.md`).
- Nov 11, 2026 (Ronny): Claude merges each ticket's PR into `main` once CI and Greptile's review have passed (decision 81). Ronny reads merged PRs when he can. One milestone per branch ends.
- Nov 13, 2026 (Ronny): Claude merges only after Ronny says "merge" in chat, with `npm run pr:merge <n>`, which refuses unless CI passed on the PR's last commit ([decision 83](0083-matts-workflow-one-pr-per-spec.md), `docs/agents/workflow.md`). One PR per spec replaces a PR per ticket; the Nov 11 line above about merging each ticket's PR no longer holds.
