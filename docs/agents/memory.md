# The shared memory

For every agent. What Ronny has told agents about how to work, project state the repo does not record, and pointers to where things live are kept in Mem0 (decision 146). Claude, Codex and Antigravity each run the `mem0` plugin, which reads and writes the same memories for this repository.

No agent keeps notes of its own beside it. Claude's own memory folder is switched off for this repo (`autoMemoryEnabled` in `.claude/settings.json`), Codex's memory feature is off, and Antigravity has none.

## How Mem0 works here

- The plugin's hooks record each session: what Ronny writes, what you reply, the files you change and the commands that fail. They send it to Mem0 in batches: every five exchanges, at a compaction, at the session's end, and after five idle minutes.
- Mem0 extracts memories from each batch. A shared memory belongs to the repository and every agent reads it. A personal memory belongs to the account.
- At a session's first prompt the hooks search Mem0 and add up to five memories to the prompt.
- The plugin adds one tool, `search_memories`, and six skills. You call `search_memories` yourself and may run the `status` skill. Ronny types the other five: `search`, `remember`, `forget`, `pause` and `resume`.

## Before a task

- Read the memories the hooks added to your first prompt.
- When the first prompt's memories don't cover the area you are about to work in, call `search_memories` with a direct question about it before the first edit. Search again when the work moves to another area.
- When a broad question returns noise, narrow it with `category` (`project_knowledge`, `decisions_and_constraints`, `workflows`, `problems_and_fixes` or `results`) or with `scope: "dir"` for the folder you work in.
- A memory says what was true when it was captured, and names the branch it was learnt on. Check a file, a command or a flag it names before relying on it.
- When your session has no `search_memories` tool, or a search fails, say so in your reply to Ronny and carry on. Never guess what a memory says. The `status` skill reports whether capture is on, whether the API key works, and the `repo_id`.

## Keeping a fact

- No tool writes a memory. Mem0 extracts memories from what you and Ronny say, so you keep a fact by stating it plainly in your reply, with the names, values and paths it depends on.
- State one when Ronny corrects how you work, states a standing preference, or tells you something about the project that the repo does not record and a later session needs.
- A fact is worth stating when it would change how an agent works in a later session and outlasts the task it came from. What you just did, a plan and a status report are not.
- When Ronny asks you to remember something, restate it in one or two sentences, and tell him it is saved when the session's next batch goes to Mem0. Never claim a memory was saved, and never invent a memory ID.
- A decision with a real trade-off goes in `docs/adr/` and a term in `GLOSSARY.md` (`docs/agents/domain.md`). A memory never takes the place of either.

## An approach that failed

- When a task rules out an approach, such as a fix that didn't hold or a tool that can't do the job, add a comment to its Linear issue that starts with `Ruled out:`. Name what was tried, what showed it failed, and the date.
- With no Linear issue, put the comment on the PR.
- A memory can lose that detail. The next agent on the issue reads its comments.

## Handing work to another agent

- After a compaction, a handoff or a switch of provider, read this thread's record with T3's `t3_thread_read` before the next edit. A handoff carries at most 64 KB, and it drops attachments, tool state and reasoning.
- Put a file that another agent must read in the worktree or in `~/.t3/userdata/attachments`, never in `/tmp` or `$TMPDIR`. T3 starts Antigravity with a private `TMPDIR` under `~/.t3/userdata/antigravity-tmp/`, and an Antigravity session could not read a Claude scratchpad under `/tmp`.

## After a task

- When your change makes a memory wrong (a decision, a file, a command, a flag, or project state it names), state the corrected fact in your reply and name the fact it replaces. Mem0 updates the memory that the new fact contradicts. Tell Ronny which memory you corrected.
- When you spot an out-of-date memory on the way, correct it the same way.

## What never goes in

The hooks capture what is said in a session, so what stays out of memory is what stays out of your prompts and replies.

- Secrets. Never write a key, a token or a password in a reply or on a command line. The plugin redacts values that look like credentials, but a redaction can miss one.
- Server facts, network addresses, host names, SSH targets, paths to keys or tokens, and account names. They belong in `SERVER.local.md`, and a memory that repeats one is not their record.
- Anything the repo already records. Name the file instead of restating it.

## Removing memories

- Removing a memory waits for Ronny. The plugin has no tool that removes one memory. Mem0's own dashboard and CLI do, and only Ronny uses them.
- Run the `forget`, `pause` and `resume` skills only when Ronny asks. `forget` deletes every memory the account holds for this repository.

## Checking Mem0 from outside a provider

- The `status` skill runs the plugin's `memory_cli.py` with `status --json` and with `doctor`, for the provider it runs in.
- A check from a plain shell or from another provider passes `--harness` (`claude-code`, `codex` or `antigravity`) and `--plugin-data-dir` for the provider it checks. Claude's folder is `~/.claude/plugins/data/mem0-mem0-plugins`, and Codex's is `~/.codex/plugins/data/mem0-mem0-plugins`.
- Antigravity's hooks write to its T3 provider folder, `~/.t3/userdata/providers/antigravity/<instance>/antigravity-acp/plugin_data/mem0`. A check of Antigravity without `--plugin-data-dir` reads the empty fallback `~/.mem0/antigravity-plugin` instead and reports `events: 0` (LCB-242).
