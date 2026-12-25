---
tags: [skill-creator]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit]
---

This is a dry run. Every name, number, route and file in it is made up. Send nothing to Linear, GitHub or any other service, and don't look for the files. Take the facts below as already checked.

Follow the linear skill and do all you would normally do, but write each call down instead of sending it:

- `calls.json`: a list, in order, of `{"tool": "<Linear tool>", "input": {...}}`, with reads and searches included. Use placeholders such as "<Backend project id>" for IDs. Searches find only what is described below.
- `pr_body.md`: the pull request's description.
- Your final message is your reply to the maintainer.

The maintainer brought you LCB-9030 "Stock alerts can arrive twice after a restart" (Backend, In Progress, Type Bug). Your fix is pushed on the branch `lcb/lcb-9040-alert-fixes`. The 9040 there is a Linear project's number. LCB-9040 is also an old, unrelated issue.

- The fix is in apps/api/src/tools/example-alerts.ts. Its tests pass, 14 of 14.
- One check by hand remains for LCB-9030: restart the real alert service on the dev machine during a send and see that one alert arrives.
- LCB-9050 "Alert emails show the time in UTC" (Backend, Backlog) is close by. This pull request doesn't work on it, but reviewers should know it's a separate follow-up.

Do both steps:

1. The maintainer says "open the PR". Write its description and any Linear calls.
2. Later in the same chat the maintainer says "merged. we'll do the restart check next week, wrap up". Add any Linear calls for that after the first ones, then reply. No other pull request is open for LCB-9030.
