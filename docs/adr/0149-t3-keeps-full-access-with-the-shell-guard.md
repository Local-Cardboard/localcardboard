---
status: accepted
date: Nov 29, 2026
---

# T3 keeps Full access with the shell guard

Keep `full-access` as the default T3 runtime mode and leave `maxRuntimeMode` unset on the Local Cardboard host (hardening plan D1 and D4). Keep the unified shell guard from decision 147 and Claude's narrow Read denies. The guard stays in its Wave 4 shadow rollout until its own enforcement gates pass. Enable Claude's OS sandbox globally only after the full worktree canary passes (D8). The Nov 29 canary stopped before its commands ran, so the global sandbox stays off. The root-owned policy keeps telemetry, T3 Connect and webhook tasks off and limits which drivers T3 can run.

**Why:**

- In a linked worktree, the Codex Auto thread could edit a file but received `Read-only file system` trying to create its Git index lock. The standalone workspace-write probe reproduced the failure. The Auto thread also could not connect to local Postgres. These failures interrupt ordinary commits and site verification. [Wave 6 runtime trial](../research/t3-code.md#t3-runtime-trials)
- T3 rejected explicit Auto for Antigravity. Its Approval required fallback stalled on the HTTP check and cleanup command. The four-seat council's Claude coordinator ran the site and Git workflow in Auto. Its Codex seat hit local socket restrictions, and its Antigravity seat inherited Auto accept edits. A runtime-mode cap would affect the providers and their delegates differently. [Wave 6 runtime trial](../research/t3-code.md#t3-runtime-trials)
- Claude's first profile exceeded the bubblewrap argument limit. A second profile failed in `apply-seccomp`. D8 requires successful workflow commands and confirmed secret-read denials before global enablement, followed by 48 hours of observation. [Claude Bash sandbox trial](../research/t3-code.md#claude-code-21332-bash-sandbox)

**Considered options:**

- A global runtime-mode cap would stop unattended Codex work on ordinary Git and database operations on this host. Revisit the cap when a disposable trial can complete those operations in the proposed mode.
- Permanently allowing Codex writes to the common `.git` would expose shared refs, hooks and repository configuration. Leave `writable_roots` as configured before the trial.
- Claude 2.1.332 on Linux ignores the named Unix-socket allowlist. Allowing every Unix socket or falling back to unsandboxed Bash would change the boundary the canary was meant to test. Keep the named-socket requirement and leave the global setting off while the canary is blocked.

The costs:

- Ronny accepted the remaining exposure of running T3, its hooks and MCP servers as the shared, unprivileged `lcb-claude` account (D10). Agents in Full access can reach files and credentials that the account can reach. The guard checks supported shell calls, and shadow mode records hits. Neither provides process isolation. Claude tool-level Read denies cover their named paths. They do not confine the T3 daemon, MCP servers or hooks.
- The named write grants in the proposed Claude profile would reach shared Git and Bun state. Other providers would still run outside that profile. Each layer has to be verified on the host where it runs.
- D10 keeps Mobbin enabled and native vendor memory off. Ronny accepted Anthropic API exposure without a spend cap. The account has no sudo. The managed policy and separate user limit what the account can change on the host.
