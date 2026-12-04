---
name: prove-search-text
description: Checks Local Cardboard's search text code (the reader, the writer, and setting or clearing a display option such as the sort or the in-stock switch) on every search text in a stated scope, not on chosen cases. Use before finishing any change to src/lib/search/reader.ts, writer.ts, display-options.ts or words.ts, when a control on a search screen rewrites the player's search, or when asked to prove the sort selector or in-stock switch can't change which cards a search finds.
---

# Prove the search text code

The sort selector and the in-stock switch rewrite the player's own search text, and advanced search writes a whole search from its parts (decision 73). A mistake there changes which cards a search finds without the player typing anything. Tests cover the cases someone thought of. `npm run prove:search-text` checks every text in a scope against the real functions.

`src/tools/prove-search-text.ts` holds the pieces, the properties and their promises in `PROPERTIES`, the flags and the coverage record's format. Read it before a run.

## When to run what

- Run the usual scope before finishing any change to the code the proof runs, then write the usual record and commit it. `npm test` fails when the record no longer matches the code.
- Run `--deep` once before a change to the reader's rules, or to how the display options module deletes, edits or appends, goes for review. A deep run takes the machine-wide heavy-run lock (decision 140) and waits for any other heavy run.
- After adding a rule, make one small break in a scratch checkout and check that the property guarding it turns `BROKEN`. A property that never turns red passes broken code too.

## Reading a `BROKEN` line

Decide which of three it is before changing anything:

- **A bug in the code.** The shortest text, run by hand with `--text`, does what the line says, and the property's promise is one the code's own comments make. Report it with the text, the steps and the harm. Fix it only when the task is to fix it.
- **A change that was meant.** The task changed a rule on purpose. The property is out of date: change it and its check in the same PR, and say so in the PR description. Never loosen a property only because it fails.
- **A mistake in the check.** The line describes a difference that isn't one in meaning. Past ones compared a stretch of text, which takes in the brackets around a lone term, or compared minus signs the reader moves. Compare parsed terms, never slices of the text.

## Known breaks

A reported, unfixed break goes in `KNOWN` in `src/tools/prove-search-text.ts` as a pattern for the texts that break the property. It prints as `known` and doesn't fail the run. Add one only after Ronny has the report, with the date, and keep it as narrow as the break. Remove it in the PR that fixes the code. A pattern is never a way to make a run pass. `KNOWN` is empty today.

## Several PRs at once

When several PRs change the proof's inputs together, run `--deep` once on their combined final state instead of once per PR. Merge every head onto `main` in a scratch checkout, run the deep and usual scopes there with `--write-record`, and check each head's `--inputs-hash` against the run's `inputs:` line. Each intermediate PR still commits a fresh usual record for its own rebased head, so `npm test` stays green on every merge. Only the last PR, whose inputs hash matches the scratch merge, commits the deep record. A later change to the inputs hash needs a new merge and a new deep run.

## What it does not cover

A pass says nothing about these:

- Texts longer than the bound, or with characters outside the pieces: other letters and digits, tabs, line breaks, non-Latin text, emoji, escapes inside a pattern, and curly quote marks.
- Whether the reader reads a text the way Scryfall does. The reader's tests and `npm run side-by-side` compare with Scryfall.
- Spacing. The check compares meaning and typing, not spaces.
- `display:`, setting `prefer:`, values outside the scope, aliases such as `dir:desc`, and non-colon forms such as `include=unstocked`. Check those with `--text`.
- The search engine, the database and result order. `npm test`, `npm run search -- --every-word` and the `verify-localcardboard` skill cover them.
- The 1,000-character limit, because the check calls the reader below it.
