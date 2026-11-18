# Coding standards

For the Standards reviewer in `/code-review`, at review time. Each rule is a judgement call; a rule a tool can check belongs in ESLint or a test instead. Each rule says where it was agreed.

## Imports

- **Reuse the shared import code.** A new import builds on what the Scryfall and MTGJSON imports share (agreed Oct 28, 2026; PR #19):
  - `runImportCommand` in `src/imports/command.ts`: the command line (`--check`, `--force`, `--allow-missing` for a nightly import; one optional file path and no flags for a file loaded by hand, the shop file), one database connection, and what every import prints of its run's outcome: a failed run as one line and exit 1, each share the brake let through, then peak memory
  - `src/db/staging.ts`: temporary staging tables, the import connection (`ImportDb`), which carries its own way to stage rows (a `Stager`): `COPY` on real Postgres, inserts on PGlite, and `drainRows`, the stager `--check` passes, which reads every row and keeps none
  - `OddRecordList` and `describeOdd` in `src/lib/odd-records.ts`: a reading's odd records, which stop the run when an 11th is added; one limit, one message
  - `parseOrThrow` in `src/lib/parse.ts`: shape checks
  - the import run, `runImport` in `src/db/import-run.ts`: runs one source (`ImportSource`: find its file, read it into the stager it is given, save its snapshot, and save what it refreshes from an unchanged file) from start to finish, with the freshness check, staging, the one transaction, the run log's rows, failure rows and peak memory, and returns one outcome. Every import runs through it, the shop file included. Beside it: the run log's read side (`lastSucceededCount`); the freshness check's own read stays inside it
  - the safety brake, `safetyBrake` in `src/lib/safety-brake.ts`: takes each share a run would take away, the source's limit in `BRAKE_LIMITS` and `--allow-missing`, inside the run's transaction; it stops the run with one message, logging the shares as `brakeStopped`, or returns those it let through for the run's row as `brakeOverridden`, which the command prints with `describeLetThrough`
  - `createHttpClient` in `src/lib/http-client.ts`: our User-Agent, retries and checked downloads; `withDownloadFolder` beside it, a folder to download into that is removed after

  Flag an import that writes its own version of any of these.

- **Follow the import decisions** in `docs/adr/`, and cite the number when code departs from one: 33 (never delete; the safety brake), 34 (log every run, failures too), 35 (stream from disk into `COPY`, one transaction, capped memory), 36 (our User-Agent), 39 (shape checks; odd records), 46 (HTTP 429).

- **The usage comment keeps up with its script.** Each `src/imports/<name>.ts` opens with a comment saying what it loads, when it runs, and each flag with when a person uses it; `docs/agents/commands.md` sends agents there instead of listing flags. Flag a diff that changes a script's flags, schedule or behaviour without its comment. A test checks that the comment exists and names the shared flags; whether it is accurate is the reviewer's call. (Agreed Oct 29, 2026; PR #28.)

## Motion inspector

Three mistakes Greptile caught in M11's slice 3 after our own reviews had passed; most of its eleven real findings were one of them (PR #267; agreed with Ronny in the slice's retro, Nov 10, 2026). The fourth below came from slice 4. Flag code under `src/dev/motion-inspector/` that makes one:

- **Read it when it happened.** A take's copy says what an element was called and what a value was at the moment of the input or motion it describes. Flag a label, text or value read from the page at copy time or at the playhead for something earlier in the take: a button that read "Show" when clicked has become "Hide".
- **The element may be gone.** An element in a take or a saved capture may have left the page, or belong to an earlier page load. Flag a read that takes it for attached (its root's style sheets, its place among its siblings, the same object after a reload) and has no answer for one that isn't.
- **A command that fails changes nothing.** A command or shortcut that turns its input down (a selector that matches nothing, a bad time, a refused prompt) leaves the take, the playhead, playback and the scope as they were. Flag one that stops playback, leaves the timeline or clears something before its last check, and a catch that puts back only part of what it changed. (Slice 4, Nov 11, 2026: findings 13 to 17 of #266, then the same mistake in the fix for one of Greptile's comments.)
- **Not every click has a pointer.** A click fired by Enter, Space or a script reports the pointer at (0, 0) and has no press before it. Flag pointer logic (comparing positions, pairing a click with a press) that treats every click as the pointer's.

## Failures

- **A "safe failure" claim needs a test.** When code calls something that can fail (git, GitHub, the file system, the database) and the code, a comment or a review reply says the failure is harmless, a test makes that call fail and shows it. Flag such a claim that has no test, and don't turn a finding down with one. On #346 a finding was turned down with "a git error always keeps the worktree"; one path removed it, and four such tests were added afterwards. (M13 retro, Nov 12, 2026; #362.)

## Names

- **Code speaks the glossary.** `docs/agents/domain.md` asks every output to use `GLOSSARY.md`'s terms, and that includes names in code, tests and comments. Flag a new name that uses a word the glossary lists under _Avoid_, such as "card" for one printing (issues #21 and #30 renamed the old ones). Scryfall's and MTGJSON's own field names stay as they are, and so does the `card_` at the front of the catalogue tables (`card_printing`, `card_set`, `card_symbol`, `card_price`), which reads as "a card's" (agreed Oct 29, 2026; PR #34).

## Layout

- **Name a piece before putting it inside a query.** Build a sub-expression, such as a list of values or a calculated column, as a named value first, then use that name inside the SQL or template literal. Prettier can only break a nested call in awkward places; if it splits a line badly, pull out a value rather than working around the formatter. One call to a named helper reads as a name and may sit in a query as it is (`${pointSql(point)}`, `${countedShops({ area })}`); a piece built inline, such as a call nested in a call or a list mapped in place, is what gets a name. `npm run lint` catches a call nested inside a call in a `sql` template, and a list built in place and joined inside any template literal (`${[a, b].join(", ")}`, `${xs.map(f).join(", ")}`; #377, outside the motion inspector); other inline building is the reviewer's call. (Agreed Oct 29, 2026; #37. Single helper calls allowed Nov 4, after reviews of #188 asked to name them.)
