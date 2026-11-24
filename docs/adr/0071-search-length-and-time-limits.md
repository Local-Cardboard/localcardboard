---
status: accepted
date: Oct 29, 2026
---

# Limits on search length and running time

A search may be up to 1,000 characters (the limit Scryfall's API docs state, though its search answers longer ones, #632); one still running after 5 seconds is stopped and the player is asked to narrow it, so one search can't slow the shared server

**Why:**

- “The query may be up to 1,000 Unicode characters” ([`docs/research/scryfall-search.md`, “2. The grammar”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#2-the-grammar))
- “so a slow search stops itself without touching imports or other searches.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As Ronny, I want one slow search unable to slow the shared server for everyone else.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want a search still running after 5 seconds stopped, and to be asked to narrow it, so that I'm not left waiting.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
