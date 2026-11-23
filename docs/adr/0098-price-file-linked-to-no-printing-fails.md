---
status: accepted
date: Nov 23, 2026
---

# A price run that links more than 1% of the file's TCGplayer prices to no printing fails

A price run changes nothing and fails when more than 1% of the price file's TCGplayer prices, and at least 10, link to no printing through MTGJSON's ID lists, unless a person reruns it with `--allow-missing`. It is decision 45's brake counting what the run can store rather than what the file holds, and like decision 53's check it applies to the first run too.

**Why:** Decisions 45 and 53 count the file's TCGplayer rows, so a whole price file with short, empty or mismatched ID lists stored nothing new and still succeeded (#562). Measured Nov 23, 2026 on a copy of the full card database with 149,166 prices, through `import:prices` with a stand-in for MTGJSON's files built from those prices (#562's comments): with the ID lists cut to their header lines, every price kept its old date and the run logged a success, and the whole lists published later that day were skipped as unchanged.

- A normal night: the four MTGJSON builds loaded from Oct 29 to Nov 4, 2026 (15 successful runs, 12 of them reloads of the last build) each left 2 to 5 of about 155,000 rows linked to no printing (at most 0.003%).
- The smallest whole-list failure: MTGJSON's token ID list carries the prices of printings with a token, double-faced token or emblem layout, 1,744 of the 149,166 (1.2%). With that list empty, 1,749 of 149,171 rows linked to no printing (1.17%), which 1% stops.
- A catalogue behind MTGJSON's: the three builds after the first added 103 to 328 prices each (at most 0.2%), so a catalogue a few nights behind still loads.
- The 10 rows matter only for a small file, such as the tests' 37 rows, where 1% is less than one row.

**Considered options:**

- Rejected: comparing the prices linked to a printing with the last successful run's, at decision 45's 5%. A first run has nothing to compare with, and an empty token list takes away only 1.2%.
- Rejected: decision 45's 5% for this share. It lets an empty token list through.
- Rejected: 0.5%. It would stop every price when the catalogue is two or three busy nights behind.
- Rejected: failing only when no price links, as decision 53 does for an empty file. Short lists would still pass.

The costs:

- The brake runs after the prices are applied, in the run's transaction, so a stopped run does the work and rolls it back.
- `--check` still can't see it, as linking prices needs the catalogue.
