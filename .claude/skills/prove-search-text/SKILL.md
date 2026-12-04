---
name: prove-search-text
description: Checks Local Cardboard's search text code (the reader, the writer, and setting or clearing a display option such as the sort or the in-stock switch) on every search text in a stated scope, not on chosen cases. Use before finishing any change to src/lib/search/reader.ts, writer.ts, display-options.ts or words.ts, when a control on a search screen rewrites the player's search, or when asked to prove the sort selector or in-stock switch can't change which cards a search finds.
---

# Prove the search text code

## What is checked, and why

The search screens' controls will rewrite the player's own search text: the sort selector and the "show cards no shop has" switch set or clear one display option, and advanced search writes a whole search from its parts (decision 73). A mistake there changes which cards a player's search finds, or how they are shown, without the player typing anything. Tests cover the cases someone thought of. This check covers every text in a scope.

It is `npm run prove:search-text` (`src/tools/prove-search-text.ts`). It runs the real functions; there is no separate model to keep true to the code.

**The tool.** The check builds every text of up to 4 pieces from a list of 43 pieces (3,500,201 generated texts). The pieces cover reader syntax and display options, including a zero-width space, which the reader reads as a space, a colour word (`c:`), whose value is plain text from a slash too, a non-breaking hyphen, which the reader reads as a hyphen, a lone X and a bare dot after a number word (`pow=x`, `pow=.`), which end its value as a number does, a stat's name after a stat and after another number word (`pow>tou`, `usd>tou`), which ends its value too, a quote right after a number word's comparison (`pow>"`), a quoted value it keeps even when empty, a word search doesn't know before `<` (`x<`), a name word up to the next space or bracket, a colon (`:`), which after a word's own makes a name word of two colons (`o::`), `direction:desc`, `prefer:oldest`, and `order:` with a quoted value and with a pattern, which text can follow with no space, and a bare slash between search terms (`a/a/`). The piece `order>""` checks that an edit keeps a name search that starts with a display option word (LCB-168). Clearing either runs the same checks as clearing `order:`: remove its terms, preserve the remaining search and display options, and leave the result alone on a second clear.

**The properties**, each with the harm it guards against:

| Property | In plain words | Harm if broken |
| --- | --- | --- |
| `reads-any-text` | The reader takes any text without an error, and each term's stretch of text lies inside the text, in order. | A search a player types crashes the page, or an edit lands on the wrong characters. |
| `writes-back-the-same` | A search written from its parts reads back as the same parts. | Advanced search hands the player a search that means something else. |
| `set-takes-effect` | After a display option is set, it is the one in effect: outside brackets, with no other term for it left. | The player picks a sort and the results don't change, or the search is refused. |
| `set-keeps-the-search` | Setting a display option leaves every other part of the search, and every other display option, as it was read, and adds no stretch the reader skips. | Changing the sort changes which cards are found, or warns about text the player didn't type. |
| `set-twice-is-once` | Setting an option that is already set changes nothing. | The text grows or shifts each time the page re-applies a control. |
| `clear-removes` | After a display option is cleared, no term for it is left. | The switch is off and cards no shop has still show. |
| `clear-keeps-the-search` | Clearing a display option leaves every other part of the search, and every other display option, as it was read, and adds no stretch the reader skips. | Turning a switch off changes which cards are found, or warns about text the player didn't type. |
| `clear-twice-is-once` | Clearing an option that is already clear changes nothing. | As for setting twice. |

"As it was read" compares meaning and typing, not characters: each remaining term's search word as typed, comparison, value, quoting and minus sign, and how the terms are joined and bracketed. A group left with one part counts as that part. What the reader skips, each a warning the player sees (a stray `)`, an empty `""`), is counted by its reason: after the edit no reason has more stretches than before. Closing what a text leaves open can lengthen a stretch skipped already, so its text is not compared: `"` is skipped as empty, and so is the `""` that setting a display option closes it to (LOC-123).

The option comparison allows a different effective direction when you edit `order:`, since the sort supplies the default direction. It also allows a change in whether extras are shown when you edit `unique:` or `include:extras`, since both can show extras. The term comparison still checks any explicit direction or extras term that the edit did not target.

## Coverage record

