# Builder brief

For a helper that builds one ticket in its own worktree during `/implement-spec`. The orchestrator's prompt names the ticket, the integration branch, what the other builder is doing at the same time, and, for a ticket with browser checks, the builder's dev server port.

Build the ticket yourself: start no helpers except the ones a review skill runs.

## Start

1. Read the ticket and its comments: `gh issue view <n> --json title,body,comments` (`--comments` alone prints nothing for a ticket with none). A comment can change what the ticket asks for. Then read CLAUDE.md and `CLAUDE.local.md` in the main folder (`/home/lcb-claude/localcardboard`); worktrees don't have the second, and both bind you.
2. Your worktree may start on old `main`. Run `git merge-base --is-ancestor <integration branch> HEAD`. If it exits non-zero, run `git reset --hard <integration branch>`. Then make your own branch. A worktree with no `node_modules` needs `npm ci`.
3. Read what your kind of ticket adds:
   - **A search word:** `docs/agents/builder-search.md`.
   - **The motion inspector:** `src/dev/motion-inspector/README.md`. Its headings are the map (`grep -n '^#'`): read the sections your ticket names and "Tests", not the whole file.

## Commands in a worktree

Run every command in the foreground and wait for it there, a long one with Bash's `timeout` up to 600000. Your turn runs until your report: a backgrounded command or Monitor can end it, leaving you idle until someone writes to you.

A command refused because it can't be checked to stay inside your worktree (a chain with `&&`, `;` or `|` around git, a loop, a variable or subshell around npm, psql or git): run each git, npm and psql command as its own plain Bash call from your worktree.

## Build

- Call the Skill tool with `mattpocock-skills:tdd`.
- **Databases:** run tests against a throwaway database named for your worktree (`createdb`, then `dropdb` when done) with `PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///<that db>`, and on PGlite (no `DATABASE_URL`) only your ticket's test files and its area's folder (`npm test -- test/<file or folder>`): a full PGlite run takes about 12 GB of memory, so two at once can run the server out, and the orchestrator runs it once builders are idle. `localcardboard` is read-only for you (`npm run search`, psql lookups); never point tests at it.
- **Browser checks** (`npm run motion:check` and `motion:check:webkit`; usage at the top of `src/tools/motion-inspector-check.mjs`, sections in `src/tools/motion-checks/sections/`): the dev server on port 3000 runs another folder's code, so checks against it test that code, not yours. Start your own from your worktree on the port the orchestrator gives you (3001, 3002): `tmux new-session -d -s lcb-t<n> -c <your worktree> 'npx next dev -H 127.0.0.1 -p <port>'`, then wait with `curl --retry 15 --retry-connrefused --retry-delay 2 http://127.0.0.1:<port>/motion-test`. Put `MOTION_CHECK_URL=http://127.0.0.1:<port>` before every check command; `MOTION_CHECK_ONLY` runs one section while you work. When done, `tmux kill-session -t lcb-t<n>`. Leave `lcb-dev` and port 3000 alone.
  - **Another builder is running:** add `MOTION_CHECK_SERIAL=1`, which runs one density at a time. Timing checks fail on a busy machine (the boot-bar check failed 4 times in 14 with both densities at once and 0 in 8 with one, Nov 10).
  - **A check that failed once:** read its numbers first. A miss by less than one unit of what it measures (17ms against a 16.8ms frame) is rounding in the check, not load: fix the check's allowance in your branch and say so in your report. Four builders each put that one down to a busy machine (Nov 11). Otherwise measure it with `MOTION_CHECK_REPEAT=20 MOTION_CHECK_SERIAL=1 MOTION_CHECK_ONLY=<its section>`, and report the rate it prints beside the measured value and the limit.
  - **Full runs:** one before your review and one after your last merge is enough; each prints how long it took. Leave your worktree's `src/` alone while one runs: a run whose code changed under it fails.
  - **A new section** is a new file in `src/tools/motion-checks/sections/`, named for the section, so no two tickets add to the same file.
  - **A ticket that changes the copy:** read a real one before you report, `MOTION_CHECK_URL=… npm run motion:copy -- /preview click:input type:bolt` (usage at the top of `src/tools/motion-inspector-copy.mjs`). The checks cover the test page only; Ronny's first paste from `/preview` showed four defects they had passed (Nov 10).
- **Side by side:** another builder works on a different part at the same time, sharing the scratchpad folder, so keep your scratch files in a subfolder named for your ticket (`t<n>/`). Keep each addition to a shared file (a README paragraph, a `types.ts` block, a test group) in its own block, so merges keep both sides.
- **Checks:** `npm run lint`, `npm run typecheck` and your tests pass. A test or browser check that times out or passes only on a rerun gets fixed (a per-test timeout, say) or reported plainly with its rate.

## Finish

- Commit on your branch. Messages follow `git log`: a sentence saying what now works, then `(#<n>)`.
- **Review your commits for bugs:** call the Skill tool with `code-review` and the arguments `high <integration branch>...<your branch>`. Fix what is real, with a test that fails first. The orchestrator runs the standards and spec review (`mattpocock-skills:code-review`) once over the whole slice, so leave that one.
- Run `git merge <integration branch>` at its tip, resolve any conflict keeping both sides, and rerun the checks.
- Leave pushing, the integration branch and the ticket to the orchestrator.
- A choice that changes what a decision or the spec says: edit the ADR in your commit, and quote the spec line to change in your report; the orchestrator edits the spec issue.
- **Report, short:** branch and worktree path; commits; check results and any rerun; what the review found, and what you turned down with the reason; changed lines (`git diff --shortstat <integration branch>...HEAD`) beside the ticket's estimate, with one line on a difference; anything Ronny must decide (a feature, a cost or an outside rule the ticket didn't settle); and each technical choice the ticket didn't make, as decided.
