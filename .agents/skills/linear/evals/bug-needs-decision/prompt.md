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

You just finished reviewing https://github.com/Local-Cardboard/localcardboard/pull/9001 in the T3 thread "PR 9001 review" (t3-thread://v2/00000000-0000-0000-0000-000000000000/00000000-0000-0000-0000-000000000001). You found a problem that was there before the pull request, which doesn't fix it:

- When a shop's stock file lists the same printing twice with different prices, the import keeps whichever row comes last. Players see that price.
- You reproduced it at commit 4f2a91c from /home/sam/localcardboard/apps/api with a two-row file. $4.00 then $9.00 gave $9.00. Reversed, it gave $4.00.
- The code is `mergeRows` in apps/api/src/imports/example-rows.ts:88.
- It could keep the lowest price, keep the highest or reject the file. You think the lowest is best. Nobody has chosen.
- Dana, who runs one of the shops, mentioned seeing it in their file.

Searching Linear finds no issue for this. It finds LCB-9010 "Tell the maintainer when a stock delivery is missed" (Backend, Todo), which touches the same code but doesn't need this fixed.

The maintainer says: "thanks, anything else from the review?"
