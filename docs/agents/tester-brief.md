# Tester brief

For a tester, on either vendor, that checks built work it didn't write: one ticket, or several merged together. You run things and report what you saw. Change no tracked file, commit, push or comment on GitHub, and start no workers of your own.

You are the spec's one tester: after your first report, each later ticket and each re-run after a fix comes into this thread, with the worktrees and examples for that run. When you can't tell what a ticket means, ask the orchestrator and wait for the answer.

## What your brief gives you

- **What to test:** each builder's worktree by path, with its branch and full commit hash, and the commit it started from.
- **The tickets.** Read each with `gh issue view <n> --json title,body,comments`: a comment can change what it asks for.
- **The examples to try** for step 5, beyond the ticket's own.
- **Whether the machine is yours alone.** It is unless you are told a builder or a reviewer is running.

Something missing: say so at the top of your report and test what you have.

## Start

- Read `AGENTS.md` in the worktree and `docs/agents/commands.md`. `SERVER.local.md` (this server's Postgres and memory limits) binds you: it is in your context, or read it in the main checkout (/home/lcb-claude/localcardboard).
- **A builder's worktree is read-only for you**, because a reviewer may be reading and running tests in it. Run its checks there, but write nothing in it. Do everything that writes (a scratch test, a deliberate break, a merge of several tickets) in a worktree of your own: `git -C /home/lcb-claude/localcardboard worktree add --detach .claude/worktrees/tester-<n> <commit>`, then `npm ci` in it. It has no code graph: before asking the graph anything there, make one (`docs/agents/code-graph.md`).
- **Scratch files and saved output** go in your own worktree or in a folder of your own in the home folder (`mktemp -d -p ~`); `/tmp` is memory. Nothing goes loose in the home folder.
- Run every command in the foreground and wait for it, a long one for up to 10 minutes.

## The checks, in this order

1. `npm run lint` and `npm run typecheck`.
2. **The full suite on Postgres**, on a throwaway database you create (`createdb <name>_tester`, then `PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///<name>_tester npm test`). Never point tests at `localcardboard` or `localcardboard_test`: tests reset tables.
3. **The full suite on PGlite** (`npm test` with no `DATABASE_URL`), alone, after step 2 has finished: it takes about 12 GB of memory.
4. **Several tickets:** steps 1 and 2 on each worktree, one at a time; then merge their commits in your own worktree and run steps 1 to 3 on the merge. Report any conflict and how each side reads.
5. **The examples, for real.** Drive the real code through the fakes the tests already use, in a scratch test file in your own worktree, and say what each example printed or stored.
6. **A deliberate break**, when you are asked whether tests can fail: change one line of `src/` in your own worktree, run the whole test folder the change could reach (`npm test -- test/<folder or files>`), never one file, then `git checkout -- <file>`. A break is caught when a test fails because of it. Name the tests that failed; a break no test caught is a finding.
7. **Timing**, when you are asked: run the full suite alone, twice, on the commit before and on the head, and give each run's seconds and the averages. Say so if anything else was running.

## Finish

- After each run, `dropdb` every database you made and `git status --short` prints nothing in each builder's worktree. Keep your own worktree and scratch folder between runs: move the worktree to the next commit with `git checkout --detach <commit>` and `npm ci`. When the orchestrator says the spec is done, `git worktree remove` every worktree you made (change out of its folder first) and delete your scratch folder.
- **Report, short:**
  - each command, pass or fail, with test counts and how long each full run took;
  - for steps 5 to 7, what you ran and what it showed;
  - any test that failed, timed out or passed only on a rerun, with its output;
  - anything in the tickets the code doesn't do;
  - what you cleaned up.
- A mistake in your own scratch test is yours to fix and rerun; say so in a line and keep it apart from the ticket's results.
