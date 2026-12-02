# The shell guard

Claude's shell calls in a checkout of this repository go through one guard first, `.claude/hooks/agent-guard.mjs` (decision 147). Codex's and Antigravity's go through it once `npm run guard:install` registers it for them (Installing it). It reads the call as the shell would run it, checks it against the rules below, and stops one that breaks an enforced rule, with the rule's name and what to do instead. Until Ronny writes a `mode.json` (Modes), only K1 is enforced: every other rule records what it catches and stops nothing.

## Process cleanup

Stop only a process you started or one whose working directory or arguments put it inside your worktree. Stop it by PID. Never kill by name or pattern or pause a process with SIGSTOP. Rule K1 checks shell calls and `test/process-kill-fence.test.ts` checks repository code and scripts.

On the shared server, read `/home/lcb-claude/localcardboard/SERVER.local.md` for host limits, tools and runbooks. Worktrees have no local copy. The server file gives one host-only exception for an orphaned Claude desktop reconnect process. Verify that the process matches the identification under “Background work” in the server file, its parent is PID 1, and it has no children. Then stop that PID and tell Ronny. Never touch a process under `t3code.service`.

## When it stops a call

The reason names the rule (`agent-guard G2: …`) and the way to do the job without breaking it. Do that. Never work around a stop: another tool, a script that runs the same command, or a rewording that the guard can't read is the same break.

A stop that is wrong, a command that breaks no rule below, is a false hit. Say so in your finish report with the command and the rule, so the rule gets fixed in a PR of its own (Changing the guard).

## The rules

| Rule | Stops | Lets through |
| --- | --- | --- |
| K1 | `pkill`, `killall`, `kill $(pgrep …)`, `pgrep … \| xargs kill`, and `kill -STOP` however the signal is written (`-19`, `-sSTOP`, `-s 19`, `--signal=SIGSTOP`) | `kill <pid>`, `kill -9 -19` (signal 9 to process group 19), `fuser -k <port>/tcp`, and kill words in quotes or comments |
| K2 | `systemctl` stop, kill, disable or mask of `t3code.service` or `lcb-share.service`, including unit patterns that match them. Also catches restart forms for T3 Code, exit of the user manager, and tmux shutdown or deletion of other sessions on the shared socket. | `systemctl --user restart lcb-share.service`, `tmux kill-session -t <name>`, and `tmux -L <name> kill-server` for a server of your own |
| K3 | | Records explicit `kill` requests for `SIGTSTP`, `SIGTTIN` or `SIGTTOU` (Linux signals 20, 21 and 22). Other rules can still stop the call. |
| G1 | `--no-verify` on commit, push, merge, rebase or am; `git commit -n`; `SKIP_SIMPLE_GIT_HOOKS`; `core.hooksPath` set through `git config`, `git -c` or an environment variable; and a change to a file in `.git/hooks`, named by its path or a glob | `git commit --no-gpg-sign`, `git push -n`, `git config --get core.hooksPath`, and reading a hook |
| G2 | `--force`, `-f` (in a cluster too, `-4f`), `--force-with-lease`, `--force-if-includes`, `--mirror`, `--prune`, a `+refspec`, a push that deletes `main` or `master`, and `gh pr merge --auto` (`gh pr -R <repo> merge --auto` too) | Everything else. To bring a PR branch up to date, `git merge origin/main` and push (decision 152) |
| S1 | A read, copy or write of a key, a token or a `.env` file: anything in `~/.ssh` (but `known_hosts`, `config`, `authorized_keys` and `*.pub`), `~/.aws`, `~/.mem0`, `~/.config/lcb-github` and `~/.cache/lcb-github`, `~/.config/localcardboard/anthropic-api-key` and `mem0.env`, `~/.transitions-dev.json`, `~/.codex/auth.json`, `~/.codex/.credentials.json`, `~/.claude/.credentials.json`, `~/.t3/userdata/secrets`, `~/.t3/userdata/providers/antigravity/*/antigravity-acp/acp_token.json`, any `api-key` in your home, any `mcp_oauth_tokens.json` or `antigravity-oauth-token`, `/proc/*/environ`, and `.env` or `.env.*` | `ls`, `stat`, `test`, `chmod`, `readlink`, `realpath`, `du`, `file`, `wc` and `find` without `-exec` or `-delete`; `ssh -i <key>`; `.env.example`; `~/.t3/service.env`; and the file `request_secret` hands you (`~/.t3/userdata/secrets/files/`), read in the command it was asked for |
| R1 | `rm -r` or `find -delete` of `/`, your home or anything above it, a `.git`, the main checkout or anything in it (from a call run outside it), another worktree, `~/.t3`, `~/.t3/userdata`, `~/.claude`, `~/.codex`, `~/.gemini`, `~/.agents`, `~/.config`, `~/.bun` and `~/.local/bin` or a folder directly inside one, anything in `~/.ssh`, `~/.mem0`, `~/.t3/worktrees` or the guard's own folder, and a path that starts with a variable the guard can't see (`"$DIR"/`) | A delete inside your own worktree (`.next`, `node_modules`, scratch files, a worktree you made inside it), in `/tmp`, of a folder `mktemp` made earlier in the line, and deeper inside the folders above (`~/.claude/skills/<one>`). `find -delete` deletes its start folder too, so `find . -delete`, `-type f` and `-mindepth 1` count as a delete of the folder; `find . -name '*.tmp' -delete` doesn't, as no pattern there matches the folder's own name or `.git`. A `find` with `!`, `-not`, `-o`, `-or` or `,` counts too, as the guard doesn't work out what those leave out |
| B1 | `git branch -D`, `git branch --delete --force`, `git worktree remove --force` and `git update-ref -d` | `git branch -d`, which refuses an unmerged branch, `git worktree remove`, and `npm run branches:prune`, which archives merged `t3/` branches instead of deleting them (decision 148) |
| P0 | A call the guard can't fully analyze. Examples include an empty command, input in the wrong dialect shape, invalid UTF-8, a command holding a NUL, more than three nested shells, argument combinations skipped at the analysis limit, a shell reading commands from a pipe or process substitution, a stdin still open after 1.5 s, and the guard's own error. | |

