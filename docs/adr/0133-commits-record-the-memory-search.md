---
status: superseded by 0146
date: Nov 26, 2026
---

# Each commit records whether its thread searched the shared memory before the first edit, and a PR with a skip says why

A `prepare-commit-msg` git hook, `src/tools/memory-search.ts`, stamps every commit made on this server with one `Memory-search:` trailer, read from T3 Code's record of the threads that work in the commit's checkout. A thread's family is every thread with the same root, so a parent's search covers the delegates it briefed, in its worktree or their own. The family judged is the committing thread's, which T3 names in `T3CODE_THREAD_ID`. When that names no thread in the checkout, the one family working there is judged. The first edit is the family's earliest completed file change inside the checkout, or the commit itself when T3 recorded none. The trailer says `searched` when a completed `notion-memory-search` call in the family started before the first edit, and `skipped` when none did, naming the thread, file and time. It says `unknown` when no T3 thread works in the checkout, when threads of several families do and none is named, or when the record can't be read. A commit amended or rebased keeps a `skipped` trailer it already has, and keeps exactly one trailer. `test/memory-search.test.ts`, which `npm test` runs on every PR, fails when a commit the PR adds, merges included, says `skipped`, unless the PR body has a line starting `Memory search skipped:` with the reason. Either way the skip shows in the PR's commits. The hook never stops a commit: when Node itself fails, the hook's shell line says so and the commit goes on with no trailer. An empty message keeps no trailer, so git still aborts it.

**Why:** Linear LOC-44. `docs/agents/memory.md` asks every agent to search the memory before its first edit, and nothing checked it. CI can't see a thread. T3 records every thread's tool calls in one SQLite file, `~/.t3/userdata/statev2.sqlite`, whichever provider runs it (Claude, Codex or Antigravity), with the checkout each works in. Every agent commits through git on this server, so a git hook runs for all of them, and `prepare-commit-msg` runs under `--no-verify` too. Measured against the live record on Nov 26, 2026:

- The Antigravity threads for LOC-21, LOC-23 and LOC-17 each searched before their checkout's first edit. LOC-23 searched at 04:43:37Z and its Claude delegate first edited at 04:51:20Z; LOC-17 at 04:45:16Z, then 04:51:02Z; LOC-21 at 04:44:32Z, and its delegate edited through a Python heredoc, which T3 doesn't record. The issue's "3 of 4 skipped" came from what the threads said, not what they did.
- Across the 123 checkouts with T3 threads since Nov 24, 24 had an edit before any search in their family. All were delegate worktrees of long autopilot threads on Nov 23 to 25, such as `t3-64f78734-c288ec253a8ce3e1`: first edit 2026-11-24T15:37:06Z, the family's first search 2026-11-25T02:16:35Z. The command prints `skipped` for it, though the worktree is gone.
- `node src/tools/memory-search.ts` answers in about 70 to 95 ms on the 2.3 GB record, against 25 ms for Node starting with nothing to run.

**Considered options:**

- Rejected: each agent's own hooks, such as Claude Code's `PreToolUse`. One can stop an edit before it happens, but Codex and Antigravity have no shared equivalent, so it would cover one provider in three.
- Rejected: a line each agent writes in its PR body about its own search. Nothing checks it, and the threads behind LOC-44 misreported what they had done.
- Rejected: stopping the push in the pre-push hook. Nothing reaches the PR, and the commits already made can't be fixed without a force-push, which T3's agents can't do.
- Rejected: a PR comment from a hook. No PR exists at a branch's first push.

The costs:

- It reads T3's private schema, which changes with T3's nightly builds. A change turns every trailer into `unknown`, which passes; `node src/tools/memory-search.ts` on any checkout shows it.
- An edit made through the shell (`sed -i`, a heredoc) isn't in T3's record, so a thread that edits only that way is judged at its first commit.
- A commit with no trailer carries no verdict and passes: one made with `SKIP_SIMPLE_GIT_HOOKS=1`, off this server, or while the hook is missing from the hooks folder every worktree shares. T3 runs `bun install --frozen-lockfile` when it makes a worktree, which installs the hooks from that branch's `package.json`, so a new worktree on a branch older than this decision takes the hook out until the next one puts it back.
- A commit in the project folder itself, where T3 records no worktree for a thread, says `unknown`, as does one made outside T3.
- A commit written in an editor gets no trailer. Git runs the hook before the editor opens, when the message holds only comments, and stamping it then would commit a message that is only the trailer. Agents commit with `-m` or `-F`.
- Codex threads share one Codex process, whose `T3CODE_THREAD_ID` can name another thread. That thread isn't in the checkout, so the one family working there is judged, and a checkout shared by several families says `unknown`.
- A long-lived root thread's old search covers its later delegates, even in another area.
- The trailers land in squash-merge messages on `main`.
- CI reads the PR body the event carried, so an edited body counts from the next push.

**Changes:**

- Nov 29, 2026, superseded by decision 146: Mem0's hooks search the memory at each session's first prompt, so there is no search step left to check. `src/tools/memory-search.ts`, its test and the `prepare-commit-msg` hook are removed, and commits carry no `Memory-search:` trailer.
