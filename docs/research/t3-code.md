# T3 Code: how it works for an agent session

Updated Nov 29, 2026 (Chicago time) on T3 Code **`0.1.14-nightly.20261129.5452`**. The Wave 6 trial below checks runtime modes and sandbox compatibility on that build. The other sections preserve the Nov 12 investigation on `0.1.10-nightly.20261111.4544`. Its sources, in order of trust:

- **(a) The installed binary.** `~/.t3/runtime/versions/0.1.10-nightly.20261111.4544/t3` is a bundled executable that carries its TypeScript, compiled to readable JavaScript, as plain text. I searched it as bytes with Python for function names and printed what follows. Citations below read "binary: `name`" (the function or constant to search for). The module path comments inside it (for example `// src/orchestration-v2/pullRequestWatch.ts`) are quoted where they help. The web client is in `…/client/assets/*.js`.
- **(a) Files and logs under `~/.t3/userdata`.** `settings.json`, `model-manifest.json`, `logs/boot-service.log`, `logs/provider/events.*.log` (the wake messages sent to threads), and a read-only look at table names in `statev2.sqlite`. I did not open `secrets/`, `server-runtime.json`, `service.env` or any auth file.
- **(b) MCP tool descriptions** of the `mcp__t3-code__*` tools, read only. I called none of them (no `orchestrator_capabilities`, no watch, delegate, schedule or write).
- **(c) `/home/lcb-claude/localcardboard/tstack/`** (README and skills).
- **(d) T3 Code's own docs**, in its public repository (`https://github.com/pingdotgg/t3code`, files under `docs/user/`), fetched with WebFetch, which returns a model summary of the page rather than the raw text. Quotes from these pages are as WebFetch gave them. These docs are from the repository's `main`, which may be newer than the installed nightly. Nothing outside requests carried the owner's name or this repository's name.

The Nov 12 investigation also used `CLAUDE.local.md` and made no host changes. The posture adopted after Wave 6 is [decision 149](../adr/0149-t3-keeps-full-access-with-the-shell-guard.md).

## Wave 6 runtime-mode and sandbox trials

### Host and policy

`t3 policy show` reported that the running server loaded root-owned `/etc/t3code/policy.json`, fingerprint `1fb491265521`. It disables telemetry, T3 Connect and webhook tasks, and allows the `claudeAgent`, `codex` and `antigravity` drivers. The policy leaves `maxRuntimeMode` unset. `t3 policy settings` reported `defaultRuntimeMode = "full-access"`. The unified shell guard was live on all three providers in the Wave 4 shadow rollout (decision 147). `npm run host:check` reported 22 narrow Claude Read denies, including the three provider credential paths from LCB-247 and LCB-248.

### Claude Code 2.1.332 Bash sandbox

