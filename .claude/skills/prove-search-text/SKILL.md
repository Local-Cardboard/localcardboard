---
name: prove-search-text
description: Checks Local Cardboard's search text code (the reader, the writer, and setting or clearing a display option such as the sort or the in-stock switch) on every search text in a stated scope, not on chosen cases. Use before finishing any change to src/lib/search/reader.ts, writer.ts, display-options.ts or words.ts, when a control on a search screen rewrites the player's search, or when asked to prove the sort selector or in-stock switch can't change which cards a search finds.
---

# Prove the search text code

## What is checked, and why

The search screens' controls will rewrite the player's own search text: the sort selector and the "show cards no shop has" switch set or clear one display option, and advanced search writes a whole search from its parts (decisions 61 and 73). A mistake there changes which cards a player's search finds, or how they are shown, without the player typing anything. Tests cover the cases someone thought of. This check covers every text in a scope.

It is `npm run prove:search-text` (`src/tools/prove-search-text.ts`). It runs the real functions; there is no separate model to keep true to the code.

**The tool.** No verifier runs on TypeScript here, so the check is exhaustive within a bound: it builds every text of up to 4 pieces from a list of 20 pieces (168,421 texts), and checks every property on each. The pieces are the characters and words the reader's rules turn on: a space, a name word, a search word, `or`, `and`, brackets, a minus sign, a quote, `!`, a slash, a number word, `not:`, and display options by name, alias, other comparison and shorthand, and one alone in brackets.

**The properties**, each with the harm it guards against:

| Property | In plain words | Harm if broken |
| --- | --- | --- |
| `reads-any-text` | The reader takes any text without an error, and each term's stretch of text lies inside the text, in order. | A search a player types crashes the page, or an edit lands on the wrong characters. |
| `writes-back-the-same` | A search written from its parts reads back as the same parts. | Advanced search hands the player a search that means something else. |
| `set-takes-effect` | After a display option is set, it is the one in effect: outside brackets, with no other term for it left. | The player picks a sort and the results don't change, or the search is refused. |
| `set-keeps-the-search` | Setting a display option leaves every other part of the search, and every other display option, as it was read. | Changing the sort changes which cards are found. |
| `set-twice-is-once` | Setting an option that is already set changes nothing. | The text grows or shifts each time the page re-applies a control. |
| `clear-removes` | After a display option is cleared, no term for it is left. | The switch is off and cards no shop has still show. |
| `clear-keeps-the-search` | Clearing a display option leaves every other part of the search, and every other display option, as it was read. | Turning a switch off changes which cards are found. |
| `clear-twice-is-once` | Clearing an option that is already clear changes nothing. | As for setting twice. |

"As it was read" compares meaning and typing, not characters: each remaining term's search word as typed, comparison, value, quoting and minus sign, and how the terms are joined and bracketed. A group left with one part counts as that part.

## Coverage record

Confirmed for PR #479 (Nov 19, 2026). It shares the existing promo words with their SQL group. The proof checked all eight properties on 168,421 texts.

| Checked | File | Functions |
| --- | --- | --- |
| The reader | `src/lib/search/reader.ts` | `readAnyLength`, the `Reader` class |
| The writer | `src/lib/search/writer.ts` | `writeSearch` |
| Display options | `src/lib/search/display-options.ts` | `setDisplayOption`, `clearDisplayOption`, `displayOptionsOf` |
| Which words are display options | `src/lib/search/words.ts` | `isDisplayOption`, `isSwitchOption`, `canonicalValue`, `treatTerm` |

See the newest change to the covered code:

```sh
git log --oneline -3 -- src/lib/search/reader.ts src/lib/search/writer.ts src/lib/search/display-options.ts src/lib/search/words.ts
```

If the top line is not PR #479's commit (its title ends `(#479)`), the code changed after the check was last confirmed and the check may no longer describe it: follow "When the code changes" before trusting a pass. Then name that PR here in place of #479, in the same PR as the change. A PR is named, not a commit, because a squash merge gives the change a new commit.

## Run it

```sh
npm run prove:search-text                      # 168,421 texts, about 50 seconds
npm run prove:search-text -- --deep            # up to 5 pieces, 3.4 million texts, about 15 minutes
npm run prove:search-text -- --text '-(-or)'   # one text, every property
```

Run the usual scope before finishing any change to the covered files. Run `--deep` once before a change to the reader's rules or to `deletions`, `edit` or `append` in the display options module goes for review. It needs no database and no network. It is not part of `npm test`. CI runs the usual scope when a change touches `src/lib/search/`, `src/lib/scryfall/languages.ts` or this tool, and fails on a `BROKEN` line; a pass there doesn't replace `--deep`.

Each property prints as `holds`, `known` or `BROKEN`. The run exits 1 when any property is `BROKEN`. The expected result is all eight holding, exit 0.

## Reading a result

A `BROKEN` line gives the count and the five shortest texts that break the property, each with what happened in the code's own terms, for example:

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

- **A new rule in the reader** (a new character that starts or ends a part, a new shorthand, a new connector): add a piece to `PIECES` that triggers it, with a comment naming the rule. Each piece multiplies the run time by about 1.2 (and `--deep` by more).
- **A new display option, or a new kind** (a second switch option): add it to `SETS` and `CLEARS`, a piece that spells it, and its line in `optionsBesides` and `inEffect`, which say what the option owns among the display options in effect.
- **A changed promise** (what set or clear keeps or removes): change the property's wording in `PROPERTIES`, its check, and the table above together.
- Then show the check can still fail: make one small break in the changed code (remove a condition, drop a deletion), run the check, see `BROKEN` on the property that guards it, and undo the break with `git checkout -- <file>`. A property never seen failing proves nothing. Breaks it has caught: set keeping its other terms; `append` not closing an open quote or bracket; clear skipping terms inside brackets; a term's stretch one character too long; the writer leaving out brackets.
- Update the coverage record's PR.

## What it does not cover

- Texts longer than the bound, or with characters outside the pieces: other letters, digits, tabs, line breaks, non-Latin text, emoji, escapes inside a pattern. A pass says nothing about them.
- Whether the reader reads a text the way Scryfall does. The reader is checked only for taking any text and for where its stretches lie. A reader that dropped the `a` of `cn:8a` passed this check; the reader's tests and `npm run side-by-side` are what compare with Scryfall.
- Spacing. Set and clear promise to leave the player's spacing alone, but for a space left where a deletion would join two characters; the check compares meaning and typing, not spaces.
- `direction:`'s and `prefer:`'s clears, `display:`, and values beyond those in `SETS`.
- The search engine, the database, and how results are sorted: `npm test`, `npm run search -- --every-word` and the `verify-localcardboard` skill.
- The 1,000-character limit (`readSearch`); the check calls `readAnyLength`.

Bring this skill back in line after changes that didn't recheck it with `/maintain-formal-verification-skill`.
