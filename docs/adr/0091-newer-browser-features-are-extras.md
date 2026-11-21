---
status: accepted
date: Nov 21, 2026
---

# The site works in Safari 16.4, Chrome 111 and Firefox 128; a newer browser feature is an extra

The site must work in Safari 16.4, Chrome 111 and Firefox 128 and later. A feature that is Baseline Widely available (in Chrome, Edge, Firefox and Safari for at least 30 months) is used freely, with no fallback. A feature that is only Baseline Newly available (in the current version of all four) may be used only as an extra: without it a player can still do the same thing, less smoothly. A feature with limited availability, in an origin trial or in one browser only is not used.

**Why:** Ronny chose it on Nov 21, 2026, when Modern Web Guidance (decision 90) brought guides to features older browsers lack and no rule said which were safe. A player has to be able to search, read stock and reach a shop on whatever phone they own; polish may differ. Safari updates only with iOS, so a player on an older iPhone keeps an older Safari. The floor is not a new choice: Tailwind v4 (decision 88) already needs those versions ([compatibility](https://tailwindcss.com/docs/compatibility)), and Safari 16.4 shipped in March 2023.

**Considered options:**

- Rejected: Widely available features only. It gives up view transitions, anchor positioning and the like for every player, to protect the few who would only have missed an extra.
- Rejected: the latest browsers only. Simpler code, but a function can break on an older iPhone.

The costs:

- A Newly available feature is built and checked twice: with it, and without.
- Nothing enforces the rule but the reviewer. The guides state each feature's status, and the skill tells an agent to read it.
