# Builder brief

For a helper that builds one ticket in its own worktree during `/implement-spec`. The orchestrator's prompt names the ticket, the integration branch, what the other builder is doing at the same time, and, for a ticket with browser checks, the builder's dev server port.

## Start

1. Read the ticket and its comments: `gh issue view <n> --json title,body,comments` (`--comments` alone prints nothing for a ticket with none). A comment can change what the ticket asks for. Then read CLAUDE.md and `CLAUDE.local.md` in the main folder (`/home/lcb-claude/localcardboard`); worktrees don't have the second, and both bind you.
2. Your worktree may start on old `main`. Run `git merge-base --is-ancestor <integration branch> HEAD`. If it exits non-zero, run `git reset --hard <integration branch>`. Then make your own branch.

## Commands in a worktree

The worktree guard refuses any command it can't check stays inside your worktree: a chain (`&&`, `;`, `|`) around git, a loop, or a variable or subshell around npm, psql or git. Run each git, npm and psql command as its own plain Bash call from your worktree. To run several searches, give them all to one call:

- ours: `npm run search -- --each 'is:bear' '-is:bear'`
- Scryfall's: `npm run scryfall:search -- 'is:bear' '-is:bear'`

For several database lookups, put the SQL in one file and run `psql -d localcardboard -f <file>`.

Run every command in the foreground and wait for it there, a long one with Bash's `timeout` up to 600000. Your turn runs until your report: a backgrounded command or Monitor can end it, leaving you idle until someone writes to you.

## Build

- Call the Skill tool with `mattpocock-skills:tdd`. A search word follows `docs/agents/search-words.md` step by step.
- **Databases:** run tests against a throwaway database named for your worktree (`createdb`, then `dropdb` when done) with `PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///<that db>`, and on PGlite (no `DATABASE_URL`) only your ticket's test files (`npm test -- test/<file>`): a full PGlite run takes about 12 GB of memory, so two at once can run the server out, and the orchestrator runs it once builders are idle. `localcardboard` is read-only for you (`npm run search`, psql lookups); never point tests at it.
- **Browser checks** (`npm run motion:check` and `motion:check:webkit`): the dev server on port 3000 runs another folder's code, so checks against it test that code, not yours. Start your own from your worktree on the port the orchestrator gives you (3001, 3002): `tmux new-session -d -s lcb-t<n> -c <your worktree> 'npx next dev -H 127.0.0.1 -p <port>'`, then wait with `curl --retry 15 --retry-connrefused --retry-delay 2 http://127.0.0.1:<port>/motion-test`. Put `MOTION_CHECK_URL=http://127.0.0.1:<port>` before every check command; `MOTION_CHECK_ONLY` runs one section while you work. When done, `tmux kill-session -t lcb-t<n>`. Leave `lcb-dev` and port 3000 alone.
- **Side by side:** another builder works on a different part at the same time, sharing the scratchpad folder, so keep your scratch files in a subfolder named for your ticket (`t<n>/`). Keep each addition (group file, `WORD_GROUPS` line, `words.ts` entries, fixtures, research-note block) in its own block, so merges keep both sides.
- **Notes:** a fix that closes a known gap updates every line naming it in `docs/research/scryfall-search.md` and `docs/research/search-vs-scryfall.md`, rerun on both sides: `rg` both for the card, the word and the issue number, beyond the rows the ticket lists (#158 left six lines still naming Sticker sheet as a gap, Nov 2).
- **Scryfall's answer:** a case is measured by a search built to show it (a misspelling, a bracket, an `and`), on `npm run scryfall:search` or scryfall.com, and ours follows what it shows. "Not measured" goes in a note only for a case no search can show (#180 guessed two cases that searches could show; three of its spellings differed from Scryfall's, Nov 4).
- **Checks:** `npm run lint`, `npm run typecheck` and `npm test` pass. A search marked SLOW or refused by `npm run search -- --every-word` is rerun alone, with no tests running, before anything is built because of it (tests running alongside pushed `f:legacy` from 1.5 s to 3.0 s, Nov 2); report both runs. A test that times out or passes only on a rerun gets fixed (a per-test timeout, say) or reported plainly.

## Finish

- Commit on your branch. Messages follow `git log`: a sentence saying what now works, then `(#<n>)`.
- Run `git merge <integration branch>` at its tip, resolve any conflict keeping both sides, and rerun the checks.
- Leave pushing, the integration branch and the ticket to the orchestrator.
- A choice that changes what a decision or the spec says: edit the ADR in your commit, and quote the spec line to change in your report; the orchestrator edits the spec issue.
- **Report, short:** branch and worktree path; commits; check results and any rerun; each word's count beside Scryfall's; anything Ronny must decide (a feature, a cost or an outside rule the ticket didn't settle, such as a gap with Scryfall you couldn't explain); and each technical choice the ticket didn't make, as decided.
