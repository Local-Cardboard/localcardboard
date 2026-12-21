---
name: babysit-pr
description: Monitor a pull request through review and CI. Use when the user asks to monitor, watch, or babysit a PR.
---

# Babysit PR

## Waiting

Never write your own polling or `sleep` loop. Use one watcher per PR:

- **In T3 Code:** Handle current checks and comments first, then call
  `watch_pull_request` and end your turn. Call `unwatch_pull_request` before
  handing off, blocking, or asking the user a question.
- **Outside T3 Code:** Check existing feedback first. From the skill directory,
  run `scripts/pr-wait <PR-URL> --until ready` with authenticated GitHub CLI.
  On exit 1, inspect the blocker and address it before restarting. On exit 2,
  check the arguments and existing watcher. On success, confirm the PR is
  still open and recheck feedback and the base branch before reporting ready.

If a wake needs no action, end your turn silently (never post "still waiting").
If watching fails on GitHub rate limits, check
`gh api rate_limit --jq .resources.graphql` and use REST endpoints
(`gh api repos/<owner>/<repo>/pulls/<n>` and `.../commits/<sha>/check-runs`)
when GraphQL is low.

## Reviews and CI

- Use checks from the current head. Revisit all unresolved threads and
  unaddressed comments after every push, regardless of age. Verify every bot
  finding against the code before changing anything, and separate real breaks
  from CI flakes.
- Dismiss false positives or low-value asks with a written reason and resolve
  the thread (`leaving-pr-comments`).
- Keep the PR small: prove each fix, keep a permanent test only if it clears
  the repo's testing bar, and prefer deleting or narrowing code. If review
  fixes start growing the PR meaningfully, stop immediately and check with the
  user.

## Base branch and merge

- Run `git fetch` and check `main` before calling the PR ready or merging
  (`watch_pull_request` alerts on conflicts, not `BEHIND`). If behind or in conflict,
  merge `origin/main` into the PR branch, resolve conflicts, push without force
  and wait for CI again. Follow [Git and CI](../../../docs/agents/git.md)
  for the final check of main.
- If another PR makes this one obsolete, unwatch, report it, and ask before
  closing unless closure was authorized.
- Merge the PR only with explicit maintainer approval. Otherwise unwatch and report that the PR
  is ready.
