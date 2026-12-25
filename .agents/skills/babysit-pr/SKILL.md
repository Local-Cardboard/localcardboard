---
name: babysit-pr
description: Monitor a pull request through review and CI. Use when the user asks to monitor, watch, or babysit a PR.
---

# Babysit PR

## Waiting

Use one T3 Code watcher per PR. Never write your own polling or `sleep` loop.
Handle current checks and comments first, then call `watch_pull_request` and
end your turn. Call `unwatch_pull_request` before handing off, blocking, or
asking the user a question.

If a wake needs no action, end your turn silently (never post "still waiting").
If watching fails on GitHub rate limits, check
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

- If the PR conflicts with `main`, merge `origin/main` into its branch, resolve
  the conflicts, push without force and wait for CI again. A branch that is only
  behind needs no update.
- If another PR makes this one obsolete, unwatch, report it, and ask before
  closing unless closure was authorized.
- Add the PR to the [merge queue](../../../docs/agents/git.md#merging-through-the-queue)
  only with explicit maintainer approval, and keep watching until it lands or the
  queue removes it. Otherwise unwatch and report that the PR is ready.
