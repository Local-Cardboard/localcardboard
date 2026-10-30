---
status: accepted
date: Oct 28, 2026
---

# Printings are never deleted; a safety brake on missing ones

Printings, sets and symbols are never deleted; missing ones get `missing_since`; a run that would mark more than 1% (and at least 5 rows) of a table missing changes nothing and fails, unless a person reruns it with `--allow-missing`

**Why:** “Scryfall removed them; we keep them only so stock never points at nothing.” ([comment on issue #12](https://github.com/healingpro/localcardboard/issues/12#issuecomment-6480358921))
