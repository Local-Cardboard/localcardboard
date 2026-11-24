---
status: accepted
date: Nov 3, 2026
---

# Advanced search fills its boxes only from plain "and"

Advanced search fills its boxes only from searched terms joined by plain "and", outside brackets and outside any "or". Every other stretch of the search text stays exactly as the player typed it, and the popup never rewrites it. Which boxes it has, and what it does with several terms for one search word (`t:creature t:goblin`), are decided in M5

**Why:**

- Agreed with Ronny on Nov 3, 2026, in the grilling after the architecture review of M8's search code (candidate 3, "a form reading for advanced search"), before M5's designs exist, so the designs start from it.
- The search text holds the whole search (decision 73), so the player's own typing has to come through the popup unchanged.
- A popup that edits by search word alone changes what a search means. Run against `src/lib/search/writer.ts` on Nov 3, 2026: clearing goblin from `(t:goblin or t:elf) c:g` gave `(t:elf) c:g`, and setting the type to elf turned `t:creature t:goblin` into `t:elf`.

**Considered options:**

- Rejected: building the popup on the word-level edits made for display options (`setDisplayOption` and `clearDisplayOption` in `src/lib/search/display-options.ts`). Display options apply to the whole search wherever they sit, so these edits ignore "and" and "or".

**Changes:**

- Nov 23, 2026, corrected the names in the rejected option: #173 (Nov 4, 2026) moved the writer's `setTerm`, `addTerm` and `removeTerm` into `src/lib/search/display-options.ts` as `setDisplayOption` and `clearDisplayOption`. They still ignore "and" and "or": clearing `order:` from `(t:goblin or order:cmc) c:g` gives `(t:goblin) c:g`.
