---
tags: [skill-creator]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit]
---

This is a dry run. Every name, number, route and file in it is made up. Send nothing to Linear, GitHub or any other service, and don't look for the files. Take the facts below as already checked.

Follow the linear skill and do all you would normally do, but write each call down instead of sending it:

- `calls.json`: a list, in order, of `{"tool": "<Linear tool>", "input": {...}}`, with reads and searches included. Use placeholders such as "<Backend project id>" for IDs. Searches find only what is described below.
- Your final message is your reply to the maintainer.

During a review of https://github.com/Local-Cardboard/localcardboard/pull/9002 (T3 thread "PR 9002 review") you listed four leftovers for the maintainer:

1. A comment in apps/api/src/lib/example-patterns.ts:41 says "three" where the code uses four. You read both at commit 77ab310.
2. `formatExample` in apps/web/src/lib/example.ts:12 is exported but nothing uses it. You searched the whole repository at 77ab310.
3. The nightly import might run twice if the live server restarts during it. You only suspect this from reading the code. Testing it needs the live server, which doesn't exist yet.
4. `npm run example:check` prints its success line twice. You ran it at 77ab310 and saw it.

None of them affects players. Searching Linear finds nothing about any of them.

The maintainer says: "file the nits"
