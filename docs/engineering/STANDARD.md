# Local Cardboard engineering standard

Help a player find the right Magic printing at a nearby shop and take the next step with confidence. Apply this standard in both product repos. Each repo's AGENTS.md names its commands and specialized constraints. A roadmap item is a target until its verification passes.

## Before writing code

1. Describe the player action, the records behind the answer and the next action. Trace both success and failure through existing code, tests, decisions and active branches. Check who else owns the change.
2. Keep the API and web repos separate. The API owns the published contract, inventory and pricing semantics, matching, allocation and optimization. Web owns interaction, accessibility, rendering, local preferences and transparent calculations on returned data. Avoid a second implementation of a business rule.
3. Use one Linear parent for a capability spanning repos. Link dependent work, PRs, contract revisions, rollout order and acceptance evidence. Reference the parent on partial work. Close only after the combined journey passes. If the tracker is unavailable, record that gap and a handoff in the change.
4. Isolate writers by worktree or agree on disjoint files. Isolate ports, sessions and disposable databases. Preserve unrelated work. Keep private licensed skills local. Use a single shared source per skill and links for clients that need them.

## Authority and review

Agents can choose local implementation details, fix established behavior, maintain dependencies, add checks and improve measured performance. Bring product rules, cross-repo architectural changes, new costs, irreversible actions and production releases to Ronny. He owns visual direction. Keep engineering automation out of aesthetic exploration unless requested. A performance improvement that changes creative intent needs approval.

| Risk | Evidence before merge |
| --- | --- |
| Low, such as a local documentation correction | Inspect the diff and run applicable checks |
| Medium, such as a normal player interaction | Relevant checks plus independent review by another model family |
| High, including pricing, stock, privacy, migrations and deployment | Two independent reviews, failure cases and recovery evidence where relevant |

Give reviewers the goal, constraints, code and a way to reproduce the behavior. Have them inspect independently, run checks and state findings and gaps. An unavailable reviewer is an open review. A review counts only if it ran on this change, so name who wrote the change and who reviewed it. A configured reviewer or a side-by-side comparison is not a review. A completed review counts once, and a missing reviewer is never silently replaced. Use Neon first for measured performance work when available. Compare on the same input and environment and have a different model verify the result. Follow local provider instructions for backend work.

## Product promises

- No ads, paid placement, tracking pixels, fingerprinting or session replay. Never trade shop visibility for payment, clicks or exclusivity. Honor player choices. Make ordering deterministic and explainable.
- Keep locations and deck contents out of page URLs, diagnostics, analytics and shared links. Keep typed places out of persistent storage. Keep raw queries, URLs and external deck links out of telemetry. Check logs at each hop. Send a deck only on explicit submission from the browser.
- Distinguish no shops, no report, incomplete checking, no reported copies and unknown quantity. Label test inventory everywhere. Never infer an unavailable shop has zero copies. A retrieval timestamp cannot prove inventory freshness.
- Treat unknown price separately from zero. Use exact monetary arithmetic. Bind a quoted price to the actual copy. Recheck changed offers and let the player choose. Never quietly replace a printing.
- Keep counted shop visits player-initiated. Never prefetch, replay or automate a counted visit. Use safe fixtures and isolated test data.
- Never automate a deck-link submission. Only the player can retry a link. If the player submits a pasted list, the browser may resend it once, and only after waiting out a short delay requested in a `busy` reply. If a reply is lost, require a new player submission for both links and lists.
- Serve phone and desktop players, including people with slow connections or older hardware. Require WCAG 2.2 AA. Make product failures recoverable without leaking personal data.

## Make decisions durable

Prefer an architectural boundary, type, lint rule or executable test over a repeated instruction. For a consequential trade-off that code cannot explain, keep a short record of context, choice, consequences, evidence and when to revisit. Preserve prior rationale and mark superseded decisions. Record exceptions with scope, owner and removal condition.

Use the same command names for the same intent as each repo adopts them. `setup` prepares a checkout, `doctor` reports readiness, `check` runs the standard gates, `test` runs primary tests, `verify` exercises player journeys, `test:integration` connects real services and `perf` runs reproducible workloads. Check the local manifest for what exists. A missing command, skipped check or unavailable service is a verification gap.

## Prove and ship

- Demonstrate a regression failing before the fix where practical. Test refusal, missing data, changed data and the next action. Use recorded replies locally and real services in disposable integration environments. Keep fixtures free of personal content.
- Never relax checks to pass CI. Demonstrate a faulty test or unreliable measurement first. Reducing protection requires independent review and an explanation. Turn escaped defects into permanent checks.
- Verify contract meaning as well as shape against proposed and deployed versions. Roll out compatible changes in steps. Keep old clients working through rollback. Unverified compatibility blocks release.
- Promote an identified, tested artifact from isolated staging. Verify monitoring, rollback and recovery. Only Ronny approves production. Report exact revisions, checks, observations, outstanding reviews and what remains unverified.
- Automate a weekly health report and review it monthly. Examine escaped defects, fragile tests, duplicated or dead code, architecture and documentation drift, performance, dependencies and agent guidance. Prioritize by player impact. Open bounded work for findings.
