# AGENTS.md for Claude and Codex: what a Codex builder and reviewer need

Researched on Nov 13, 2026 by Astra (Codex, `gpt-6-astra`), a helper of the session that planned #402, against OpenAI's and Anthropic's own docs, linked below, and this repo's rule files as they stood on `main` at `dd8fb1a`. Kept as Astra reported it; only its file links are made relative to the repo, and the two pages since replaced link to that commit. Nothing here is a decision.

**Since then:** Ronny gave tools, scripts and well-tested backend to Sol on high, and Astra only hard or ambiguous tickets, starting on medium (spec #404; [ADR 83](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) (removed Nov 18, 2026)). `AGENTS.md` holds only the shared rules; the roles are in [`docs/agents/workflow.md`](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/agents/workflow.md), and Codex runs Matt's skills from his installed plugin rather than repo copies. Where the two differ, [ADR 83](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) (removed Nov 18, 2026) wins.

## Findings

1. **What loads here.** This session received root `AGENTS.md` and the skill catalog before tool use; `CLAUDE.md` required an explicit read. I found no global `~/.codex/AGENTS{,.override}.md`, root override, or configured instruction-size override.

   OpenAI’s documented order is global guidance, then project-root-to-working-directory guidance. Each directory selects override, ordinary `AGENTS.md`, then configured fallback; deeper guidance wins. Default combined cap: **32 KiB**, configurable through `project_doc_max_bytes`. “Codex includes at most one file per directory.” Nested files below the launch directory are not recursively preloaded. [Discovery documentation](https://learn.chatgpt.com/docs/agent-configuration/agents-md)

   Skills initially contribute metadata: “In Codex, the initial list also includes each skill’s file path.” Full instructions load when selected. Repository discovery scans `.agents/skills` from working directory upward. [Skills documentation](https://learn.chatgpt.com/docs/build-skills)

   Today’s [AGENTS.md](../../AGENTS.md) says “Read and report only.” That directly contradicts the new builder policy. Remove Hydrogen routing; retain reachable-caller findings and severity definitions. Clarify “Skip what a tool already checks”: it should prevent duplicate lint findings, not prohibit examining test coverage.

2. **Builder requirements.** Promote the existing [builder brief](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/agents/builder-brief.md) into a vendor-neutral workflow. It already says “Build the ticket yourself: start no helpers.”

   Require:

   - Ticket/comments: `gh issue view <n> --json title,body,comments`; named parent-spec sections, acceptance cases, ADRs, standards, glossary, and `DESIGN.md` for UI.
   - T3-assigned worktree and branch; shared checkout stays on `main`. Verify cleanliness and base before initialization; replace unconditional `git reset --hard` with an explicitly fresh-worktree procedure.
   - `npm ci`; `npm run lint`; `npm run typecheck`; `npm test -- test/<scope>`. Database tickets need isolated real Postgres and PGlite; never test against `localcardboard`. One independent full-suite run after builders finish. Production builds belong in CI.
   - Explicit formatting and `graphify update .`; assigned browser port and cleanup.
   - Shared hard rules from [CLAUDE.md](../../CLAUDE.md), including “Never scrape TCGplayer, Shopify or any storefront.”
   - Commits, branch/worktree, checks/reruns, before/after evidence, size versus estimate, decisions, and remaining work in the handoff. Orchestrator owns pushing, PRs, and merging.

3. **One source of truth.** Recommend **vendor-neutral `AGENTS.md`, imported by a thin `CLAUDE.md` using `@AGENTS.md`**, with provider-specific mechanics in separate role briefs.

   Anthropic explicitly says: “Add any Claude-specific instructions below the import, and Claude reads the imported file first, then the rest”. Its current direct-AGENTS support is conditional; this repository’s existing CLAUDE files make an explicit import useful. [Anthropic documentation](https://code.claude.com/docs/en/memory)

   OpenAI documents filename discovery, not equivalent `@` expansion; I found no primary-source guarantee of Codex imports. Its rule is: “Filenames not on this list are ignored for instruction discovery.” [OpenAI documentation](https://learn.chatgpt.com/docs/agent-configuration/agents-md)

   Trade-off: migrating shared policy takes work, but avoids duplicated rules and dependence on discretionary reads. A third shared file adds another loading step; pointing Codex at today’s entire CLAUDE file imports Claude assumptions.

4. **Portability hazards.** The [builder brief](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/agents/builder-brief.md) says “Call the Skill tool” and “don’t format by hand”; neither is portable here. Codex needs a discoverable skill/path and explicit formatting, not reliance on Claude’s edit/Stop hooks. Only code-review is currently packaged in repository `.agents/skills`; TDD needs a portable equivalent.

   Use short, scoped requirements rather than repeated absolutes. OpenAI warns: “It can be more sensitive to instructions contained in skills and other files, such as `AGENTS.md`.” [GPT-6 prompting guide](https://developers.openai.com/api/docs/guides/latest-model)

   Conversely, putting Codex tool names, global review-only restrictions, or mandatory manual formatting into shared policy could disable Claude building or duplicate its hooks. [models.md](https://github.com/Local-Cardboard/localcardboard/blob/dd8fb1a/docs/agents/models.md) still says Sol “Never builds”; updating AGENTS alone is insufficient.

5. **Models, effort, allowance.** Documented: “Use GPT-6.1 Sol for complex coding, computer use, and professional work.” [Sol documentation](https://developers.openai.com/api/docs/models/gpt-6.1-sol) OpenAI advises: “Start with High for Luna or Light for Astra.” Sol starts at the client default. [Model guidance](https://learn.chatgpt.com/docs/models)

   **My judgment:** Sol medium for bounded builds; high for migrations, concurrency, and ordinary reviews. Astra high for ambiguous architecture, difficult multi-file failures, and contested high-impact reviews. Sol’s risk is missing subtle dependencies; Astra’s disadvantages are expense and excessive investigation/testing on small tickets. These are routing heuristics, not proven repo benchmarks.

   Pro $100 has increased allowance: “Pro 100 and Pro 500 now include twice their previous Work and Codex allowance.” [Plan documentation](https://help.openai.com/en/articles/9793128-about-chatgpt-pro-tiers) “Pro plans currently have no five-hour limit.” Fast consumes 2.5× included allowance. Exact Astra-versus-Sol subscription debit ratios and weekly task counts remain unpublished in the sources checked; inspect usage. “API token prices are separate from subscription usage; don’t use them to estimate included tasks.” [Pricing](https://learn.chatgpt.com/docs/pricing)

6. **Cross-vendor review.** Extend [Sol’s brief](https://github.com/Local-Cardboard/localcardboard/blob/dd8fb1a/docs/agents/sol-review.md), which already requires “the worktree, the diff command, the ticket, the spec sections”. Add immutable base/head SHAs, authorship, acceptance cases, changed interfaces, test evidence, known limitations, and a stable findings ledger. Require reachable caller, consequence, source line, severity, and minimal fix.

   My recommendation: opposite-vendor review; both vendors review mixed builds. Watch stale diffs, author-led anchoring, speculative findings, standards mistaken for bugs, absent skills reported as completed, and endless nit rounds.

Proposed `AGENTS.md` outline:

- **Roles** — Builder, reviewer, researcher; cross-vendor review ownership.
- **Shared rules** — Product constraints, authority, standards.
- **Start** — Graph query, ticket/spec, local facts.
- **Build** — Worktree, commands, tests, cleanup.
- **Review** — Evidence, severity, ledger, stopping rule.
- **Handoff** — Commits, results, decisions, unresolved work.