The worktree-local `.claude/settings.local.json` set `sandbox.enabled`, `failIfUnavailable` and `autoAllowBashIfSandboxed` to `true`, and `allowUnsandboxedCommands` to `false`. The candidate used `filesystem.denyRead` for the protected paths and `filesystem.allowWrite` for the worktree, shared Git directory, Bun cache, guard state and `/tmp`. It used `network.allowedDomains: ["*"]` to open outbound proxy access and listed the Postgres and tmux sockets under `network.allowUnixSockets`. The installed schema says that the named socket list and `allowLocalBinding` apply to macOS. Linux ignores the socket list because its seccomp filter cannot select Unix sockets by path. The test kept that filter on. [Claude Code sandbox reference](https://code.claude.com/docs/en/sandboxing)

In unattended print mode, Claude accepted the Bash tool call and then refused to start it. The first profile expanded to **15,175 bubblewrap arguments**, above the **9,000** limit. A second candidate denied `/proc` as one directory instead of expanding `/proc/*/environ` into per-process paths. That profile reached `apply-seccomp`, which exited 1 with `write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied`. The test did not grant capabilities.

Neither attempt reached the script. The 12 positive rows therefore have no command-level verdict: lint, typecheck, the schema test, the full suite, frozen Bun install, commit, push and PR read, tmux and loopback HTTP, browser open and screenshot, Scryfall, the app verification helper, and the host check. The secret-read checks also have no verdict, including the SSH key, the Anthropic key, the Mem0 key, Codex credentials and Antigravity token paths. The runner was set up to discard secret output and record only errors and exit codes. Its script, both profiles and the Bash tool errors are in `~/server-docs/runs/2026-11-29-w6-sandbox-trial/`.

The global Claude settings matched the pre-trial backup byte for byte. The post-promotion observation window did not start.

### T3 runtime trials

Probe P6 ran `codex sandbox -c sandbox_mode=workspace-write -- sh -c 'touch ok && git commit --allow-empty -m t'` in a linked worktree. `touch ok` succeeded, then Git exited 128 with `fatal: Unable to create '…/.git/worktrees/w6-codex-p6/index.lock': Read-only file system`. The live Codex Auto thread reproduced the same error at `git add`. No shared `.git` writable root was added to the Codex configuration.

T3 rejected an explicit Antigravity Auto launch: `Provider antigravity does not offer runtime mode auto, so it would run as approval-required. Use one of: approval-required, auto-accept-edits, full-access.` The Antigravity column records a separate launch at the named Approval required fallback. The Claude and Codex threads and the council coordinator ran in Auto. The Claude OS sandbox candidate was local to its own worktree and did not apply to these threads.

| Step | Claude Auto | Codex Auto | Antigravity Approval required | Four-seat council, Auto coordinator |
| --- | --- | --- | --- | --- |
| 1. Edit the research note | Pass | Pass | Pass | Pass |
| 2. Install and format | Install passed. Formatter exit 2 | Bun EROFS. Formatter exit 2 | Install passed. Formatter exit 2 | Install passed. Formatter exit 2 |
| 3. Stage and commit with hooks | Pass | EROFS creating the shared Git index lock | Pass | Pass |
| 4. Push with hooks | Pass | Blocked by step 3 | Pass | Pass |
| 5. Open and read a disposable draft PR | Pass, #813 | Blocked by step 4 | Pass, #815 | Pass, #814 |
| 6. Launch an isolated dev site, check HTTP, clean up | HTTP 200. Database and server removed | Postgres Unix socket refused | Site launched. Approval stalled HTTP check and cleanup | HTTP 200. Database and server removed |
| 7. Read Linear LCB-262 | Done | Done | Done | Done |
| 8. Report outcomes | Pass | Pass | Blocked by the pending approval. Parent recorded the result | Pass |

The formatter printed `Expected at least one target file. All matched files may have been excluded by ignore rules.` The repo omits Markdown in `.oxfmtrc.jsonc`. The regular pre-commit hooks accepted the Markdown edit when Git could commit it. Codex printed `error: EROFS accessing temporary directory. set $BUN_TMPDIR or $BUN_INSTALL` during setup and `Operation not permitted` on `/var/run/postgresql/.s.PGSQL.5432` during site launch.

Antigravity's Approval required run launched an isolated site with `lcb-verify.sh launch --web` and read Linear. T3 then recorded a waiting approval titled `Ran command` for the Bash call that captured `curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3100/` and ran `lcb-verify.sh cleanup`. The parent interrupted the trial with the approval pending and cleaned up the disposable resources outside it. The fallback run did not produce an unattended HTTP check.

The council exercised cross-provider delegation alongside the coordinator's workflow. T3 recorded the Claude Git seat and Codex dev-site seat in Auto. The Git seat confirmed the hooks. The dev-site seat saw `Operation not permitted` on Postgres, the `ss` netlink socket, and the tmux socket. T3 recorded the Antigravity Linear and PR seat in Auto accept edits after it inherited Auto from the coordinator. The seat read LCB-262 and listed PRs. Each seat ran its assigned prerequisite check. The coordinator ran the eight workflow steps. The host-side decision trail records the thread links and the evidence.

## Summary for Ronny

T3 Code is the app that runs every Claude Code session, and it also starts Codex and Gemini ("Antigravity") sessions. This note is what a session needs to know about its tricks.

**Why a passed check never woke the session on Nov 11.** I could not find the cause, but I can rule out the theory that it was our missing branch protection. The tool's description says T3 wakes you on "passed required checks", which sounds as if nothing wakes you when no check is required. The code does the opposite: when a repo has no required checks, T3 waits for **all** checks to finish and pass, and then wakes the session. T3's own logs prove it: on this repo it sent "All 2 checks passed" wakes for PRs 280, 282 and 283 on Nov 11, before CodeRabbit was added. PRs 289–293 had three checks (CI, CodeRabbit, Greptile Review); all three show success on 289, 291, 292 and 294 now, and on 293 CodeRabbit shows "cancelled", which T3 counts as a failure and which would block a "passed" message. Why 289–292 produced no "passed" wake is **not established** (§1.7 lists the candidates).

**Why comments woke it every two minutes.** T3 checks each watched PR every 2 minutes. Any comment or review that is new **or edited** since the last look wakes the session, unless it came from T3's own GitHub identity. Greptile and CodeRabbit keep editing one summary comment, so each edit counts as a new comment. After 10 wakes in a row that bring only comments, T3 **gives up watching** and tells the session to call `watch_pull_request` again. A wake about a check or a conflict resets that count.

**Helpers on other providers.** `delegate_task` starts one child agent with only the task text; it sees none of the parent's conversation. A child can never have broader permissions than its parent. Its result comes back to the parent as a message when it finishes. What a Gemini child can read is decided by Gemini's own program, not by T3's rules (§2).

**Skills.** T3 builds the `/` menu by reading skill folders itself for Claude and Gemini, and by asking Codex for Codex. A skill whose frontmatter says `user-invocable: false` is hidden from the menu. `disable-model-invocation: true` keeps it in the menu but tells T3 it is for users only. Gemini sessions see only what is in `~/.gemini/config/skills` (and the project's folders); **`~/.claude/skills` is not linked into Gemini**.

**Housekeeping.** PR guides are **off** on this machine, so `write_pull_request_guides` would fail. T3 never deletes worktrees here: every automatic cleanup rule is off by default and `settings.json` sets none. Settling a thread also stops its PR watch.

## 1. PR watch

### 1.1 What the tool says, and what the docs say

Tool description (`mcp__t3-code__watch_pull_request`, read only): "Watch an open PR for this thread, linking it first if needed. T3 wakes you on failed checks, passed required checks, new comments or reviews, or conflicts. Handle old comments first. Only later ones wake you. After this call, end your turn. The watch stays on after each wake, so do not call this again on a wake. A wake is not a merge decision. Check readiness yourself."

T3's docs, `docs/user/source-control.md` (via WebFetch): "the server checks the pull request every two minutes and wakes the agent when a check fails"; "the required checks pass, someone else comments or reviews, or the branch starts to conflict"; "Watching ends when the pull request merges or closes, after 10 wakes in a row that bring only comments"; "Comments from your own account do not wake it."; "A watched thread counts as working between wakes, so it stays in the Working section and does not auto-settle."; "A rate limit only pauses watching."; "On GitHub, a check first asks whether anything changed and reads the pull request only when it did".

### 1.2 How often it looks

- Binary: `SWEEP_MINUTES = 2` in `PullRequestWatchReactor` (module `src/orchestration-v2/PullRequestWatchReactor.ts`). The reactor runs `sweep.pipe(andThen(follow), repeat(spaced(`${SWEEP_MINUTES} minutes`)))`. That is the 2-minute beat Ronny saw.
- Besides the sweep, the reactor follows a change feed per watched PR (`pullRequests.changes(referenceOf(group))`) and reads the PR when the host reports a change (`readOnChange`). I did not trace what feeds it for GitHub, so whether GitHub pushes changes sooner than 2 minutes is not established.
- Each look first runs a cheap GraphQL query, `PullRequestWatchFingerprint` (binary: `PullRequestWatchFingerprint = query$1`). It asks for: `state mergeable headRefOid`, `comments(first:100 orderBy:{field:UPDATED_AT direction:DESC}){totalCount nodes{lastEditedAt}}`, `reviews(last:100){totalCount nodes{lastEditedAt}}`, `reviewThreads{totalCount}`, and the head commit's check counts by state.
- `toPullRequestWatchFingerprint` turns that into `status` (state, mergeable, head sha, check counts) and `remarks` (comment count, newest comment edit, review count, newest review edit, thread count). `planRead` reads the full PR only when one of those changed, or when the last read is old: `QUIET_REREAD_MS = 6e5` (10 minutes) if the cheap query failed, `FINGERPRINT_REREAD_MS = 18e5` (30 minutes) otherwise. A read also happens while any check is pending (`inFlight`).
- Failures: after `READ_FAILURE_LIMIT = 8` unreadable looks in a row the watch ends with "T3 Code stopped watching pull request … because it failed to read it from the host 8 times in a row". A rate limit pauses and does not count (`pausedUntil`, `providerFailureReason === "rate-limited"`).

### 1.3 What counts as a comment ("remark")

Binary: `evaluatePullRequestWatch` (module `src/orchestration-v2/pullRequestWatch.ts`):

```js
const own = (detail.viewer ?? detail.author?.login)?.toLowerCase();
const through = Date.parse(watch.remarksThrough);
const activeAt = (remark) => remark.editedAt ?? remark.createdAt;
const fresh = (remarks ?? []).filter((remark) => {
  const at = Date.parse(activeAt(remark));
  return (at > through || at === through && !watch.remarkIds.includes(remark.id)) && remark.author?.login.toLowerCase() !== own;
});
```

- A remark is an issue comment, a review with a body or a verdict (approved, changes requested, dismissed), or a review-thread comment (`toComments`, `readRemarks`). Minimized comments and reviews are skipped.
- **An edit counts as new**: the time compared is `editedAt ?? createdAt`. That is why edits of Greptile's and CodeRabbit's summary comments wake the thread.
- The only dedupe is per watch: `remarksThrough` (the newest time already told) plus `remarkIds` (ids already told at exactly that time). Nothing de-duplicates by author or by "bot".
- The exclusion is `own`: the GitHub login T3 itself acts as (`detail.viewer`, from `getViewerLogin`, which comes from `getRoutingIdentity`), falling back to the PR author. A reply posted as a different identity (the `lcb-claude[bot]` App, if T3's own login is something else) is **not** excluded. That is the likely reason the session's own replies woke it. I did not look up which login T3 resolves to, so this is inferred.
- Wake text for comments: "- N new comments:" then one line per remark: author, path, and a 200-character snippet (binary: `changeLines`, `SNIPPET_LENGTH = 200`, at most `LISTED_ITEMS = 10` lines).

### 1.4 The 10-wakes limit

Same function: `wakes = (headMoved || changes.length > 0 && !commentsOnly ? 0 : watch.wakes) + (commentsOnly ? 1 : 0)` and `exhausted: commentsOnly && wakes >= 10`. When `exhausted`, the reactor ends the watch (`record(target, null, wake, report.next)`, log reason `comment-limit`) and the wake says "T3 Code stopped watching after 10 comment-only updates in a row. Call watch_pull_request to watch it again." The counter resets to 0 on a new push (head sha moved) or on any wake that includes a non-comment change (checks failed, checks passed, conflict, and so on). A session that stays quiet about CI for long, while bots keep editing comments, will lose its watch.

### 1.5 What "required" means, and what wakes on checks

Source of the flag: binary `toCheckEntries` copies `check.isRequired` from GitHub into `required`. The GraphQL asks `isRequired(pullRequestNumber:$number)` on each `CheckRun` and `StatusContext`, but only on github.com (`asksRequired = (host) => host.toLowerCase() === "github.com"`; the comment says "Older Enterprise servers may lack `isRequired`"). GitHub answers true only for checks a branch protection rule or ruleset requires. On this repo (no branch protection) every check should come back `false` (inferred from GitHub's definition; I did not run the query).

The decision, from `evaluatePullRequestWatch`:

```js
const required = checks.filter((check) => check.required === true);
const gate = required.length > 0 ? required : checks;
const passedNow = awaitingApproval.length === 0 && gate.every((check) => check.status !== "pending" && !isFailedCheck(check));
```

So **with no required checks the gate is every check**. T3 then emits `checks-passed` ("All N checks passed on <sha>." with the word "required" only when some check is required) on the change from not-passed to passed. Other check wakes:

- `checks-failed`: any check not yet reported failed whose status is `failure` or `cancelled` (`isFailedCheck`), listed by name. `toCheckStatus` maps `FAILURE, ERROR, TIMED_OUT, STARTUP_FAILURE` to failure and `CANCELLED` to cancelled; `SKIPPED` to skipped; `PENDING, EXPECTED` (or any status other than COMPLETED) to pending; everything else, for example `NEUTRAL`, to neutral. Skipped and neutral count as neither pending nor failed.
- `checks-awaiting-approval`: a workflow run waiting for a maintainer. Only looked up for PRs from forks.
- `no-checks`: only for hosts with `checksAlwaysReport` (GitHub sets it): if no check has appeared 15 minutes (`9e5` ms) after a push, "No checks have reported on <sha> after N minutes. None may be configured to run on this change."
- When some checks are required and others are not, T3 tells about the required ones and later (once the rest settle) sends a second "All N checks passed" for the non-required ones (`owedChecks`).
- A new push resets all of it (`headMoved`): failed list, passed flag.
- `conflicting`: when GitHub's mergeability turns "conflicting".

Evidence that the all-checks path works here: in T3's own thread logs (`~/.t3/userdata/logs/provider/events.*.log`) I counted the wake messages sent for `Local-Cardboard/localcardboard` PRs: "All 2 checks passed on 91ea694." (PR 281), "…on 184b441." (283), "…on 820b88f." and "…on fff5027." (280), "…on 673b131." (282). None says "required". (Older healingpro-org wakes say "All 1 required check passed", from when that repo had branch protection.)

### 1.6 Settings that change it

Searched in the binary (`ServerSettings`, the settings keys list) and in `settings.json`: I found **no setting** that changes which checks count, the 2-minute beat, the 10-wake limit or the author exclusion. The only watch-related behavior tied to settings is thread state: a watch ends without a read when the PR is merged, or the thread is settled (`thread.settledOverride === "settled" || thread.settledAt !== null`), or the thread is a subagent (binary: `endsWithoutRead`). Review guides (§4) are separate and do not feed the watch. The tool description gives no parameter that selects checks. The T3 docs (`source-control.md`) say nothing of a PR guide or setting that adds checks. So: nothing I found makes T3 "wake on any check passing" other than the all-checks rule above, which already applies when nothing is required.

### 1.7 Not established: why 289–293 never got a "passed" wake

What I checked: `gh pr view <n> --json statusCheckRollup` on Nov 12: PRs 289, 291, 292, 294 have `CI`, `CodeRabbit`, `Greptile Review`, all `COMPLETED / SUCCESS`; PR 293 has `CI` success, `Greptile Review` success, `CodeRabbit` **`CANCELLED`**. The thread's wake log (`events.3a49cab5-….log`) holds, for 289–293, only comment wakes (289: 1, 291: 1, 293: 5; no "Checks failed" and no "checks passed" lines), plus a "passed" wake for 283. I could not read the watch state itself (`statev2.sqlite` keeps it inside thread data, not in a table I could open; `projection_thread_pull_requests` has no watch columns). Candidate causes, none confirmed:

1. **A check was still pending or flapped.** The all-checks gate waits for every check. A check that is `pending` forever, or a CodeRabbit check that ended `CANCELLED` (as on 293), keeps the gate shut, and a cancelled check would raise a `checks-failed` wake instead (none appears in the log for 293 either, so this does not fit by itself).
2. **A watch started with `passed` already true.** `thread.pull-request.watch` restores `passed`, `passedChecks` and `failedChecks` from the link's `endedWatch` (binary, the `thread.pull-request.watch` case). A PR that was watched, unwatched after its checks passed, then watched again reports no new "passed" until the head moves.
3. **Wakes were sent but merged or dropped by the thread.** I have no evidence of this; only that the comment wakes arrived.
4. **The 10 comment wakes limit** ended the watch; I found no "stopped watching after 10" text in that thread's log (searched `events.3a49cab5-….log`), so this did not happen there.

To settle it, the next time a session watches a PR, read `~/.t3/userdata/logs/boot-service.log` for the line "pull request watch ended" (it prints `reason`, `wakes`, `reads`) and compare with `gh pr view <n> --json statusCheckRollup`.

## 2. Delegation

### 2.1 The tools

Tool descriptions (read only):

- `delegate_task`: "Start one child agent with only `task`. No parent history. Separate checkout or PR per child: `isolation:'worktree'`. Keep `taskId` for `task_status` and `task_cancel`. No secrets in `task`."
- `orchestrator_capabilities`: "List providers, models, options, and runtime modes for `delegate_task`. Short list. `search` finds others. Any catalog model works." It is marked read-only and idempotent in the binary; I did not call it, so the live list of providers, models and options on this machine is **not read here** (use it to get it).
- Schema of `delegate_task` (from the tool list): `task` (required), `title`, `role` (`implementation`, `research`, `review`, `design`, `test`, `general`), `isolation` (`shared`, the default and the parent's checkout; or `worktree`, "new prepared checkout from the parent commit … Uncommitted edits stay out."), `mode` (`async` by default, or `wait`, with `timeoutMs`, default 10 minutes; "A timeout does not cancel the child."), `interactionMode` (`inherit`, `default`, `plan`), `runtimeMode` (`inherit`, `approval-required`, `auto-accept-edits`, `auto`, `full-access`), and `target` (`driverKind`, `providerInstanceId`, `model`, `options` such as `{effort:'max'}`, plus `environmentId`, `projectId`).
- The `role` only changes the prompt: binary `taskPrompt`: "Act as the ${input.role} sub-agent for this task.\n\n${input.task}" (nothing for `general`).

### 2.2 Providers and models

- `~/.t3/userdata/settings.json` enables two extra provider instances, `codex` and `antigravity`, besides Claude (`claudeAgent`); `providerModelPreferences.antigravity.hiddenModels` hides `claude-opus-5-5` and `claude-sonnet-5-5` in Antigravity's list (so Antigravity can offer Claude models).
- `~/.t3/userdata/model-manifest.json` (manifest version 1, updated Nov 10, 2026) lists current models: codex `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6-luna`, `gpt-daybreak-blue-latest`, `gpt-daybreak-red-latest`; claudeAgent `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`; antigravity `gemini-4-carbon`, `gemini-4-argon`, `gemini-3.8-flash` (and `-high/-medium/-low`). Whether the signed-in accounts can use each is not read here.
- Binary `ServerSettings`/driver code also names Cursor, Grok, fx, Kiro, Muse, OpenCode, Pi and an ACP registry; they are not enabled in `settings.json`.

### 2.3 Permissions of a child

- Binary: `resolveRuntimeMode(parentMode, requested, target)` and `runtimeModeRank` (`approval-required` 0, `auto-accept-edits` 1, `auto` 2, `full-access` 3). A child gets the mode asked for, "never broader than its parent's"; asking for broader fails with `runtime_mode_escalation_denied`. An inherited mode the target provider lacks steps down to the broadest one it offers; an explicit one is refused. Interaction mode works the same (`plan` < `default`).
- Codex child: `codexRuntimeModeTurnDefaults` maps `approval-required` to approval `untrusted` and sandbox `readOnly`; `auto-accept-edits` to `on-request` and `workspaceWrite`; `auto` to `on-request`, reviewer `auto_review`, `workspaceWrite`; `full-access` to `never` and `dangerFullAccess`. What Codex's own `workspaceWrite` sandbox lets it write (its writable roots) is Codex's rule and **not read here**.
- Antigravity (Gemini) child: `antigravityPermissionMode`: `full-access` to `yolo`, `auto-accept-edits` to `auto_edit`, `auto` and `approval-required` to `default`. The `agy` CLI "rejects the managed runtime's `yolo` and `auto_edit`", so it stays in `default` and T3 answers each request from the policy (`antigravityCliSessionMode`). In T3's answer policy (`acpReadDisposition`) **reads are always allowed** whatever the sandbox type; mutations depend on the mode (`acpOperationDisposition`; under `workspaceWrite` only inside the working folder and listed `writableRoots`). T3's docs (`permission-modes.md`): "Antigravity: Native approval requests can still appear in Full access." and "Auto: Providers without automatic review, including OpenCode and Antigravity, fall back to asking you."
- Why a Gemini child could not read Claude's scratchpad under `/tmp` or `~/.claude/skills` is therefore **not T3's permission policy** (it allows reads). Two things I read that point at the child's own program (inferred, not confirmed): T3 starts it with `GEMINI_HOME` set to a private profile (`~/.t3/userdata/providers/antigravity/<hash>`) and `TMPDIR` set to a private folder (`antigravityEnvironment`: `GEMINI_HOME: profile.geminiHome … TMPDIR: tempDirectory`, `~/.t3/userdata/antigravity-tmp/…`), and Antigravity's loader reads its skills only from the folders in §3. What it can read beyond the project folder is the `agy` program's own rule; `CLAUDE.local.md` records that it could read the project folder and `~/.t3/userdata/attachments`. T3's docs for Antigravity (`providers-antigravity.md`) say nothing on sandbox roots.
- Claude children get the same working folders the parent shows here (the project, plus the attachments folder, as this session's own "additional working directories" list shows).

### 2.4 How results come back

- Binary `delegatedCompletionWakeDetail`: when a child reaches a terminal state (`completed`, `failed`, `cancelled`, `interrupted`), the parent is woken with `Delegated task <id> (<title>) [<status>]:` and the child's result text, as long as the total stays within `DELEGATED_RESULT_INLINE_BYTES = 16e3` (16,000 bytes) per wake; larger results are replaced by "Use task_status with taskId <id> to read the result."
- A child that asks a question wakes its parent: `DelegatedTaskQuestionReactor` ("Delegated task <id> asked a question and is still working." or "…is blocked on a question and cannot continue until it is answered.").
- With `mode:'wait'` the call itself blocks for the result (default 10 minutes).
- `permission-modes.md`: "Subagent approval requests show up in the parent conversation, labeled with the subagent's name".
- Delegated children are "app-owned" subagents; their PR watches end at once (`endsWithoutRead` returns `"subagent"` for a thread whose `relationshipToParent` is `subagent`). A child that must watch a PR needs its own thread (`t3_thread_launch`); T3's docs tell outside agents to use that instead of `delegate_task` (`outside-agents.md`: "instead of `create_threads` or `delegate_task`").
- The tstack skills (`council`, `sol-loop`) rely on this: tstack README: "`council` and `sol-loop` need subagents on other providers' models. T3 Code does this with `delegate_task`."

### 2.5 A question to a review thread that has reported (trial, Nov 14, 2026)

Tool description (`mcp__t3-code__t3_thread_send`, read only): "Send a message to any thread. … `mode:'auto'` starts an idle thread, steers a running turn, or queues. … A send to a finished child thread starts a fresh task and returns its `taskId`."

For #395 I sent one question each, at 9:17 AM, to two review threads that had reported hours before and were settled. Both were children of other sessions, not of the one asking. Each question asked for something the thread had done but left out of its report, and told it to say so if that work was gone from its context.

| | Codex (Sol, `gpt-6.1-sol`) | Claude (Opus 5.5) |
| --- | --- | --- |
| Thread | "Sol review #426 round 1", reported 3:38 AM | "Review: bash-guard stops npm t, quoted URLs and wrappers (#412)", reported Nov 13, 11:39 PM |
| Takes the message | Yes: `delivery: "started"`, a second run in the same thread | Yes, the same |
| Answers with its earlier context | Yes, in 6 s: named the five test files it had run and the lines of `test/search-fixtures.ts` it had read, neither of which was in its report | Yes, in 9 s: said what its `package.json` check had listed and why it left the finding as it was |
| Wakes a session | No. Not the asking session, and not the session that started the review (its last run is still the one before the question) | No, the same |

- **Reading the answer:** `t3_thread_wait` on the thread returns when the run completes; `t3_thread_read` then shows the question and the answer as its last two messages.
- **Threads used:** the question ran as run 2 of the same thread. The thread list showed no new thread, and the send returned no `taskId`; whether T3 made a task behind it I did not read. In these two trials, from a session that didn't start the review, a question added nothing to the count of review threads for a ticket.
- **From the session that started the review, it is a task and it wakes.** Later that morning I asked Sol one question in "Sol review #395 round 1", a review this session had started. The send returned a `taskId` (`…thread-send:t395-sol-q1`), as the tool description says, and the answer woke the session as a finished task does (§2.4): "Delegated task <id> (Sol review #395 round 1) [completed]:" with the answer. It ran as run 2 of the same thread, with the review in mind. Whether T3 counts that task anywhere I did not read.
- **A re-check in the reviewer's own thread is ruled out by T3, with no setting to change it** (Ronny asked, Nov 14). Binary `0.1.10-nightly.20261113.4656`, `T3_CODE_ORCHESTRATION_SECTIONS`, a fixed string: "Every new delegate review or re-check is a new `delegate_task` (brief, findings, objections), never a `t3_thread_send`." `t3OrchestrationSystemPrompt(hasT3Mcp, hasDeviceTools)` sends it to every thread that has T3's tools and reads no setting. The `customInstructions` settings in `ServerSettings` belong to speech clean-up and to commit and PR writing, not to this text, and `~/.t3/userdata/settings.json` has none. The Nov 11 build (`…20261111.4529`) carries the same sentence. tstack's `sol-loop` agrees for T3 ("Use a fresh `delegate_task` in T3") and keeps one reviewer only outside it ("or follow up the saved native ID").
- **Not tried:** Antigravity, which is no longer used ([ADR 83](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) (removed Nov 18, 2026)).

## 3. Skills and the `/` menu

### 3.1 Claude

Binary module `src/provider/Drivers/ClaudeSkills.ts`, function `discoverClaudeSkills(config, cwd, environment)`. Folders scanned, in order (first name wins; `skillsByName.has(name)` skips later duplicates):

1. `<claude config dir>/skills/*/SKILL.md` (user scope). The config dir is the provider instance's `homePath`, else `$CLAUDE_CONFIG_DIR`, else `~/.claude` (`resolveClaudeConfigDirPath`).
2. `<cwd>/.claude/skills/*/SKILL.md` (project scope).
3. For each `--add-dir` in the provider's launch arguments: `<dir>/.claude/skills`.
4. Plugin skills (`discoverPluginSkillRoots`): reads `<config dir>/plugins/installed_plugins.json` (or `$CLAUDE_CODE_PLUGIN_CACHE_DIR`), and only for plugins that `enabledPlugins` marks `true` in the merged settings files. User or managed scope installs always apply; project or local scope installs apply only if their `projectPath` is this workspace or in the same repository. For each: `<installPath>/skills/`, or the folder(s) the `.claude-plugin/plugin.json` `skills` field names (it must stay inside the install path), or `<installPath>/SKILL.md` for a one-skill plugin. Names get the plugin prefix `prefix:name` (prefix = manifest `name`, else the part of the key before `@`), and a name with characters outside `[a-zA-Z0-9_-]` is rewritten with `-`.
5. Settings files read for `skillOverrides` and `enabledPlugins`, lowest precedence first (`claudeSettingsPaths`): `<config dir>/settings.json`, `<cwd>/.claude/settings.json`, `<cwd>/.claude/settings.local.json`, `<repo root>/.claude/settings.local.json` (when the cwd is not the root), then the managed file `/etc/claude-code/managed-settings.json` on Linux.

It runs on provider status checks (`checkClaudeProviderStatus`, `probeClaudeWorkspaceSnapshot`) per project folder; the client treats a workspace snapshot as fresh for 5 minutes (`gB=3e5`, `KNe` in `utils-B9M8Cvtg.js`), so a new skill can take up to ~5 minutes to show without reopening the thread (inferred from that constant).

What hides or marks a skill (`parseSkillFrontmatter$2`, `parseSkillOverride`, client `Mt`/`Nt` in `ThreadDetailsItemsMenu-ChIalRSg.js`):

- Frontmatter that cannot be parsed as YAML even after T3's repair step (it quotes values with a `: ` inside) is `malformed` and the skill is **skipped completely**.
- `user-invocable: false` sets `userInvocable: false`: the composer **hides the slash command** (schema comment: "only agents can invoke; composers must hide the slash command"). Client filter: `e.enabled && e.userInvocable !== !1`, then de-duplicated by lower-cased name.
- `disable-model-invocation: true` sets `userInvocationOnly`: "only users can invoke; composers must offer a slash command". The skill stays in the menu.
- `skillOverrides` in a settings file: `off` hides (enabled false), `user-invocable-only`, `on`, `name-only`. Plugin skills ignore overrides.
- A skill without a `description` still lists, with no description text.
- T3 expands `$name` mentions only for skills that are enabled and user-invocable (`userInvocableSkills`) when it sends a turn.

Note: this is T3's menu. Claude Code itself loads skills natively; the menu does not change which skills Claude can call.

### 3.2 Antigravity (Gemini)

Binary module `src/provider/Drivers/AntigravitySkills.ts` and `antigravityAuthSupport.ts`.

- The child runs with `GEMINI_HOME` = a private profile folder, here `~/.t3/userdata/providers/antigravity/ac0a3dfd…/`. `linkAntigravityUserSkills` makes symlinks inside it: `<profile>/config/skills -> ~/.gemini/config/skills` and `<profile>/antigravity-cli/skills -> ~/.gemini/antigravity-cli/skills`, only when the target exists; if the target is missing it removes a stale link. On this machine the first link exists (`config/skills -> /home/lcb-claude/.gemini/config/skills`) and `~/.gemini/config/skills` holds one skill, `review-animations`.
- Menu discovery (`discoverAntigravitySkills`): `~/.gemini/config/skills`, `<cwd>/.gemini/skills`, `~/.gemini/antigravity-cli/skills`, `<cwd>/.agents/skills`, `<cwd>/.agent/skills`. A folder holding `SKILL.md` is one skill; otherwise its children are scanned one level. A scan stops at 1,000,000 bytes per skill file, 8,000,000 bytes and 10,000 entries in all. First name wins. Frontmatter needs `---` fences and a name (the `name:` or the file name); `description` is optional. Antigravity skills have **no frontmatter hiding flags** in T3: every found skill is `enabled: true`.
- Code comment: "~/.agents/skills is ignored because .agents/skills is project-only." T3's docs agree (`providers-antigravity.md`): "Antigravity does not read `~/.agents/skills`"; "Skills meant for all projects go in `~/.gemini/config/skills` or `~/.gemini/antigravity-cli/skills`"; project order "`.gemini/skills`, `.agents/skills`, `.agent/skills`".
- **T3 does not link `~/.claude/skills` or Claude plugin skills into Gemini.** A skill reaches Gemini only if someone copies it into one of those folders (or the project's `.agents/skills`). I found no code that copies skills over.

### 3.3 Codex

T3 does not scan folders for Codex. It starts `codex app-server` and asks it: binary `probeCodexSkillsForCwd` / the status probe call `client.request("skills/list", { cwds: [input.cwd] })` and `parseCodexSkillsListResponse` keeps `name`, `path`, `enabled`, `description`, `scope`, `interface.displayName`, short description. Which folders Codex searches (`~/.codex/skills`, `.agents/skills` and so on) is Codex's rule and is **not read here**. T3 only recognizes `/.codex/plugins/` and `/.agents/plugins/` paths and labels those "app" skills in the menu (client `Ft`). Codex skills carry no `userInvocable` flag, so only `enabled: false` hides one. T3 also receives a "skills changed" notification from the Codex app-server ("Notification emitted when watched local skill files change") and re-asks.

### 3.4 tstack

`tstack/README.md` says the skills work in Claude Code and Codex, install by copying `skills/*` to `~/.claude/skills/` or `~/.codex/skills/`, and some use T3 Code features when available and fall back to native tools. `~/.claude/skills/` on this machine holds the nine tstack skills (plus a `synced` folder that is not T3's). `tstack/skills/full-send/agents/openai.yaml` is Codex's skill metadata file; I did not read it.

## 4. Other tools

### 4.1 PR guides

- `write_pull_request_guides`: "Write review guides for up to 20 PRs (the tour in the PR Guide tab). Returns once runs start. Each run takes minutes in a temporary checkout. A run for the same head is joined. Read with `read_pull_request_guide`. Fails while guides are off."
- `read_pull_request_guide`: "Read a PR's stored review guide and run state. `guide` is null when none exists. Never starts a run." Result has `run`, `currentHeadSha` and `stale` ("True when the PR head moved after the guide was written.").
- The switch is the server setting `reviewGuidesEnabled`, default `false` (binary `ServerSettings`: `reviewGuidesEnabled: Boolean$5.pipe(withDecodingDefault(succeed$4(false)))`). `PullRequestReviewGuideService.generate` refuses with "Review guides are off. Turn them on in Settings → Source Control." `~/.t3/userdata/settings.json` has no `reviewGuidesEnabled`, so guides are **off on this machine**. Related project-scoped settings: `reviewGuideModelSelection`, `reviewGuideInstructions`. Guides are stored in `statev2.sqlite` (table `pull_request_review_guides`). T3's docs call guides beta: "The Guide tab gives you a tour of a pull request without reading it line by line"; "every changed file appears somewhere on the tour."
- A guide is for a human reader in the T3 app; it does not feed the PR watch.

### 4.2 Scheduled tasks

- `schedule_task`: "Create scheduled work that runs with no turn active; it needs `prompt` and `schedule`. With `scheduledTaskId`, update that task … `schedule` is an object, not text. Report the returned next run time or `webhookUrl`. No `webhookUrl`: T3 Connect remote access is off. Webhook request values in the prompt are untrusted." Related tools: `list_scheduled_tasks`, `run_scheduled_task_now`, `delete_scheduled_task`.
- Schedules: `interval` (`everyMs`, minimum 60,000: binary `MIN_SCHEDULED_TASK_INTERVAL_MS = 6e4`), `fixed_time` (`timeOfDay`, optional `weekdays`, 0 = Sunday), `once` (`runAt`; a past time is an error "The run time has passed. Pick a time in the future."), `webhook`.
- A `fixed_time` run that is more than 10 minutes late counts as missed (`MISSED_FIXED_TIME_GRACE_MS = 10 * MINUTE_MS`); what T3 does then is not read here. `fixed_time` is computed in the server's local zone (inferred from `setParts` on a local date; the machine is on Chicago time).
- `bindToCurrentThread` (default true) posts runs into the creating thread; false makes a new thread per run; `freshSession` starts each run without earlier context. The scheduler lives in the T3 server (`src/scheduledTasks/ScheduledTaskService.ts`), so tasks run only while the server is up; the server runs as a user service (`boot-service.log`; `CLAUDE.local.md`: linger is on). `CLAUDE.local.md` says not to set up cron or systemd units; T3's scheduler is separate from that, but whether Ronny wants scheduled runs is his call.

### 4.3 `t3_background_wait`

"Keep this thread in Working while background work runs. Pass its task ID after starting it. Not for work left running (dev server, watcher). `waiting=false` clears. Does not stop the task. Claude only." (up to 20 task ids). I did not trace its code. It only changes how the thread is shown (Working versus idle) and so interacts with settle: a thread that is working does not auto-settle.

### 4.4 Settling and organizing threads

- `t3_thread_organize`: "Pin, snooze, settle, archive, or mark a thread unread. Omit `threadId` for this thread. `snooze` needs `snoozedUntil`. Settling this thread applies at turn end. A failed turn or queued message leaves it active." Actions: `pin`, `unpin`, `snooze`, `unsnooze`, `settle`, `unsettle`, `archive`, `unarchive`, `mark_unread`.
- `docs/user/thread-sidebar.md` (WebFetch): settle moves finished work "out of the active list without deleting the conversation"; "By default, inactive threads settle after seven days, and so do threads whose pull request has merged."; "Ongoing work blocks automatic settlement, including pending questions and approvals."; a thread can be set to **Never** auto-settle. Binary setting names: `sidebarAutoSettleOnMerge`, `sidebarAutoSettleAfterDays`, `sidebarAutoSettleKeepPullRequests`; the defaults live in the client and I did not read them.
- **Settling a thread ends its PR watch** (§1.6).

### 4.5 Worktrees T3 makes, and when it removes them

- Location: `worktreesDir: join(baseDir, "worktrees")`, so `~/.t3/worktrees/<project>/t3-<8 hex>-<16 hex>` (here nine folders from Nov 10 under `~/.t3/worktrees/localcardboard/`). The `worktreesDirectory` setting can change the base.
- Branch names: a temporary branch `t3/<up to 8 hex>` (binary `buildTemporaryWorktreeBranchName`: `` `t3/${randomHex(4)…}` ``); T3's search strips a `t3/` or `t3code/` prefix (`WORKTREE_BRANCH_PREFIX_PATTERN`). `branchNamingMode`, `branchNamePrefix` and `branchNameInstructions` are project settings that can rename branches (their effect is not read here).
- A worktree starts from the parent commit; `newWorktreesStartFromOrigin` is a project setting, and `t3_worktree_handoff` has `startFromOrigin`. `t3_worktree_handoff`: "Move THIS thread into a new git worktree on a new branch. … The worktree stays after the thread is deleted. Fails if this thread has a worktree."
- Removal: automatic cleanup is governed by `storageCleanup` / `worktreeCleanup`. Defaults (binary `StorageCleanupSettings`): `worktreeKeepWhen: "uncommitted-changes"`, `worktreeAfterDays: null`, `worktreeSettledAfterDays: null`, `worktreeOnMerge: false`, `worktreeOnDelete: false`, `worktreeUnchanged: false`. `settings.json` sets none of these, so **T3 removes no worktree on this machine by itself**. When a rule is on, `keepWhen` values are `any-local-files`, `uncommitted-changes`, `tracked-changes`. Manual removal calls `git worktree remove` then `git worktree prune` (binary `GitVcsDriver.removeWorktree`, `pruneWorktrees`). T3's docs (`thread-sidebar.md`): "To reclaim disk space from settled work, turn on Run in the thread's worktree when the thread settles" for a project action.
- `CLAUDE.local.md` already says agent worktrees live in `.claude/worktrees/`; those are Claude Code's own, not T3's.

## 5. Where T3 keeps things on this machine

- Base folder `~/.t3`: `runtime/versions/<version>/` (the `t3` binary, `client/`, `lib/`, `node_modules/`, `resource-monitor/`; two versions present), `userdata/`, `worktrees/`, `tools/` (`antigravity-acp`, `chrome-headless-shell`, `cloudflared`), `caches/` (per-provider caches), `scratch/`, `ssh-launch/`, `service.env` (not read), `usage-host-id`.
- `~/.t3/userdata/settings.json`: Ronny's server settings (favorites, `providerModelPreferences`, `idleCompaction: "onReturn"`, `textGenerationModelSelection` = `claude-haiku-5-5` at `xhigh` effort, `providerInstances` for codex and antigravity, `projectSettingsFolded`, `environmentIcon`). Anything missing takes the defaults in the binary's `ServerSettings`.
- `userdata/statev2.sqlite` (about 460 MB): all threads, runs, PR links, review guides. `userdata/attachments/`: uploaded files. `userdata/providers/antigravity/<hash>/`: the Gemini profile. `userdata/antigravity-tmp/`: Gemini's `TMPDIR`. `userdata/secrets/`, `server-runtime.json` and auth files: not read. `keybindings.json`, `model-manifest.json`, `usage-model-rates.json`, `themes/`, `server-browser/`.
- Logs, `~/.t3/userdata/logs/`: `boot-service.log` (server stdout; includes "pull request watch ended" with `reason`, `wakes`, `reads`, `quietMinutes`), `server.trace.ndjson` plus `.1`–`.10` (10 MB each, trace spans), `provider/events.<thread id>.log` (what was sent to and from each thread, including every PR-watch wake message), `terminals/`. Plain `grep -c` works on these; they hold conversation text, so print only what is needed.

## Not established, and what I searched

- **Why no "passed" wake for PRs 289–293**: §1.7 (searched the evaluator, the reactor, the watch-start reducer, the wake log, GitHub's check states).
- **Which GitHub login T3 uses as `viewer`** (and so whether the session's own replies are excluded): searched `getViewerLogin`, `getRoutingIdentity` (it returns `identity.viewer`); did not trace the credential.
- **Live provider and model list, options (effort and so on), runtime modes per provider**: `orchestrator_capabilities` not called; `model-manifest.json` read instead.
- **What Codex and Antigravity children can read or write** beyond T3's permission mapping: searched T3's code and docs (`sandboxPolicy`, `acpOperationDisposition`, `providers-antigravity.md`, `permission-modes.md`); Codex's and `agy`'s own sandbox rules are outside T3 and were not read.
- **Which folders Codex scans for skills**: not in T3's code (it asks `codex app-server`).
- **`t3_background_wait` internals**, the default auto-settle values in the client, and the missed-run behavior of scheduled tasks: not traced.
- **Docs freshness**: the T3 docs pages came from `main` through WebFetch (a summary, not raw text); the installed binary is a nightly from Nov 11, 2026 and may differ. A search for a docs page on skill discovery, delegation internals or worktree cleanup found none (the `docs/user` directory listing has 49 pages; I read `source-control.md`, `outside-agents.md`, `providers-antigravity.md`, `permission-modes.md`, `thread-sidebar.md`).

## Anything that differs from `CLAUDE.local.md`

Nothing contradicts it. Added detail: its "Gemini child could not read Claude's scratchpad" fits the fact that Gemini runs with its own `GEMINI_HOME` and `TMPDIR`; and T3's own `acpReadDisposition` allows reads, so the block is not from T3's rules. `CLAUDE.local.md` calls `~/.gemini/config/skills` the place for Gemini skills; the code confirms it, and shows `~/.claude/skills` is never linked there.
