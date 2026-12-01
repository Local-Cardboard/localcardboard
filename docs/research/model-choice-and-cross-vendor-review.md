# Which model for which job, and cross-vendor review

Researched on Nov 13, 2026 by Opus (Claude Opus 5.5), a helper of the session that planned #402, against the vendors' pages, named benchmarks and studies linked below, and this repo's PRs #343–#403. Kept as Opus reported it. Nothing here is a decision.

**Since then:** Ronny gave tools and scripts to Sol on high, not Astra, and gave Astra only hard or ambiguous tickets and the one stuck opinion, starting on medium (spec #404; [ADR 83](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) (removed Nov 18, 2026)). Where the two differ, [ADR 83](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) (removed Nov 18, 2026) wins.

I've finished the research. There is little primary evidence for most of the routing choices. OpenAI's Astra announcement and its help centre both refused the fetcher (HTTP 403), and the Codex models page came back only as a summary, not word for word. Neither vendor documents per-model meter rates on the subscription plans. Tags: **[doc]** documented by the vendor, **[bench]** a named third-party benchmark, **[inf]** my inference.

| Job | Model, effort | Reason | Source |
|---|---|---|---|
| Build: UI/motion | Opus 5.5, high | Leads Astra on Vals' Vibe Code Bench v1.1 (90.3 vs 89.6) and on SWE-bench Multimodal (70.2 vs 43.3) [bench]; Anthropic cites its "graphics and polish" [doc] | [Vals](https://www.vals.ai/comparisons/anthropic_claude-opus-5-5-vs-openai_gpt-6-astra), [Anthropic](https://www.anthropic.com/news/claude-opus-5-5) |
| Build: SQL, search grammar | Opus 5.5, high (as today) | Leads Terminal-Bench 4.0: 65.2 vs Astra 59.6 vs GPT-6 Sol 44.4 [bench]. No SQL benchmark exists for these models | Vals |
| Build: tooling/scripts | `gpt-6-astra`, medium; `gpt-6.1-sol` high when the week runs low | OpenAI calls Astra its most capable model, and Sol "near-Astra… at a lower cost" [doc]. These tickets have dense tests, so the lowest-risk place for Codex to start building [inf] | [Codex models](https://learn.chatgpt.com/docs/models) |
| Review of a Claude build | `gpt-6.1-sol`, high | Track record in this repo (finding 5). One caveat in finding 3 | repo history |
| Review of a Codex build | Opus 5.5, high, fresh thread | Claude reviewing Codex raised the pass rate from 71.6% to 89.7% [bench] | [arXiv 2607.21656](https://arxiv.org/abs/2607.21656) |
| Council seat | Opus 5.5 high + `gpt-6-astra` high | The council skill asks for each vendor's "latest flagship"; Astra is OpenAI's top model [doc] | council skill, Codex models |
| Stuck second opinion | `gpt-6-astra`, high | A different vendor and its strongest model; Sol has already looked by that point [inf] | none |
| Exploring/reading | Sonnet 5.5 high; Haiku 5.5 for lookups | Haiku is for "classification, extraction, and routing" [doc] | [Models overview](https://platform.claude.com/docs/en/about-claude/models/overview) |
| Testing | Sonnet 5.5 medium; Opus medium for browser and motion checks | "start with `medium` for well-specified tasks" [doc] | [Sonnet 5.5](https://www.anthropic.com/claude-sonnet-5-5) |

## Findings

**1. What each vendor says each model is for**
- Astra: "Our most capable model for complex work across code, apps, and research"; Sol: "Near-Astra performance… at a lower cost"; Luna: "summarization, extraction, and focused coding" [doc, from the summary only]. The page says to start Astra on "Light" (low) effort and that Max and Ultra "aren't needed for most tasks" [doc]. OpenAI names no model for code review or front-end work.
- Opus 5.5: "Multihour autonomous coding agents, large-scale refactoring" ([choosing a model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model)); default effort medium; high is for "difficult coding problems", xhigh for "Long-running agentic and coding tasks (over 30 minutes)" ([effort](https://platform.claude.com/docs/en/build-with-claude/effort)) [doc].
- Sonnet 5.5: "strongest at well-scoped everyday tasks, fixing bugs"; "Opus 5.5 remains clearly stronger at complex, open-ended work". At max effort it scored lower than at xhigh, because it ran the review skill across subagents and timed out [doc].
- Weak spots: Opus "often suspects it is being evaluated" [doc]. Neither vendor names a weak spot for Astra [none found].

**2. Plan limits and cost**
- The [pricing page](https://learn.chatgpt.com/docs/pricing.md) has no row for the $100 plan. It says "Pro plans currently have no five-hour limit" and "Weekly limits may also apply" [doc]. I found no published weekly number for Pro (third-party sites disagree).
- Plus gets 5–45 Astra messages per 5 hours against 15–160 for Sol, so an Astra message costs about 3× a Sol one [doc ranges, inf ratio]. In API credits Astra input costs 250 to Sol's 50 [doc]. OpenAI publishes no per-effort multiplier. "Fast" mode costs 2.5× allowance [doc].
- Vals cost per Terminal-Bench task: Sol $5.79, Astra $9.58, Opus $12.04 [bench].
- Claude Max has "a five-hour limit, a weekly usage limit that applies across all models, and a separate weekly limit for Fable" ([Max plan](https://support.claude.com/en/articles/11049741-what-is-the-max-plan)) [doc]. Anthropic states no split between Opus and Sonnet. Opus costs twice Sonnet per API token ($4/$20 vs $2/$10), so Opus probably uses the allowance about twice as fast [inf].
- Rough per-ticket cost: a review is 1–3 Sol threads, which fits easily; a Codex build is one long Astra session, probably about 3× a Sol review's allowance. Check the usage dashboard after the first build [inf].

**3. Cross-vendor review**
- The one study ([Xiang et al., July 2026, KDD'26 workshop](https://arxiv.org/abs/2607.21656)) tested Opus 4.7 and GPT-5.5 on 116 LiveCodeBench tasks, with a static reviewer that "cannot run the code" [bench]. The effect only went one way:

  | Condition | Pass rate |
  |---|---|
  | Claude reviews Codex | 71.6% → 89.7% |
  | Codex reviews its own | 71.6% → 84.5% |
  | Codex reviews Claude | 91.4% → **82.8%** |
  | Claude reviews its own | 91.4% (unchanged) |

- There was no same-model, fresh-thread condition. The models are older than ours, and the reviewer rewrote the code. Here a reviewer only reports and Claude rules on each finding, so a wrong Codex finding costs a round, not a bug [inf].
- [Purnachandra Reddy et al.](https://arxiv.org/abs/2605.21537): in 31.7% of cases where code silently changed meaning, the model that wrote it approved it [bench].
- I found no study that counts bugs caught across vendors on real repositories.

**4. Mixing two vendors' agents in one codebase**
- No primary source covers this. Practitioner posts describe CLAUDE.md and AGENTS.md drifting apart, and advise one source file with the other as a thin pointer ([stafforini](https://stafforini.com/notes/how-i-keep-claude-code-and-codex-in-sync/), [augment](https://www.augmentcode.com/guides/agents-md-vs-claude-md)) [no doc].
- Two concrete problems in this repo [inf]:
  - `AGENTS.md` tells Codex "Read and report only. Never edit". A Codex builder needs its own section or brief.
  - Claude Code's hooks (Prettier on edit #371, the shared-folder guard #393, the brief guard) don't run under Codex. Only git hooks such as lint-staged (#365) would still apply. Expect formatting churn and guards being skipped unless the Codex builder's brief restates those rules or CI enforces them.

**5. What Sol has caught in this repo**
These are mostly tooling PRs, #343–#403, since Sol began on Nov 12.
- It catches command forms the tests didn't cover: `gh -R` raw merges (#343), `$( )` inside double quotes (#390), quoted worktree paths (#393).
- It catches error paths and outside-API behaviour: a stdin read outside its `try` (#390), GitHub accepting replies only on a thread's first comment (#374).
- It catches state edge cases: a clean worktree with extra commits being deleted (#346), a stale graph re-running every turn (#397).
- It misses wider effects: Hydrogen's blocker on #378, a test elsewhere in the suite (#366, the tester caught it), and a cut from the right-click menu not being treated as an edit (#403).
- Pattern: Sol finds inputs and failure paths that Opus's own tests didn't imagine, but not effects outside the diff [inf].