The guard resolves option prefixes for the command options it tracks. For Git, it checks declared hook settings and forced push refspecs set through Git config or supplied inline. It also classifies direct writes to named repository Git config files under G1. Git config reads and changes to unrelated keys through Git remain allowed. For copy tools, target directory options count as destinations. For curl, the guard checks literal local file URLs used as input, including URLs supplied through its URL option.

## How it reads a call

The guard parses the line itself (`.claude/hooks/call.mjs`): quotes, `$'…'` and its escapes (`\x41`, `\u0041`, `\101`), variables and `${NAME:-default}`, `$(…)` and backticks, `<(…)`, redirects, heredocs and comments. It looks past `env` (`env -S` too), `timeout`, `nohup`, `command`, `builtin`, `exec`, `xargs`, `sudo`, `nice`, `ionice`, `stdbuf`, `setsid` and `flock` (`flock … -c` too) to the command they run. It checks each command `find -exec`, `-execdir`, `-ok` or `-okdir` would run, with `{}` set to the start folder or a matching path. It checks entries in each start folder and looks for known secrets below it. It reads into `bash -c`, `eval` and a shell's heredoc or `<<<` text, past the shell's own options (`bash --norc -e -c`), up to three shells deep. It follows what the line itself sets: `NAME=value`, `NAME+=value` and `export NAME=value`, `cd`, `pushd` and `popd`, `for NAME in …` lists, `$(pwd)` and `$(mktemp …)`, and `~`, `~+` and `~<user>`. A brace list, a `for` list and a variable that may hold several values are checked one value at a time: every combination while a command has at most 64, and past that each value in at least one. With more than 64 folder and command combinations, it checks the first command variant in every folder and the full set of command variants in the folder with the most variants. It matches globs against the disk, as the shell would, and reads a symlink to where it points.

For `-exec`, `-execdir`, `-ok` and `-okdir`, only tests before the action can restrict its input. `-name` and `-iname` match the basename. `-path`, `-ipath`, `-wholename` and `-iwholename` match the full path as `find` prints it, including a relative start. When any alternative in a path-filtered search could select a secret by basename, the guard also checks nested names. If that listing exceeds 5,000 entries or the start contains a shell glob, the guard keeps the known candidates it could not rule out.

When Codex supplies an outer shell and its command as argv, the command starts at the same depth as a string call. If the guard skips combinations, it reports P0 alongside any rules it found in the combinations it checked.

It can't see:

