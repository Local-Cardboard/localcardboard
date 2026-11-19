# Coding standards

For anyone writing or reviewing code here. Each rule is a judgement call; a rule a tool can check belongs in ESLint or a test instead. Each rule says where it was agreed.

## Imports

- **Reuse the shared import code.** A new import builds on what the Scryfall and MTGJSON imports share (agreed Oct 28, 2026; PR #19):
  - `OddRecordList` and `describeOdd` in `src/lib/odd-records.ts`: a reading's odd records, which stop the run when an 11th is added; one limit, one message
  - `parseOrThrow` in `src/lib/parse.ts`: shape checks
  - the import run, `runImport` in `src/db/import-run.ts`: runs one source (`ImportSource`: find its file, read it into the stager it is given, save its snapshot, and save what it refreshes from an unchanged file) from start to finish, with the freshness check, staging, the one transaction, the run log's rows, failure rows and peak memory, and returns one outcome. Every import runs through it, the shop file included. Beside it: the run log's read side (`lastSucceededCount`); the freshness check's own read stays inside it
  - the safety brake, `safetyBrake` in `src/lib/safety-brake.ts`: takes each share a run would take away, the source's limit in `BRAKE_LIMITS` and `--allow-missing`, inside the run's transaction; it stops the run with one message, logging the shares as `brakeStopped`, or returns those it let through for the run's row as `brakeOverridden`, which the command prints with `describeLetThrough`

  Flag an import that writes its own version of any of these.

- **Follow the import decisions** in `docs/adr/`, and cite the number when code departs from one: 33 (never delete; the safety brake), 34 (log every run, failures too), 35 (stream from disk into `COPY`, one transaction, capped memory), 36 (our User-Agent), 39 (shape checks; odd records), 46 (HTTP 429).

- **The usage comment keeps up with its script.** Flag a diff that changes a script's schedule or behaviour without its comment.

## Failures

- **A "safe failure" claim needs a test.** When code calls something that can fail (git, GitHub, the file system, the database) and the code, a comment or a review reply says the failure is harmless, a test makes that call fail and shows it. Flag such a claim that has no test, and don't turn a finding down with one. On #346 a finding was turned down with "a git error always keeps the worktree"; one path removed it, and four such tests were added afterwards. (M13 retro, Nov 12, 2026; #362.)

## Names

- **Code speaks the glossary.** Names in code, tests and comments use `GLOSSARY.md`'s terms. Flag a new name that uses a word the glossary lists under _Avoid_, such as "card" for one printing (issues #21 and #30 renamed the old ones). Scryfall's and MTGJSON's own field names stay as they are, and so does the `card_` at the front of the catalogue tables (`card_printing`, `card_set`, `card_symbol`, `card_price`), which reads as "a card's" (agreed Oct 29, 2026; PR #34).
