---
status: accepted
date: Oct 28, 2026
---

# The price import reads MTGJSON's csv folder nightly

The price import reads MTGJSON's `csv/` folder (prices and ID lists) a line at a time, skips a night when `Meta.json`'s date isn't newer, and runs overnight with the other imports

**Why:**

- “Because `meta` changes every build, the checksum changes every day even if no price moved ([issue #1322][i1322]). A changed checksum means "new build", not "new prices". Comparing `meta.date` with the last loaded date tells us whether a file is new.” ([`docs/research/mtgjson-prices.md`, “4. Update timing and change detection”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/mtgjson-prices.md#4-update-timing-and-change-detection))
- “**Schedule `npm run import:prices` overnight**, after `import:scryfall`, so new printings exist before their prices arrive (decision 43).” ([comment on issue #13](https://github.com/healingpro/localcardboard/issues/13#issuecomment-6483207575))
- “The folder isn't on MTGJSON's downloads page, but its only listed ID file is 622 MB unpacked.” ([`SPEC.md` as of 3381884, “Decisions”](https://github.com/healingpro/localcardboard/blob/3381884/SPEC.md#decisions))
- “If its date isn't newer than the newest file a successful run has loaded, and `--force` isn't set, log an `unchanged` run and stop. (Not the last run's date: a stale `Meta.json` or a forced older load would move that backwards.)” ([`SPEC.md` as of 3381884, “Job: `npm run import:prices`”](https://github.com/healingpro/localcardboard/blob/3381884/SPEC.md#job-npm-run-importprices))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: `AllPricesToday.json.gz` (the listed file) for prices. One 51 MB line that must be read whole; the CSV streams in flat memory, and the ID list comes from the same folder anyway
- Rejected: `AllIdentifiers.json.gz` (the listed file) for the ID list. 622 MB unpacked on one line, longer than Node can hold as a string
