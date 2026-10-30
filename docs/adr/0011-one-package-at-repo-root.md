---
status: accepted
date: Oct 27, 2026
---

# One npm package at the repository root

One npm package at the repo root (`src/app`, `src/db`, `src/imports`, `src/lib`); split into workspaces when an iOS app starts

**Why:** “Shared logic goes in `src/lib` so a later split into workspaces is mechanical.” ([`SPEC.md` as of 1c8831b, “Repository layout”](https://github.com/healingpro/localcardboard/blob/1c8831b/SPEC.md#repository-layout))
