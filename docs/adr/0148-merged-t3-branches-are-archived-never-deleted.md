---
status: accepted
date: Nov 29, 2026
---

# Merged t3 branches are archived, never deleted outright, and an unpushed one is never touched

`npm run branches:prune` (`src/tools/branch-prune.ts`) sorts every local `t3/*` branch into the first of eight classes that fits it: checked-out (a worktree has it checked out, or is rebasing or bisecting it), active (a T3 thread on it was updated in the last 14 days), reflog-only (merged, but its reflog holds a commit that neither its tip, origin/main nor a merged PR's head contains), merged-ancestor (origin/main contains its tip), merged-squash (a merged PR's last head is its tip or contains it), ahead-of-merged (a PR from it merged, but its tip is past that head), pushed-open (its origin branch is its tip or contains it) and unpushed (anything else). Only merged-ancestor and merged-squash branches are ever archived; no flag adds another class, so an unpushed branch, a UI round Ronny hasn't judged among them, stays where it is. A run changes nothing unless it is given `--apply`, and `--apply` needs `--bundle <file>`: the run first writes every branch it would archive into that new git bundle, mode 0600, checks it with `git bundle verify`, and clones it whole into a throwaway repository where every branch must come back at its tip. Then it sorts the branches again, stops if the set changed, and moves each one from `refs/heads/<branch>` to `refs/lcb-archive/<date>T<time>/<branch>`, a namespace of the run's own, in one `git update-ref --stdin` transaction. Each delete there is guarded by the tip the branch was sorted at and each create by the archive ref not existing yet, so a branch that moved stops the whole transaction. When a step after the bundle fails, the run deletes the bundle, so the same path works again; when the transaction is interrupted, it keeps the bundle and prints how to see which branches moved and how to restore them. It reads T3's threads from its state database read-only, and when it can't read them, or one names a branch that isn't a string, every branch that isn't checked out counts as active. It never touches a worktree, fetches or pushes. It prints the command that restores the run's branches and, with `--unpushed <file>`, writes the unpushed branches to that new file, mode 0600, and prints the command that backs them up to origin under `backup/`, both for Ronny to run.

**Why:**

- About 577 local `t3/*` branches had piled up by Nov 29, 2026, one per T3 thread, and most were merged. Clearing them by hand risks deleting an unpushed branch whose work exists nowhere else, the mistake the hardening plan's threat model names (`~/server-docs/plan/synthesized-plan.md`, sections 3 and 6.4, wave W7).
- An archive ref keeps the branch's tip and every commit behind it reachable, so a mistaken archive costs one command to undo; a deleted branch's commits go once git collects them. Git deletes a branch's reflog with the branch, though, and the archive ref doesn't carry it, so a merged branch whose reflog alone keeps a commit, such as one a reset left behind, stays as reflog-only. The bundle is a second copy outside the repository, proven readable before anything moves.
- Every worktree on the machine shares the repository's refs, so one transaction that either moves every branch or none keeps a half-finished run from leaving other sessions with some branches gone. The old-tip guard turns a branch that moved since it was sorted, such as a thread committing to it, into a refused transaction instead of a lost commit. A transaction git didn't finish, killed by a signal or ending without `commit: ok`, may have moved some branches, so the run says so instead of saying no ref changed.
- Each run archives under its own namespace, to the millisecond, so its printed restore brings back exactly its branches, and a branch archived, restored and archived again the same day doesn't collide with its first archive ref.
- A worktree in the middle of a rebase or a bisect shows as detached, yet git counts its branch as checked out and `git branch -d` refuses it, so this reads the same files git does: `rebase-merge/head-name`, `rebase-apply/head-name` and `BISECT_START` in each worktree's git folder. It lists the PRs first and reads the worktrees and threads after, so a checkout or a thread that starts while gh answers keeps its branch.
- T3 creates a thread's branch and keeps working on it after its PR merges, so a merged branch can still be in use. A thread updated in the last 14 days keeps its branch, and an unreadable database keeps every branch, as a guess that archives too much is the failure that loses work. A database that opens but names no thread's branch counts as unreadable, so a change to T3's tables keeps branches instead of freeing them all.
- Ronny decided on Nov 29, 2026 (plan decisions D5 and D6) that he backs the unpushed branches up to GitHub himself with one command, and that T3's own setting for clearing settled worktrees stays unset, so this leaves worktrees alone.
- The backup command pushes with `--no-verify`. The pre-push hook checks the working tree, so it can check only a push of the checked-out branch, and it refuses any other, saying to push it with `--no-verify`. The backup refs are copies of unfinished work under `backup/`: no workflow runs on them, as CI runs on PRs and on main, and only Ronny runs the command, from his own terminal. It reads the branch names from the file one per line, so a name keeps every character git allows.

**Considered options:**

- Rejected: `git branch -D` on the merged branches. It deletes, it can't be undone once git collects the commits, and it runs one branch at a time, so a failure halfway leaves some deleted.
- Rejected: pushing merged branches to GitHub under `backup/` before deleting them. Their work is already on main, and every unneeded remote branch shows to everyone.
- Rejected: a flag that archives unpushed branches too. One mistaken run would remove the branches the whole tool exists to keep.
- Rejected: treating an unreadable T3 database as "no thread is active". It would archive branches threads are still working on.
- Rejected: one namespace per day, `refs/lcb-archive/<date>/`. A second run that day prints a restore that brings back the first run's branches too, and a branch archived again that day collides with its first archive ref, so the run is refused.

The costs:

- Archive refs stay until someone deletes them, and `git for-each-ref` and `git log --all` show them.
- An archived branch loses its reflog, and a restore starts a new one.
- A branch's `branch.<name>` settings in `.git/config` stay behind, which a restore puts back to use.
- Until mid-December, T3's threads are almost all newer than 14 days, so a run archives few branches: on Nov 29, 2026, 432 of 577 counted as active and 53 were archive candidates.
- A run reads `gh pr list` and stops when gh fails, so it needs the GitHub App's access.
