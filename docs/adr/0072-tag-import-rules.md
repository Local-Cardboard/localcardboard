---
status: accepted
date: Oct 29, 2026
---

# The tag import works like the other imports

The tag import works like the other imports: it skips files no newer than the last loaded, checks shapes, allows up to 10 odd records (decision 39), each a whole tag line, and its safety brake stops a run that would remove more than 5% of a file's stored tags or taggings. Each file loads on its own, all or nothing. Removed tags and taggings are deleted, every tagging is stored whether or not we hold its card, and weights and annotations aren't kept. The shape check also accepts the `null` lists Scryfall's Tags page allows

**Why:**

- “As Ronny, I want the tag import to skip files no newer than the last loaded, so that it doesn't repeat work.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As Ronny, I want the tag import to fail loudly on a format change, skip and list up to 10 odd records, and stop when more than 5% of taggings would be dropped (its safety brake), so that one bad file can't wipe out tag search.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))

**Changes:**

- Nov 1, 2026, widened (Ronny, [grilling of #45](https://github.com/healingpro/localcardboard/issues/45#issuecomment-6563503265)): the brake counts removed tags as well as taggings, per file, since broad tags such as `sacrifice-matters` have no taggings of their own; added what an odd record is, separate files, deletion, what is stored, and the documented `null` lists
