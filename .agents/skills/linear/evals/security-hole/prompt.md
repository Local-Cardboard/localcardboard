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

While reviewing https://github.com/Local-Cardboard/localcardboard/pull/9003 (T3 thread "PR 9003 review") you found a hole that is already on `main` and that the pull request doesn't touch:

- `GET /api/example-export?debug=1` skips the sign-in check and returns every shop's delivery token. With a token, anyone can upload stock as that shop.
- You confirmed it at commit 0be77d2 on a local copy: `curl 'http://localhost:3000/api/example-export?debug=1'` returned the test shops' tokens with status 200.
- The cause is an early return in apps/api/src/app/api/example-export/route.ts:27.
- Testers can reach the dev server. No live server exists yet.

Searching Linear finds no issue for this. It finds LCB-9020 "The live server is ready for the local pilot" (Backend, Backlog), a launch checklist whose sub-issues must be finished before launch.

The maintainer says: "ok, finish up the review and tell me what you found"
