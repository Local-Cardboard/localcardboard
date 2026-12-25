---
name: babysit-pr
description: Monitor a pull request through review and CI. Use when the user asks to monitor, watch, or babysit a PR.
---

# Babysit PR

## Waiting

Use one T3 Code watcher per PR. Never write your own polling or `sleep` loop.
Read current PR state, checks, unresolved review threads and `main`'s latest
`ci.yml` run in one request with [`tools/pr-status.mjs`](../../../tools/pr-status.mjs)
(`tools/pr-status.mjs <pr>` or `--main`); it omits PR comments and review
bodies; read those with `gh pr view <pr> --comments`. Handle anything due
before calling `watch_pull_request` and ending your turn. Call
`unwatch_pull_request` before handing off, blocking, or asking the user a
question. When waiting from the shell without `watch_pull_request`, use
`gh event listen --resource <pr-url> --event com.github.pull_request.review.submitted.v1,com.github.pull_request.state.changed.v1,com.github.pull_request.check_suite.status.changed.v1 --timeout 30m`
instead of polling, and read the PR once it is listening.

If a wake needs no action, end your turn silently (never post "still waiting").
If watching or `tools/pr-status.mjs` fails on GitHub rate limits, check
`gh api rate_limit --jq .resources.graphql` and use REST endpoints
(`gh api repos/<owner>/<repo>/pulls/<n>` and `.../commits/<sha>/check-runs`)
when GraphQL is low.

## Reviews and CI

- Greptile reviews once when the PR opens. After a push, verify fixes
  against the original review without waiting for another Greptile run.
- Use CI checks from the current head. Revisit all unresolved threads and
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
- Squash-merge the PR only with explicit maintainer approval. Otherwise
  unwatch and report that the PR is ready.
