---
status: accepted
date: Nov 29, 2026
---

# One shell guard for Claude's, Codex's and Antigravity's shell calls

One guard, `.claude/hooks/agent-guard.mjs`, checks a shell call before it runs, for Claude, Codex and Antigravity alike. Each agent's registration names its dialect with `--dialect=claude`, `--dialect=codex` or `--dialect=antigravity`; the guard never guesses it from the input. It reads the line the way the shell would run it (`.claude/hooks/call.mjs`) and checks it against seven rules (`.claude/hooks/guard-rules.mjs`): K1, a kill by name or pattern, or `kill -STOP`; K2, a stop of T3 Code, the share server or the tmux server; G1, a skipped or changed Git hook; G2, a force-push, a deleted `main`, or auto-merge; S1, a read or write of a secret; R1, a recursive delete of a folder the server needs; and B1, a delete of a branch or worktree that may hold unpushed work. It answers in the dialect's form (`.claude/hooks/guard-dialects.mjs`): exit 2 with the reason on stderr for Claude and Codex, and exit 0 with a `{"decision":"deny"}` reply for Antigravity, whose pass is empty stdout with exit 0 and never `allow` or `auto_approve`. A call the guard can't read, its own error, and a stdin still open after 1.5 s count as rule P0, and when the guard can't run at all, the registration's fallback stops the call. Each rule is enforced, shadowed (recorded, never stopped) or off, as the guard folder's `mode.json` says. With no `mode.json`, K1 is enforced, as the hook it replaces did, and every other rule, P0 included, is shadowed until its recorded hits have been read. Claude's registration is in the repository's `.claude/settings.json`, so Claude runs the guard in every checkout of `main` from the day it merges. Codex's and Antigravity's live on the host and point at an installed copy of the guard, which `npm run guard:install` copies from `origin/main`, tests and swaps in whole; until it first runs, they run no guard. How each rule reads a call, and what none of them can see, is in `docs/agents/agent-guard.md`.

**Why:** The Nov 29, 2026 T3 audit found the only shell guard here was Claude's kill ban (`bash-guard`), while Codex and Antigravity sessions share the same server, checkouts, keys and branches. It also found that the ban let any call it couldn't read through, and that an agent's habits, such as `--no-verify`, force-pushing a PR branch and `cat` of a key file, are each a single command.

- One guard, with each agent's input and reply in one small module, keeps one set of rules for three agents. A rule fixed for one is fixed for all.
- Declaring the dialect keeps a call from one agent from passing as another's. A call that doesn't fit its dialect is P0.
- Each check runs on the line as the shell expands it: past wrappers such as `env`, `timeout`, `flock` and `xargs`, into `bash -c`, `eval`, a shell's heredoc and the commands `find -exec` runs, up to three shells deep, with the variables, `cd`s, `for` lists, braces and globs the line sets, each value a list may take checked in turn. LCB-244's cases, such as `A=~/.ssh; cat "$A/t3-device-host"`, are a `cd` and a glob away from a plain-text match.
- Shadow first: every rule was run over all 61,000 distinct commands in T3's record before it was written down. Each false hit found there was fixed in the rule, and 400 of those commands, sanitized, are the test's allow list. A rule moves to enforced when its recorded hits in real sessions are all true ones. `npm run guard:review-shadow` lists each by SHA-256 and exits 1 until each has a TP or FP line, and `npm run guard:status` exits 1 while an agent's calls stop reaching the guard, a rule is off, or a call couldn't be read.

**Considered options:**

- Rejected: a guard per agent. Three copies of the rules drift, and the audit found the one that existed covered one rule in seven.
- Rejected: guess the dialect from the input's shape. A Claude call with a `toolCall` field would read as Antigravity's.
- Rejected: match the command's text against patterns. The audit's cases go through a variable, a `cd` or a glob, and a pattern that catches them also catches prose in a commit message.
- Rejected: let an unreadable call through, as `bash-guard` did (plan #382). An attacker or a bug that makes the call unreadable then skips every rule. P0 is shadowed while the rollout starts, so a new hook payload is recorded before it is ever stopped.
- Rejected: enforce every rule at once. A false hit stops real work in every session on the server.
- Rejected: Codex's own `execpolicy` rules for everything. They match a command's first words only, so they keep the two plain kill rules (`pkill`, `killall`) as a second line, and the guard does the rest.

The costs:

- A value set outside the line can't be seen: a variable from an earlier tool call, a path a script reads from a file, a `$(...)` that prints a path. R1 treats a delete of such a path as protected; S1 lets a read of one through. Code an interpreter runs (`node -e`, `python3 -c`) and a command string handed to `tmux send-keys`, `watch` or `ssh` aren't read at all. The other forms no rule sees yet are listed in `docs/agents/agent-guard.md`, under "It can't see".
- Reads that only name a folder holding a secret (`grep -r . ~/.ssh`) are caught; reads by a tool with its own idea of a folder (`rsync`, an editor) aren't.
- `.env` and `api-key` are secrets by their name alone, so a word such as `jq '.env'` counts as a read when a `.env` file sits in that folder.
- Each call costs a Node start and a parse, under 80 ms warm here; the PR records the measured median.
- The guard records each call's SHA-256 and, for a call a rule caught, its shape with quoted text, heredoc bodies, here-string text, `=values` and token-shaped runs left out, in `decisions.jsonl` in the guard's folder, which only this account can read. An unquoted argument stays, so a command's shape can still name a path.
- Claude's hook matches Bash calls only, so an edit through Claude's Edit tool isn't checked. That keeps a way to fix a wrong rule, and leaves Edit unguarded.

**Changes:**

- Nov 29, 2026, Antigravity pass reply: changed from `{}` to empty stdout with exit 0 (LCB-262). In `agy` 1.5.19 ACP, `{}` omits `decision`, which deprecated-field migration treats as `allowTool: false` and turns into a deny with an empty reason. Empty stdout gives no opinion so Antigravity's own permission flow runs in every mode, and `auto_approve` (not `allow`) is what skips permission prompts.
