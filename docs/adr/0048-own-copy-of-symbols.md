---
status: accepted
date: Oct 29, 2026
---

# Set and card symbols from our own copy

Set symbols and card symbols are shown from our own copy, downloaded from Scryfall, which asks this for set symbols, by the nightly Scryfall import, fetching only new or redrawn symbols; card images stay linked directly (decision 4) until the §9 question is settled. Built in M5, which decides where the files are kept and how pages get them

**Why:**

- “Hotlinking this image isn’t recommended, because it may change slightly over time. You should download it and use it locally for your particular user interface needs” ([`docs/research/scryfall-card-data.md`, “3. Sets”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#3-sets))
- “Set-symbol links carry a `?timestamp` that changes when Scryfall redraws one, and 38 sets use `default.svg`.” ([comment on issue #12](https://github.com/healingpro/localcardboard/issues/12#issuecomment-6490357653))
- “Against: about 10–11 GB for `grid` + `thumb` images, a first download of about 220,000 files, and one more nightly job. Decision 4 stands until then” ([`docs/architecture.md`, “9. Open questions”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#9-open-questions))

**Changes:**

- Nov 4, 2026, settled where the download runs (Ronny, in the grilling after the whole-repo architecture review): in the nightly Scryfall import, which already fetches the set list and card symbols with their download links, so one job, one run-log entry and one alert cover it
