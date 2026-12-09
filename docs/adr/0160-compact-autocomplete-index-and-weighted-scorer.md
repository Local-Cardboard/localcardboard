# Compact autocomplete index and weighted scorer

Name suggestions now come from compact index tables of names, name words and typo keys, which each Scryfall import rebuilds. A weighted scorer ranks what those tables find. It replaces the trigram candidates of [decision 138](0138-autocomplete-finds-names-through-gin-trigram-indexes.md) and the ranking rules of [decision 154](0154-autocomplete-match-quality.md). The trigram candidates missed hard typos and slow prefixes. On the autocomplete hill climb's held-out texts, the score rose from 0.818 to 0.981 on the current-card texts and from 0.908 to 0.982 on the long-tail texts. On the 209 golden texts it rose from 0.976 to 0.996. Postgres and the search daemon read the same candidate lists and rank them with the same scorer, so they give the same answer.

## Considered Options

- **Keep the trigram candidates and tune their thresholds.** Hard typos fell below the trigram bar before ranking, so no ranking change could bring them back.
- **Port the winning hill-climb prototype's own index as it stands.** It reads names in index order and stops early, so its lists depend on visit order. One SQL statement can't reproduce that order, so Postgres and the daemon would answer differently.
- **Run the new engine in the daemon only.** Postgres would keep the old answers whenever the daemon is down, so a player's suggestions would change with the search path.

## Consequences

- Each candidate list is the first N names, in name-rank order, that pass a filter one SQL statement can state. `src/db/search/suggest-candidates.ts` reads the lists from Postgres, and the daemon reads the same lists from its snapshot. `src/lib/search/suggest-rank.ts` ranks them on the Postgres side, and `searchd/src/suggest/rank.rs` is its line-by-line port. On 4,702 texts against a real catalog copy (Dec 9, 2026), no text differed in mode, names, confidence or the cards it reads.
- Measured on 16 cores (Dec 9, 2026), a suggestion takes 15 µs at p50, 132 µs at p95 and 253 µs at most inside the daemon. The trigram engine took 97 µs, 261 µs and 3,720 µs. Over HTTP, `npm run bench:suggest` takes 0.7 ms at p95 through the daemon, and 5.8 to 7.4 ms with Postgres alone. The suggest sections add 4.27 MiB to a 74 MiB snapshot.
- Deploy in this order: `npm run db:migrate` to build the index tables, then `npm run searchd:snapshot` without `--socket` to write an LCBNAT04 snapshot, then restart the daemon. With `--socket`, the running LCBNAT03 daemon refuses to reload the new file, so the command exits non-zero even though it wrote the file. The new daemon refuses an older snapshot, and Postgres answers until the new one loads.
- A printed name and an acronym match say `fuzzy` on the wire, even when they match the text exactly.
- More typos are confident, such as "brainstrom" and "blance".
- Suggest no longer sets a trigram threshold in its transaction. The card name trigram indexes no longer serve suggest.
- The scorer lives in two places. Change `src/lib/search/suggest-rank.ts` and the daemon's rank files together. `test/search-daemon.test.ts` compares the daemon with Postgres on many texts, and `test/suggest-rank.test.ts` pins the scorer's rules.
