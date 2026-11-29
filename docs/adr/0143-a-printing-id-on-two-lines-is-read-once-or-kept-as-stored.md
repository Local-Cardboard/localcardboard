---
status: accepted
date: Nov 29, 2026
---

# A printing ID on more than one line is read once, or kept as stored when its lines differ

The Scryfall import reads a printing ID that the card file has on more than one line once when every such line that passes its checks would store the same data, which is the JSON the import keeps of it (prices and purchase links aren't kept, so they don't count), and counts each later line as `repeated`. When two such lines would store different data (a paper line and a digital-only line included), or one line with the ID fails its checks while another passes, the ID gets one odd record (decision 39), at its first line that passed and naming a line that disagrees, besides one for each of its lines that failed: its stored row in `card_printing` or `digital_printing` stays exactly as it was, one already marked missing stays missing, and an ID never stored is not added. The same lines in any order give the same rows, counts and odd records, line numbers aside, and `--check` reads them as the run does.

**Why:**

- Before, two lines with one printing ID that both passed their checks broke the staging table's primary key, so the whole Scryfall run failed, and every night after it until Scryfall fixed the file. The import audit of Nov 28, 2026 found it (counterexample 2), and the invariant repair plan made it decision D3.
- The plan's recommended default, which this change's brief set: lines that store the same thing collapse, and lines that conflict keep a stored printing under decision 39 rather than fail the file. Decision 39 already keeps a skipped record's stored row as it was, and 10 odd records already mean a changed format, so one more kind of odd record needs no limit of its own.
- Equal is judged on what the import stores. Prices and purchase links are dropped before staging, so two lines that differ only there store the same row, and the merge's own change check compares `data`, which is that JSON.
- Neither of two differing lines is known to be the right one, and which comes first is chance. Keeping the stored row decides the same way in either order, and a person sees the ID in the run's odd records.
- A line that fails its checks beside one that passes is the same disagreement. Before, the passing paper line was applied anyway (the save's `ON CONFLICT DO NOTHING` kept it), though decision 39 says the skipped record's row is left as it was, while a digital-only one kept its stored row. Both now keep it.
- The reader streams into `COPY`, so a line is staged before a later line can show that its ID disagrees. The save puts each odd ID's stored row in place of whatever was staged for it, so the order of the lines changes nothing stored.
- `--check` has no database, so the reader, not the save, finds the printing IDs whose lines disagree. It keeps the first line of each printing ID that passed its checks, a number per ID. Only when an ID shows up on a second line does it read the file again once it is done, and then it compares SHA-256 digests of what that ID's lines would store. Most nights no ID repeats, and the file is read once. On the Nov 1, 2026 card file (120,019 lines, none repeated) `--check`'s heap peaked at 44 MB, against 34 MB before and the 256 MB limit (decision 35), and the reading took as long as before (medians of 20.8 and 20.6 s over 5 paired runs). With every line of that file twice, the import loaded it with 120,019 lines repeated and no odd record, its heap peaking at 95 MB.

**Considered options:**

- Rejected: fail the run on any printing ID on two lines. One stray line would stop every night, which decision 39 exists to prevent.
- Rejected: apply the first or the last of the lines. The result would hang on line order, and neither line is known to be right.
- Rejected: stage every line and compare in SQL. `--check` couldn't report it, and the staging table would lose the primary key the merge joins on.
- Rejected: keep a digest of each printing ID's data while reading, and decide in one reading. It took `--check`'s heap peak on the Nov 1 file to 61 MB and its reading from 20.4 to 22.3 s (medians of 6 paired runs), on every night, for a question most nights' files never raise.
- Rejected: judge equal as `jsonb` does, with keys in any order. If two lines ever wrote one printing's keys in different orders, nothing would be lost: the ID is kept as stored and listed.
- Rejected: SHA-1 or a shorter digest. Two different lines whose digests matched would be read as one, and the digest is worked out only for the lines of a printing ID that repeats.

The costs:

- A line number for each printing ID while the file is read, about 10 MB of heap on the Nov 1 file.
- A night with a repeated ID reads the file twice. With every line twice, `--check` took 83 s instead of 47.
