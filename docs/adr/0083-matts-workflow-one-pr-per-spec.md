---
status: accepted
date: Nov 13, 2026
---

# Matt's workflow as shipped: one PR per spec, merged when Ronny says "merge"

We work the way Matt Pocock's skills do as shipped: grill, spec, tickets, build, review, and one PR per spec, from one branch, opened as a draft with its first ticket. Small work with no spec (a bug fix, upkeep, one design component) is its own small PR; anything bigger than one sitting gets a spec first. A ticket is one thing you could see or use. Claude merges only after Ronny says "merge" in chat, with one command that refuses unless CI passed on the PR's last commit, then squash-merges; "ready" is a chat message with the dev-site link and a short list of what changed. Fable orchestrates, talks back to builders in their threads, and accepts each ticket. Opus builds screens, motion, SQL, search grammar and well-tested backend; Sol builds tools and scripts; Astra builds only hard or ambiguous tickets; a separate tester runs the full suite. The other vendor reviews each ticket, and the whole branch is read once at the end. The calls made without asking are a fixed list, and a failed call is reported once, not relaunched. Greptile reads a spec's PR only when asked, twice at most. A council runs only on Ronny's word, with Opus and Astra, toward a written target (the ticket or spec for code; for design, the behaviour list he agreed and Emil's standards, once he has seen the look) until both agree, with no limit on rounds; its rules are our copy of tstack's `council` skill. Antigravity and CodeRabbit are no longer used. This replaces decisions 78, 81 and 82. How a session does each step is in [`docs/agents/workflow.md`](../agents/workflow.md).

**Why:**

- Ronny, Nov 13, 2026, after M13 and M15 (plan [#402](https://github.com/Local-Cardboard/localcardboard/issues/402), spec [#404](https://github.com/Local-Cardboard/localcardboard/issues/404)): the scripts, hooks and rules added on top of Matt's workflow were "way over-engineered", and the automatic merging "an absolute nightmare".
- The logs for Nov 12 and 13 (spec #404, "Problem Statement"): 17 council rounds in one design day; the readiness check run 137 times on 36 PRs, 69% of them answering "wait", nearly all for CodeRabbit, Greptile or CI; 159 calls to other models on Nov 12; about 2,900 lines of PR scripts and 3,300 of tests for them; a PR per ticket that piled up small PRs, each drawing its own reviews and Greptile credits; builders finishing with nobody pushing back.
- Cross-vendor review, models and efforts: the research notes [`docs/research/model-choice-and-cross-vendor-review.md`](../research/model-choice-and-cross-vendor-review.md) and [`docs/research/agents-md-for-claude-and-codex.md`](../research/agents-md-for-claude-and-codex.md). In one study, the model that wrote code approved it in 31.7% of the cases where it had silently changed meaning; Ronny wants no vendor to mark its own work.
- Greptile's tier: 3 credits a read until Nov 30, 2026, with 63 credits left that month; the deepest after.

**Considered options:**

- Rejected: keeping a PR per ticket (decision 81). It is what multiplied the reviews and the credits; one PR per spec spends them once, on finished work (spec #404, story 1).
- Rejected: Astra building tools and scripts, as the model-choice note advises. Ronny gave those to Sol on high, and Astra only hard or ambiguous tickets, starting on medium, "so that each model works where it is strongest and my Codex allowance lasts" (spec #404, story 12).
- Rejected: Greptile reading each PR by itself when it opens (decision 78). Ronny wants it to read "only when asked … so that my credits are spent on purpose" (spec #404, story 29).

**Changes:**

- Nov 14, 2026 (Ronny, in chat, while planning M17, #417): well-tested backend moves from Sol to Opus 5.5 on high, and Sol reviews it. Tools and scripts stay with Sol. He gave no reason.
- Nov 14, 2026 (Ronny, in chat, #395): before deciding on a finding, Fable may question the reviewer that made it, in that reviewer's thread, and Astra after its stuck opinion, as often as it needs and without asking him: "they are workers, you are the senior who owns the code. feedback is important." The cap of two questions that #395 was written with is dropped. A re-check after fixes stays a new thread. A trial that day showed a finished Sol thread and a finished Opus thread each answer with their review still in mind ([`docs/research/t3-code.md`](../research/t3-code.md), §2.5).
- Nov 14, 2026 (Ronny, in chat, on PR #434): workers keep their threads, "so they don't have to build context each time like we were doing before". A builder keeps its thread until its ticket is accepted; a spec has one tester, not one per ticket; and a worker that can't tell what the ticket or spec means asks the orchestrator rather than guess. Ronny wanted a reviewer to keep one thread across its rounds as well. T3 Code rules that out with no setting to change it, so each review and re-check stays a new thread until it allows otherwise (same note, §2.5). The words for the team (orchestrator, worker, builder, tester, reviewer and what passes between them) were agreed the same day and are in `GLOSSARY.md`, "How we work": "worker" replaces "helper", "final review" the end-of-spec read, and "second opinion" the stuck opinion.
