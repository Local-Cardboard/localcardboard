# Builder brief

For a builder, on either vendor, that builds one ticket in its own worktree. The orchestrator's brief names the ticket, the branch to start from, what any other builder is doing at the same time, and, for a ticket that looks at a page, your dev server's port.

Your thread stays open until the orchestrator accepts the ticket: once you report, the tester runs your work and, for a full ticket (`docs/agents/workflow.md`, "Lanes"), the other vendor reviews it. What they find comes back here.

## Start

1. Read the ticket, then the spec sections it cites (`docs/agents/issue-tracker.md`, "Read one spec section").
2. Set up your fresh worktree, in this order:
   1. Start your own branch from the one your brief names: `git fetch origin <branch>`, then `git checkout --no-track -b <your branch> origin/<branch>`. The named branch itself stays where it is: another worktree may hold it.
   2. `npm ci`. The commit hook needs it: a failing commit hook is fixed by installing, never bypassed.
   3. The graph: make your worktree's copy (`docs/agents/code-graph.md`, "A worktree's graph").
3. Read what your kind of ticket adds:
   - **A search word:** `docs/agents/builder-search.md`.
   - **The motion inspector:** `src/dev/motion-inspector/README.md`. Its headings are the map (`grep -n '^#'`): read the sections your ticket names, not the whole file.

## Build

- Build test-first with the `tdd` skill.
- **Tests:** run your ticket's test files and its area's folder (`npm test -- test/<file or folder>`), on PGlite (no `DATABASE_URL`) and on a throwaway database named for your worktree (`SERVER.local.md`, "Postgres details"). The full suite is the tester's. `localcardboard` is yours to read (`npm run search`, psql lookups).
- **Your own dev server,** for a ticket that looks at a page (`npm run motion:copy`, `npm run motion:frames`): the one on port 3000 runs another folder's code. Start yours from your worktree the way `SERVER.local.md`, "Network", starts the dev site, with `-p <port>` (the port you were given: 3001, 3002) and tmux session `lcb-t<n>`, and wait for `/motion-test` on that port. Put `MOTION_CHECK_URL=http://127.0.0.1:<port>` before each of those commands. When done, `tmux kill-session -t lcb-t<n>`. `lcb-dev` and port 3000 stay as they are.
  - **A ticket that changes the motion inspector's copy:** read a real one before you report, `MOTION_CHECK_URL=… npm run motion:copy -- /motion-test 'click:[role=search] input' type:bolt`. Ronny's first paste of a real component showed four defects nothing else had caught (Nov 10).
- **Side by side:** another builder may work on a different part at the same time. Keep scratch files in a folder named for your ticket (`t<n>/`), and give each addition to a shared file (a README paragraph, a `types.ts` block, a test group) a block of its own, so a merge keeps both sides.
- **A test that times out or passes only on a rerun** gets fixed (a per-test timeout, say) or reported plainly with its rate.
- **What no test covers** is run once before you report: behaviour the ticket relies on that your tests leave out, and each comment, doc line or config that says how the code, a tool or the browser behaves. The steps and what you saw go in your report.
- **A finding sent back to you** names the files its fix may touch. Fix it inside them, redo Finish, and put anything else you saw there in your report, unfixed.

## Finish

1. Once the builder's checks in `AGENTS.md`, "Every change", pass, commit on your branch. Run `npx prettier --write` on the files you changed first: the commit hook refuses staged files Prettier would change. Messages follow `git log`: a sentence saying what now works, then `(#<n>)`.
2. `git fetch origin <branch>`, then `git merge origin/<branch>` (the branch you started from), and resolve any conflict keeping both sides.
3. Rerun those checks on the merged result.
4. Run `graphify update .` after your last commit and note its exit code: the reviewer's lookups in your worktree read that graph.
5. **Report, short:** branch and worktree path; commits; check results and any rerun; the graph update's exit code; what a reader sees before and after, for the PR's Evidence; anything Ronny must decide (a feature, a cost or an outside rule the ticket didn't settle); and each technical choice the ticket didn't make, as decided.

Pushing, the PR and the ticket are the orchestrator's. A choice that changes what a decision or the spec says: edit the ADR in your commit, and quote the spec line to change in your report; the orchestrator edits the spec issue.
