---
status: accepted
date: Oct 29, 2026
---

# M8 builds the search engine, not the pages

M8 (search, #23) builds the search engine, tested as "search text in, cards out": typo-forgiving name matching ("did you mean"), reading a search into its parts and writing parts back out as search text (what advanced search stands on), and a command for trying searches. It builds no page: M5 builds the first page, the advanced search popup's look and boxes, and the as-you-type suggestion list

**Why:**

- “As a player, I want a "did you mean" suggestion when my name search finds nothing because of a typo, so that `lightening bolt` still gets me to Lightning Bolt.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As the advanced search popup (M5), I want to read a search into its parts and write parts back into search text, so that the popup fills itself from the bar and writes into it.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
