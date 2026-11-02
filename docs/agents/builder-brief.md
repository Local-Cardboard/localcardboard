# Builder brief

For a helper that builds one ticket in its own worktree during `/implement-spec`. The orchestrator's prompt names the ticket, the integration branch, and what the other builder is doing at the same time.

## Start

1. Read the ticket and its comments: `gh issue view <n> --comments`. A comment can change what the ticket asks for. Then read CLAUDE.md and `CLAUDE.local.md` in the main folder (`/home/lcb-claude/localcardboard`); worktrees don't have the second, and both bind you.
2. Your worktree may start on old `main`. Run `git merge-base --is-ancestor <integration branch> HEAD`. If it exits non-zero, run `git reset --hard <integration branch>`. Then make your own branch.

## Commands in a worktree

The worktree guard refuses any command it can't check stays inside your worktree: a chain (`&&`, `;`, `|`) around git, a loop, or a variable or subshell around npm, psql or git. Run each git, npm and psql command as its own plain Bash call from your worktree. To run several searches, give them all to one call:

- ours: `npm run search -- --each 'is:bear' '-is:bear'`
- Scryfall's: `npm run scryfall:search -- 'is:bear' '-is:bear'`

For several database lookups, put the SQL in one file and run `psql -d localcardboard -f <file>`.

## Build

- Call the Skill tool with `mattpocock-skills:tdd`. A search word follows `docs/agents/search-words.md` step by step.
- **Databases:** run tests against a throwaway database named for your worktree (`createdb`, then `dropdb` when done) with `PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///<that db>`, and once on PGlite (no `DATABASE_URL`). `localcardboard` is read-only for you (`npm run search`, psql lookups); never point tests at it.
- **Side by side:** another builder works on a different part at the same time. Keep each addition (group file, `WORD_GROUPS` line, `words.ts` entries, fixtures, research-note block) in its own block, so merges keep both sides.
- **Checks:** `npm run lint`, `npm run typecheck` and `npm test` pass. A test that times out or passes only on a rerun gets fixed (a per-test timeout, say) or reported plainly.

## Finish

- Commit on your branch. Messages follow `git log`: a sentence saying what now works, then `(#<n>)`.
- Run `git merge <integration branch>` at its tip, resolve any conflict keeping both sides, and rerun the checks.
- Leave pushing, the integration branch and the ticket to the orchestrator.
- **Report, short:** branch and worktree path; commits; check results and any rerun; each word's count beside Scryfall's; anything Ronny must decide (a gap you couldn't explain, a ticket statement that turned out wrong).
