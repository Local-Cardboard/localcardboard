# Builder brief

For a builder, on either vendor, that builds one ticket in its own worktree. The orchestrator's brief names the ticket, the branch to start from, what any other builder is doing at the same time, and, for a ticket with browser checks, your dev server's port.

Build the ticket yourself: start no workers of your own. Your thread stays open until the orchestrator accepts the ticket, so what it sends back comes here.

**When you can't tell what the ticket or the spec means, ask the orchestrator and wait for the answer** rather than guess; your question reaches it. A small technical choice the ticket didn't make is yours: make it and report it.

## Start

1. Read the ticket and its comments: `gh issue view <n> --json title,body,comments`. A comment can change what the ticket asks for. Read the spec sections it cites (`docs/agents/issue-tracker.md`, "Read one spec section"). `AGENTS.md` in your worktree and `CLAUDE.local.md` in the main checkout (/home/lcb-claude/localcardboard) bind you; worktrees don't have the second.
2. Set up your fresh worktree, in this order:
   1. Build the graph from the main checkout's saved reading of the docs, on the commit that reading was made from. `git -C /home/lcb-claude/localcardboard rev-parse HEAD` prints that commit; `git checkout --detach <that commit>` puts your worktree on it. Make `graphify-out/cache/` in your worktree, copy /home/lcb-claude/localcardboard/graphify-out/cache/semantic into it, then run `ANTHROPIC_API_KEY=none graphify extract . --backend claude`. The key is a placeholder: on that commit every doc is found in the saved reading, so no model is called (it prints "semantic cache: … hit / 0 miss"). If it ends in an error (there is no saved reading, or it is behind the main checkout), carry on: the last step still builds a graph, from the code and the docs' headings.
   2. Get onto the branch your brief names: `git fetch origin <branch>`, then `git reset --hard origin/<branch>`, then make your own branch from it.
   3. `npm ci`. The commit hook needs it: a failing commit hook is fixed by installing, never bypassed.
   4. `graphify update .` brings the graph up to your branch with no model call. A doc the branch changed keeps the old reading of it until the spec merges.
3. Read what your kind of ticket adds:
   - **A search word:** `docs/agents/builder-search.md`.
   - **The motion inspector:** `src/dev/motion-inspector/README.md`. Its headings are the map (`grep -n '^#'`): read the sections your ticket names and "Tests", not the whole file.

Run every command in the foreground and wait for it, a long one for up to 10 minutes: your work runs until your report, and a command left in the background can end it early.

## Build

- Build test-first with the `tdd` skill.
- **Databases:** run tests against a throwaway database named for your worktree (`createdb`, then `dropdb` when done) with `PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///<that db>`, and on PGlite (no `DATABASE_URL`) only your ticket's test files and its area's folder (`npm test -- test/<file or folder>`): a full PGlite run takes about 12 GB of memory, so two at once can run the server out, and the tester runs it once builders are idle. `localcardboard` is read-only for you (`npm run search`, psql lookups); never point tests at it.
- **Browser checks** (`npm run motion:check` and `motion:check:webkit`; usage at the top of `src/tools/motion-inspector-check.mjs`, sections in `src/tools/motion-checks/sections/`): the dev server on port 3000 runs another folder's code, so checks against it test that code, not yours. Start your own from your worktree on the port you were given (3001, 3002): `tmux new-session -d -s lcb-t<n> -c <your worktree> 'npx next dev -H 127.0.0.1 -p <port>'`, then wait with `curl --retry 15 --retry-connrefused --retry-delay 2 http://127.0.0.1:<port>/motion-test`. Put `MOTION_CHECK_URL=http://127.0.0.1:<port>` before every check command; `MOTION_CHECK_ONLY` runs one section while you work. When done, `tmux kill-session -t lcb-t<n>`. Leave `lcb-dev` and port 3000 alone.
  - **Another builder is running:** add `MOTION_CHECK_SERIAL=1`, which runs one density at a time. Timing checks fail on a busy machine (the boot-bar check failed 4 times in 14 with both densities at once and 0 in 8 with one, Nov 10).
  - **A check that failed once:** read its numbers first. A miss by less than one unit of what it measures (17ms against a 16.8ms frame) is rounding in the check, not load: fix the check's allowance in your branch and say so in your report. Four builders each put that one down to a busy machine (Nov 11). Otherwise measure it with `MOTION_CHECK_REPEAT=20 MOTION_CHECK_SERIAL=1 MOTION_CHECK_ONLY=<its section>`, and report the rate it prints beside the measured value and the limit.
  - **Full runs:** one when the ticket is built and one after your last merge is enough; each prints how long it took. Leave your worktree's `src/` alone while one runs: a run whose code changed under it fails.
  - **A new section** is a new file in `src/tools/motion-checks/sections/`, named for the section, so no two tickets add to the same file.
  - **A ticket that changes the copy:** read a real one before you report, `MOTION_CHECK_URL=… npm run motion:copy -- /preview click:input type:bolt` (usage at the top of `src/tools/motion-copy.ts`). The checks cover the test page only; Ronny's first paste from `/preview` showed four defects they had passed (Nov 10).
- **Side by side:** another builder may work on a different part at the same time. Keep scratch files in a folder named for your ticket (`t<n>/`), and each addition to a shared file (a README paragraph, a `types.ts` block, a test group) in its own block, so merges keep both sides.
- **Checks:** `npm run lint`, `npm run typecheck` and your tests pass. The commit hook refuses staged files Prettier would change: run `npx prettier --write` on the files you changed before you commit. A test or browser check that times out or passes only on a rerun gets fixed (a per-test timeout, say) or reported plainly with its rate.

## Finish

- Commit on your branch. Messages follow `git log`: a sentence saying what now works, then `(#<n>)`.
- The other vendor reviews your work once you report; the orchestrator brings you what it finds, in this thread.
- `git fetch origin <branch>`, then `git merge origin/<branch>` (the branch you started from), resolve any conflict keeping both sides, and rerun the checks.
- Leave pushing, the PR and the ticket to the orchestrator.
- A choice that changes what a decision or the spec says: edit the ADR in your commit, and quote the spec line to change in your report; the orchestrator edits the spec issue.
- **Report, short:** branch and worktree path; commits; check results and any rerun; what a reader sees before and after, for the PR's Evidence; anything Ronny must decide (a feature, a cost or an outside rule the ticket didn't settle); and each technical choice the ticket didn't make, as decided.