- A value set outside the line: a variable from an earlier tool call, a path read from a file, or what a `$(…)` other than `pwd` or `mktemp` prints. R1 treats a delete of such a path as protected; S1 lets a read of one through.
- A value the line sets some other way: `read`, `printf -v`, `mapfile`, `${NAME:=value}`, a `${NAME:-…}` default that holds another variable, or an alias or function the line defines. Nor a line continuation inside a word (`$\` and a newline).
- The arguments `xargs` reads from its input or a file (`xargs -a`, `xargs -I{} sh -c '…'`).
- Code an interpreter runs (`node -e`, `python3 -c`, a script file) or a command string handed to `tmux send-keys`, `tmux -c`, `watch`, `ssh` or `git -c alias.*`.
- A glob that only matches under `shopt -s dotglob` or `extglob`.
- Signals from terminal input or the terminal driver. K3 sees explicit `kill` requests in shell calls.
- The effective Git configuration already on disk or loaded at runtime. The guard does not read config contents or infer where a separately selected Git directory keeps them.
- URL inputs curl loads at runtime, including from configuration files. The literal URL check covers local paths declared in the call.

The `env` wrapper recognizes short options, full long options and unique long prefixes. The guard checks each input file against S1 in the wrapper's starting folder. It checks the child command in the folder selected by `env`, without carrying that directory change over to the next shell command. Arguments produced by `env -S` stay separate from the shell's other arguments. An unreadable option or an unknown split string value counts as P0.

## Modes

K3 is always shadowed (LCB-252). Set the mode of the other rules with `mode.json` in the guard's folder (`~/.local/share/lcb-agent-guard`).

```json
{ "default": "shadow", "rules": { "K1": "enforce", "G2": "enforce" } }
```

A shadowed rule records its hits and stops nothing. With no `mode.json`, K1 is enforced and every other rule, P0 included, is shadowed. A `mode.json` the guard can't read, or one that isn't a mode, enforces the configurable rules. Only Ronny changes it.

Once the guard's folder exists, each call updates `heartbeat.<dialect>` and adds a line to `decisions.jsonl`. The guard sets both files to mode `0600` before writing. The line has the time, the dialect, the command's SHA-256 and the rules it broke, each with its mode. For a call a rule caught, the line adds the command's shape. The shape omits quoted text, `=values`, token-shaped runs and everything after the first `<<` or `<<<` marker. An unquoted argument can still name a path. The log starts again past 5 MB, keeping one old file.

## Changing the guard

- The rules are in `.claude/hooks/guard-rules.mjs`, each agent's input and reply in `.claude/hooks/guard-dialects.mjs`, and the command and its modes in `.claude/hooks/agent-guard.mjs`.
- Every dialect lets a call through with exit 0 and empty stdout. For Antigravity, empty stdout gives no opinion so its own permission prompts still run. Antigravity reads `{}` as an empty-reason deny, and the guard never replies `allow` or `auto_approve`. Claude and Codex deny with exit 2 and the reason on stderr. Antigravity denies with exit 0 and `{"decision":"deny","reason":"…"}` on stdout.
- `test/agent-guard.test.ts` runs each case in `test/fixtures/agent-guard/rules.json` in all three dialects, against a made-up home (`test/fixtures/agent-guard/home.json`) that holds a placeholder for every secret, through `.claude/hooks/guard-self-test.mjs`, which each install also runs on its copy. A fixed false hit adds its command to `allow`. Add enforced rule cases under `deny`. Test K3 by checking its reply and decision log entry through the hook.
- `test/fixtures/agent-guard/real-commands.json` holds 400 commands agents ran here, from T3's record, sanitized: no address, host, account or personal name, no ID, token or key word, and nothing over 300 characters or on more than one line. The guard must let every one through.

## Installing it

Claude's hook (`.claude/settings.json`) runs the checkout's own guard. Codex and Antigravity run no guard until `npm run guard:install` registers one. From then on they run the copy in `~/.local/share/lcb-agent-guard/current`, which only `guard:install` changes, so a branch's guard reaches them only once it merges. Run it from the main checkout after a guard change merges:

- `npm run guard:install` fetches `origin/main`, copies the guard and its test table from that commit into `releases/<sha12>/`, runs the table on the copy and each hook command once, and only then points `current` at it. It registers `current` in `~/.codex/hooks.json`, writes `~/.codex/rules/lcb.rules` (Codex's own ban on `pkill` and `killall`, checked before any hook runs) and adds the `lcb-agent-guard` group to `~/.gemini/config/hooks.json`, linked into each T3 Antigravity provider's config. It keeps every other hook in those files, copies each file it changes to `backups/<time>/` first, and keeps the newest three releases.
- `npm run guard:install -- --rollback` points `current` at the release before it, after the same test, and `-- --self-test` reruns the test on `current`. Both checks validate each dialect hook against the checkout's current pass contract, so a pre-LCB-262 release whose Antigravity hook returns `{}` fails `--self-test` and is refused by `--rollback`. Upgrade with `npm run guard:install` from `main`, or revert a broken commit on `main` and re-run `npm run guard:install` to recover.
- `npm run guard:status` shows the release, whether `origin/main` as last fetched holds a different guard, the mode, each registration and heartbeat, and each dialect's calls and each rule's hits over the last 24 hours. It exits 1 when something needs fixing, a missing registration or release among them, and also while a dialect has run no call through the guard in 24 hours, `mode.json` turns a rule off, a heartbeat or decision log has permissions wider than `0600`, or the guard could not fully analyze a call in those 24 hours (P0). Until Codex and Antigravity are registered and running, it exits 1.
- `npm run guard:review-shadow` lists each command a shadowed rule caught over the last week (`-- --days <n>` for another span), by SHA-256, with its rules, how often it ran and its shape. Give each one a line in the review file (`review.txt` in the guard's folder, or `-- --review <file>`): `<sha256> TP <note>` for a true hit, or `<sha256> FP <note>` for a false one, which the rule must then stop catching. It exits 1 if a shadowed command has no review line or a caught call has no SHA-256. Run it before a rule moves to enforced.

At the weekly shadow review, look up each K3 hash in `decisions.jsonl` and its retained rotation, `decisions.jsonl.1`. Compare the decision time and dialect with stalled shell calls in the T3 run history. A K3 entry records a request before execution. An enforced hit on the same entry means the guard denied the call. Record the correlation and any repeated stall pattern in the existing review notes.

`test/agent-guard-install.test.ts` installs into a made-up home from a stand-in origin, never into yours.

`npm run host:check` reports H10 for the release, registrations and mode. H11 checks the heartbeats of providers that ran in T3 in the last 24 hours. Both checks warn before installation.
