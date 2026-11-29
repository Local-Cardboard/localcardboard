---
status: accepted
date: Nov 29, 2026
---

# An MTGJSON ID listed twice links once when its listings agree, and its prices are withheld when they don't

A price run reads MTGJSON's card and token ID lists together. An MTGJSON ID listed more than once, in one list or both, links to its printing once when every listing names the same Scryfall ID. When its listings name different Scryfall IDs, it links to no printing: each of its TCGplayer prices is an odd record at its line in the price file ("different printings for one MTGJSON ID (…): …", naming the Scryfall IDs in order), counts toward decision 39's limit of 10, and is counted neither as linked to no printing (decision 98) nor as kept from before. Each printing it names keeps its stored market prices and their dates, unless another MTGJSON ID that names that printing alone gives it a price in the same file. The rule reads the ID lists alone, not the catalogue, so the result doesn't depend on which listing comes first or which printings are loaded. `--check` doesn't see a withheld price, as the save withholds it.

**Why:**

- Until then the ID lists' staging table was keyed by MTGJSON's ID, so one ID in both lists, or twice in one, failed the whole night with `duplicate key value violates unique constraint "mtgjson_identifier_staging_pkey"`, and no price changed. `--check`, which drains the rows without staging them, passed the same files. The application invariant audit of `main` at `0f6b6b06` found it, and its repair plan (D4) recommended this rule as the default: coalesce identical listings, and assign an ambiguous price to neither printing. Foreman's brief for D4 chose that default on Nov 29, 2026, for Ronny to review on the PR.
- Two listings that agree are one fact said twice. Stopping a night's prices for it gains nothing.
- Two that disagree give no way to tell which printing the price belongs to. Both lists are MTGJSON's, and neither outranks the other.
- Decision 39 already skips and lists a handful of records it can't use and stops past 10, as that many mean the format changed. A list that remaps many IDs trips the same limit.
- Measured Nov 29, 2026 on a copy of the full catalogue (110,861 printings), with 112,861 staged IDs and 150,239 staged prices, each run rolled back: the catalogue is read the same before and after, with 2 sequential scans and 11,740 index lookups per run. The new step is one more pass over the ID lists, 37 ms, or 80 ms with 1,744 IDs listed twice and 4 of them disagreeing. A whole save took about 1.8 seconds there.

**Considered options:**

- Rejected: keep the key, so one repeated ID fails the run. Every price waits for MTGJSON to fix one line.
- Rejected: the first listing staged wins. The price goes to a printing that may not be its own, and to which one depends on file order.
- Rejected: give the price to every printing named. At least one of them gets a price that isn't its own.
- Rejected: count a withheld price as linked to no printing (decision 98) instead of as an odd record. A few would pass unnoticed, and many would stop a run only past 1% of the file, where 11 odd records already stop it.
- Rejected: link the ID to whichever printing named is in the catalogue. The answer would change as the catalogue catches up, and a listing for a printing not loaded yet still names a second printing.
- Rejected: find repeated IDs in the reader, so `--check` sees them too. It would hold every ID in memory, about 110,000, where the reader streams them.

The costs:

- One more pass over the ID lists every run.
- A withheld price leaves its printings' stored prices to age until MTGJSON's lists agree again.
