# The shared memory

For every agent. What Ronny has told agents about how to work, project state the repo does not record, and pointers to where things live are kept in Mem0 (decision 146). Claude, Codex and Antigravity each run the `mem0` plugin, which reads and writes the same memories for this repository.

No agent keeps notes of its own beside it. Claude's own memory folder is switched off for this repo (`autoMemoryEnabled` in `.claude/settings.json`), Codex's memory feature is off, and Antigravity has none.

## How Mem0 works here

- The plugin's hooks record each session: what Ronny writes, what you reply, and some tool results, such as changed files and failed commands.
- Claude and Codex send the record to Mem0 in batches: every five exchanges, sooner after a large one, at a compaction, at the session's end, and after five idle minutes. Antigravity sends a batch at the end of each turn.
- Mem0 extracts memories from each batch. A shared memory belongs to the repository and every agent reads it. A personal memory belongs to the account.
- At a session's first prompt, when it has at least 20 characters by default, the hooks search Mem0 and add up to five memories to the prompt. Later prompts get no automatic search.
- The plugin adds one tool, `search_memories`, and six skills. You call `search_memories` yourself and may run the `status` skill. Ronny types the other five: `search`, `remember`, `forget`, `pause` and `resume`.

## Resuming a thread

After compaction, a handoff or a provider switch, read the T3 thread with `t3_thread_read` before editing. A handoff carries at most 64 KB and omits attachments, tool state and reasoning.

## Before a task

- Read the memories the hooks added to your first prompt.
- When your first prompt carried no memories, or they don't cover the area you are about to work in, call `search_memories` with a direct question about it before the first edit. Search again when the work moves to another area.
- When a broad question returns noise, narrow it with `category` (`project_knowledge`, `decisions_and_constraints`, `workflows`, `problems_and_fixes` or `results`). When you work in a subfolder of the repository, `scope: "dir"` narrows the shared memories to that subfolder.
- A memory says what was true when it was captured, and it can name the branch it was learnt on. Check a file, a command or a flag it names before relying on it.
- When your session has no `search_memories` tool, or a search fails, say so in your reply to Ronny and carry on. Never guess what a memory says. The `status` skill reports whether capture is on, whether the API key works, and the `repo_id`.

## Keeping a fact

- No tool writes a memory. Mem0 extracts memories from what you and Ronny say, so you keep a fact by stating it plainly in your reply, with the names, values and paths it depends on.
- State one when Ronny corrects how you work, states a standing preference, or tells you something about the project that the repo does not record and a later session needs.
- A fact is worth stating when it would change how an agent works in a later session and outlasts the task it came from. What you just did, a plan and a status report are not.
- When Ronny asks you to remember something, restate it in one or two sentences. Tell him it goes to Mem0 with the session's next batch, and that Mem0 decides what it keeps. Never claim a memory was saved, and never invent a memory ID.
- A decision with a real trade-off goes in `docs/adr/` and a term in `GLOSSARY.md` (`docs/agents/domain.md`). A memory never takes the place of either.

## An approach that failed

- When a task rules out an approach, such as a fix that didn't hold or a tool that can't do the job, add a comment to its Linear issue that starts with `Ruled out:`. Name what was tried, what showed it failed, and the date.
- With no Linear issue, put the comment on the PR.
- A memory can lose that detail. The next agent on the issue reads its comments.

## Handing work to another agent

- After a compaction, a handoff or a switch of provider, read this thread's record with T3's `t3_thread_read` before the next edit. A handoff carries at most 64 KB, and it drops attachments, tool state and reasoning.
- Put a file that another agent must read in the worktree or in `~/.t3/userdata/attachments`. Never hand over a path under `$TMPDIR` or `/tmp`.
- T3 starts each Antigravity run with its own `TMPDIR` under `~/.t3/userdata/antigravity-tmp/`, so `$TMPDIR` names a different folder in each agent. Files under `/tmp`, Claude's scratchpad among them, can be cleared before the other agent reads them.

## After a task

- When your change makes a memory wrong (a decision, a file, a command, a flag, or project state it names), state the corrected fact in your reply and name the fact it replaces. Tell Ronny which memory you corrected.
- When Mem0 judges that the new fact contradicts an older memory, it marks the older one superseded and keeps it. The plugin's searches leave superseded memories out.
- When you spot an out-of-date memory on the way, correct it the same way.

## What never goes in

The hooks capture what is said in a session, so what stays out of memory is what stays out of your prompts and replies.

- Secrets. Never write a key, a token or a password in a reply or on a command line. The plugin redacts values that look like credentials, but a redaction can miss one.
- Server facts, network addresses, host names, SSH targets, paths to keys or tokens, and account names. They belong in `SERVER.local.md`, and a memory that repeats one is not their record.
- Anything the repo already records. Name the file instead of restating it.

## Removing memories

- Removing a memory waits for Ronny. The plugin has no tool that edits or removes one memory. Mem0's own CLI can, and only Ronny uses it.
- The `forget`, `pause` and `resume` skills are Ronny's to run. `forget` asks him to confirm in the conversation, then deletes the account's personal memories for this repository. It deletes the shared memories too only with `--include-project-memory`, when he asks for that as well. Every `forget` also deletes this repository's session records on this machine. Tell him both before he confirms.

## Checking Mem0's status

- The `status` skill runs the plugin's `memory_cli.py` with `status --json` and then with `doctor`, for the provider it runs in.
- When the skill's paths are unset, as in a Codex shell, or when you check another provider, run the CLI yourself. Put `--harness` and `--plugin-data-dir` before `status` or `doctor`: `python3 <CLI> --harness <harness> --plugin-data-dir <data folder> status --json`.

| Provider | Harness | CLI | Data folder |
| --- | --- | --- | --- |
| Claude | `claude-code` | `~/.claude/plugins/cache/mem0-plugins/mem0/<version>/core/memory_cli.py` | `~/.claude/plugins/data/mem0-mem0-plugins` |
| Codex | `codex` | `~/.codex/plugins/cache/mem0-plugins/mem0/<version>/core/memory_cli.py` | `~/.codex/plugins/data/mem0-mem0-plugins` |
| Antigravity | `antigravity` | `~/.gemini/config/plugins/mem0/core/memory_cli.py` | `~/.t3/userdata/providers/antigravity/<instance>/antigravity-acp/plugin_data/mem0` |

- Inside Antigravity, the CLI finds its data folder through `ANTIGRAVITY_APP_DATA_DIR`. Outside it, a check without `--plugin-data-dir` reads the empty fallback `~/.mem0/antigravity-plugin` and reports `events: 0` (LCB-242).