The scope and properties were last audited against `0a33003fa7d95b80a3198ec3c73c2d4c5a63a723`. At that audit, both scope records matched the ones committed in `d50321f19afe5322fb20c0286214abd0867ff193` (#799). Use `--check-record` for each scope to check whether its recorded inputs match your checkout.

`src/tools/prove-search-text-coverage.json` holds the coverage record: for each scope (`usual`, `deep`), the last run in which all eight properties held. The tool writes it; change it only by running the tool. An entry gives the run's `date`, what it checked (`pieces`, `maxPieces`, `texts`, `properties`, `knownBreaks`), and `inputsSha256`. The launcher builds the worker bundle once and hashes the same bytes it writes for every worker. The hash also includes the launcher code Node loaded, the Node major in `.nvmrc`, and the running Node major. esbuild removes comments and normalizes formatting in the bundle and launcher. The hash keeps executable syntax, names, and string contents. An edit to comments or formatting alone keeps the record current.

| Checked | File | Functions |
| --- | --- | --- |
| The reader | `src/lib/search/reader.ts` | `readAnyLength` and the `Reader` class. Display option edits also exercise `readSyntax` and `unclosedOf`. |
| The writer | `src/lib/search/writer.ts` | `writeSearch` |
| Display options | `src/lib/search/display-options.ts` | `setDisplayOption`, `clearDisplayOption`, `displayOptionsOf` |
| Which words are display options | `src/lib/search/words.ts` | `isDisplayOption`, `isSwitchOption`, `canonicalValue`, `treatTerm` |

- `--write-record` writes the scope's entry when every property holds, and leaves the other scope's entry as it was. A run with a `BROKEN` property writes nothing. With `--part` ("Run it"), it writes the part under `parts` instead, until the last part makes the entry.
- `--check-record` runs no proof: it compares the current inputs hash with the usual entry (with `--deep`, the deep entry). If the hash differs or there is no entry, it lists the inputs and exits 1. `npm test` checks the usual entry, so a change to the hash requires a new usual entry.
- `--inputs-hash` prints the hash alone, in about a tenth of a second. A run of a whole scope prints it too, as `inputs:`.

`prove-search-text-coverage.json` holds both a `usual` entry (3,500,201 texts of up to 4 of 43 pieces) and a `deep` entry (150,508,644 texts of up to 5 of 43 pieces).

## Run it

```sh
npm run prove:search-text                      # up to 4 pieces, 3,500,201 generated texts
npm run prove:search-text -- --deep            # up to 5 pieces, 150,508,644 generated texts
npm run prove:search-text -- --text '-(-or)'   # one text, every property
npm run prove:search-text -- --workers 4       # on 4 worker threads
npm run prove:search-text -- --deep --part 2/4 # the second of four parts of the deep scope
npm run prove:search-text -- --write-record    # the usual scope, recorded in prove-search-text-coverage.json if it holds
npm run prove:search-text -- --check-record    # whether the usual entry is for these files
npm run prove:search-text -- --inputs-hash     # the hash of the code the proof runs
```

The usual and deep scopes split the texts across worker threads, by default one for each available CPU (12 on this server, 2 on CI), and print the same counts and results with any number of workers. On Nov 27, 2026, with other sessions loading the server, the usual scope of 37 pieces took a median 18.8 s with 12 workers against 21.8 s with 8 before LOC-113, and that of 40 pieces 15 to 17 s, and that of 41 pieces 15.5 to 15.9 s in three runs at load averages of 1.4 to 5.5. `--text` checks one text directly.

A deep scope run, including a deep `--part`, takes the machine-wide heavy-run lock (decision 140). If another heavy run holds it, the prover names that run on stderr and waits for it to finish. On Nov 27, 2026, with other sessions loading the server, the 71,270,178 texts of 37 pieces took a median 521.9 s with 12 workers, against 674.5 s with 8 before LOC-113 (three interleaved runs a side), and the 105,025,641 texts of 40 pieces took 735 and 829 s in two runs, and the 118,752,606 texts of 41 pieces 662.7 to 672.2 s in three runs, with 11.8 to 11.9 of 12 cores busy. A deep run is mostly the reader and the display options module, which every property needs: on one thread they are 61% and 16% of its time, the tool's own code 9%. Holding the lock, it also waits for a deep proof or `bench:suggest` from a checkout that predates the lock, which it finds among this account's processes and names (LOC-186). While a deep run holds the lock, the lock file says how many of its units of work are done and when it should end, and a run waiting for the lock prints that (LOC-178). A run in such a checkout doesn't wait for this one: before starting one there, check `pgrep -af 'prove-search-text[.](mjs|ts) .*--deep|tools/suggest-[b]ench'` for work already running.

**In parts.** `--part k/n` checks part k of n of a scope (n up to its 1,850 units of work), every nth unit from the kth, so the parts share the costly ones alike and the n of them check each generated text of the scope exactly once, as a whole run does: a text two runs of pieces make, as `--` and `-` then `-` do, is checked once for each (`test/prove-search-text.test.ts`). With `--write-record`, a part in which every property holds is written under `parts` in `prove-search-text-coverage.json`, with the inputs hash; the run that completes every part of n on the same hash writes the scope's entry, with the parts' texts added up, and drops that scope's parts, as a whole run's entry does. A part with another inputs hash or a different n drops the parts held before it. Use it when a whole `--deep` run may not fit before a command is stopped (a background command here is stopped after two hours). Parts that finish together take turns at the record, each holding a lock file beside it (`prove-search-text-coverage.json.lock`) while it reads and rewrites it, so none is lost. Use `--check-record --deep` to list the deep parts still to run.

Run the usual scope before finishing any change to the inputs hash. Run `--deep` once before a change to the reader's rules or to `deletions`, `edit` or `append` in the display options module goes for review. It needs no database and no network. `npm test` runs no full-scope proof, only `--check-record` plus small `--text` and interrupt checks. CI runs the usual scope when a change touches `src/lib/search/`, `src/lib/scryfall/languages.ts` or this tool, and fails on a `BROKEN` line; a pass there doesn't replace `--deep`.

**Several PRs at once.** When several PRs change the files the proof runs at the same time, the agent coordinating them can run `--deep` once on the combined final state instead of once per PR. After each PR's head passes its own checks, merge every head onto `main` in a scratch checkout (taking either side of a `prove-search-text-coverage.json` conflict) and run `npm run prove:search-text -- --deep --write-record` and `--write-record` there. That deep run proves the combined code. Check each head's `--inputs-hash` against the run's `inputs:` before using the record. As each PR lands in sequence, each intermediate PR still commits a fresh usual entry for its own rebased head (`npm run prove:search-text -- --write-record`) so `npm test` stays green on every merge; only the final landing PR, whose complete `--inputs-hash` matches the scratch merge, commits the merge's `deep` entry in `prove-search-text-coverage.json`. If a change after the scratch merge changes the inputs hash, run a new merge and a new `--deep` proof.

Each property prints as `holds`, `known` or `BROKEN`. The run exits 1 when any property is `BROKEN`. The expected result is all eight holding, exit 0.

## Reading a result

A `BROKEN` line gives the count and up to five failures. It shows unknown failures before known failures, shortest by text length first within each group.

```
"-(-or": read as [name] or, written as "or", which reads as nothing
```

Read it as steps: the reader reads `-(-or` as the name word `or` (a minus sign outside the brackets undoes the one inside); the writer writes that as `or`; the reader takes `or` alone for a connector with nothing beside it, so the search is empty.

Decide which it is before changing anything:

- **A bug in the code.** The shortest text, run by hand, does what the line says, and the property's plain-words promise is one the code's own comments make. Reproduce it with `--text`, then report it with the text, the steps and the harm. Fix it only when the task is to fix it.
- **A change that was meant.** The task changed a rule on purpose (say, set now keeps a second term). Then the property is out of date: change it in `PROPERTIES` and its check, in the same PR, and say so in the PR description. Never loosen a property only because it fails.
- **A mistake in the check.** The line describes a difference that isn't one in meaning. Two have been made and fixed: comparing a term's stretch of text, which takes in the brackets around a lone term, so `(a` and `(a)` looked different; and the same for the lists of replaced and bracketed terms. Compare with `termKey`, never with a slice of the text. A third: comparing the bracketed and replaced terms with their own minus signs, which the reader moves onto a term left alone in its brackets; they are compared without it.

## Known breaks

A break that is reported and not yet fixed is listed in `KNOWN` in the tool, as a pattern for the texts that break the property. Its line prints as `known` on every run and doesn't fail the run. Add a pattern only after the break is reported to Ronny, with the date, and keep it as narrow as the break; remove it in the PR that fixes the code. A pattern is never a way to make a run pass.

`KNOWN` is empty: none is open. Three were found on Nov 18, 2026 and fixed in PR #468:

1. **A minus sign undone by a minus sign before its brackets** (`writes-back-the-same`). The writer wrote `-(-or)` as `or`, an empty search; it now writes a term whose text alone doesn't read back as it the way it can only have been typed, `-(-or)`.
2. **A bracketed display option with no space beside it** (the six set and clear properties). Clearing `order:` in `a(order:cmc)b` gave `ab`, one name word; a deletion that would bring two characters together now leaves a space.
3. **A switch inside brackets with a minus sign before them** (`set-keeps-the-search`, `clear-keeps-the-search`). `-(include:unstocked order:cmc)` read as "show cards no shop has" on, and `-(include:unstocked)`, which taking `order:` out leaves, as off, because the reader puts the minus sign on a term left alone in its brackets. Both now read as off. Search refuses either text, a display option being inside brackets, so no result changed.

## When the code changes

- **A new rule in the reader** (a new character that starts or ends a part, a new shorthand, a new connector): add a piece to `PIECES` that triggers it, with a comment naming the rule. Each piece increases the number of texts. Check the run time after expanding the list.
- **A new display option, or a new kind** (a second switch option): add it to `SETS` and `CLEARS`, a piece that spells it, and its line in `optionsBesides` and `inEffect`, which say what the option owns among the display options in effect.
- **A changed promise** (what set or clear keeps or removes): change the property's wording in `PROPERTIES`, its check, and the table above together.
- In a scratch checkout, make one small break in the changed code and check for `BROKEN` on the property that guards it. A property that never turns red can pass even when the code is broken. For example, make clearing `direction:` also remove the rest of `a direction:desc`, or make clearing `prefer:` also remove the rest of `a prefer:oldest`. Run each with `--text`, restore the code in the scratch checkout, and compare with a clean run. Past checks caught edits that joined neighbours, skipped terms inside brackets, or wrote brackets that changed the search.
- After the last edit that changes the inputs hash, run `npm run prove:search-text -- --write-record` and commit `prove-search-text-coverage.json`. When the change needs `--deep` ("Run it"), run `--deep --write-record` too, or once on the merge of several PRs ("Several PRs at once").

## What it does not cover

- Texts longer than the bound, or with characters outside the pieces: other letters, digits, tabs, line breaks, non-Latin text, emoji, escapes inside a pattern, and the quote marks `“` and `’`, which the reader reads as it reads `”` and `‘`. A pass says nothing about them.
- Whether the reader reads a text the way Scryfall does. The reader is checked only for taking any text and for where its stretches lie. A reader that dropped the `a` of `cn:8a` passed this check; the reader's tests and `npm run side-by-side` are what compare with Scryfall.
- Spacing. Set and clear promise to leave the player's spacing alone, but for a space left where a deletion would join two characters or a rewritten term would run on into the text after it; the check compares meaning and typing, not spaces.
- `display:`, setting `prefer:`, and setting values beyond those in `SETS`.
- The generated scope uses `direction:desc` and `prefer:oldest`. Use `--text` to check an alias such as `dir:desc`, an alternate comparison such as `prefer=oldest`, or bracket adjacency such as `t:a(direction:desc)a`.
- The generated scope uses colon forms of `include:`. Use `--text 't:a include=unstocked'` to check the edit properties for a non-colon form. `test/display-options.test.ts` checks that those forms leave the switches off and that set and clear still rewrite them. `test/search-display-options.test.ts` checks the search warnings for those forms (#786).
- The proof exercises `unclosedOf` through edits that pass whole texts or in-range integer positions. `test/prove-search-text.test.ts` compares rounded, negative, and clamped prefix bounds with `readAnyLength(text.slice(0, end))` (#799). The same test file checks that edits preserve paired brackets on its two-piece scope and additional cases.
- The search engine, the database, and how results are sorted: `npm test`, `npm run search -- --every-word` and the `verify-localcardboard` skill.
- The 1,000-character limit (`readSearch`); the check calls `readAnyLength`.
