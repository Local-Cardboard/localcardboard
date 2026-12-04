# Session context and handoffs

Local Cardboard uses no external or per-agent automatic memory plugin (decision 158). Claude's own memory folder stays off for this repo (`autoMemoryEnabled` in `.claude/settings.json`), Codex's memory feature stays off, and Antigravity has none.

## Where durable knowledge goes

- A decision with a real trade-off goes in `docs/adr/` and a term in `GLOSSARY.md` (`docs/agents/domain.md`).
- Standing workflow preferences belong in `AGENTS.md` or the topic guide under `docs/agents/`.
- Server facts, host names, network addresses and secret paths belong in `SERVER.local.md` (local only, never committed).

## An approach that failed

- When a task rules out an approach, such as a fix that didn't hold or a tool that can't do the job, add a comment to its Linear issue that starts with `Ruled out:`. Name what was tried, what showed it failed, and the date.
- With no Linear issue, put the comment on the PR.

## Resuming or handing off a thread

- After a compaction, a handoff or a switch of provider, read this thread's record with T3's `t3_thread_read` before the next edit. A handoff carries at most 64 KB, and it drops attachments, tool state and reasoning.
- Put a file that another agent must read in the worktree or in `~/.t3/userdata/attachments`. Never hand over a path under `$TMPDIR` or `/tmp`.
- T3 starts each Antigravity run with its own `TMPDIR` under `~/.t3/userdata/antigravity-tmp/`, so `$TMPDIR` names a different folder in each agent. Files under `/tmp`, Claude's scratchpad among them, can be cleared before the other agent reads them.
