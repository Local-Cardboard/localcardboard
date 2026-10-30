---
status: accepted
date: Oct 29, 2026
---

# Search is checked by tests and against Scryfall's counts

Search is checked two ways: tests on hand-made cards for every search word, in CI; and, before the build PR is marked ready, about 100 test searches run against the full card file and compared with Scryfall's counts from the same day, each difference explained in a note in `docs/research/`

**Why:**

- “As Ronny, I want about 100 test searches compared with Scryfall's counts from the same day, each difference explained in a research note, before the build PR is marked ready (decision 67), so that I know where and why we differ.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “It runs once before the build PR is marked ready, and its note is the evidence. CI stays one workflow and one job (decision 21).” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
