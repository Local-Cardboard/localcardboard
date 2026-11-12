---
status: accepted
date: Nov 3, 2026
---

# Greptile reviews every push to the draft build PR

Greptile, an outside code reviewer, reviews our PRs on its startup program's 500 credits a month, planned as about 500 to spend each month since nobody knows yet whether unused credits carry over. A milestone's build PR opens as a draft at the branch's first push, labelled `build`, instead of after its last ticket, so Greptile reviews each ticket's work as it lands: every push at Plus (3 credits), and once at Apex (10), on request, just before Ronny marks it ready. Side PRs are reviewed at Base (1), on opening and on each push. The session building the milestone reads Greptile's comments on the last push before it merges the next ticket, fixes the real ones and answers the rest with a reason, and every comment it turns down is listed for Ronny. CI is unchanged: it still runs once, when Ronny marks the PR ready, and Greptile's status check is never required to merge. Greptile never spends money: automatic recharge is off, and when credits run out reviews pause until the next month. Credits left about a week before renewal go to extra Apex reviews of the open build PR. TREX, Greptile's click-through testing, waits for an M5 ticket, once the site has screens and Ronny has drawn its flows on paper. How a session does each step is in [`docs/agents/greptile.md`](../agents/greptile.md); the settings are in `.greptile/` and on Greptile's dashboard.

**Why:** agreed with Ronny in a grilling on Nov 3, 2026, after the research note [`docs/research/greptile.md`](../research/greptile.md). His reasons, in his words: he wants the credits "as close to 0 remaining at the end of the period, otherwise they will go to waste", and every push to the big PRs reviewed, "since we aren't running CI on them greptile would stop the gaps". Before this, nobody outside the build session read a milestone's work until it was finished, often 30,000 lines at once. The figures behind the levels, from M8 (about 130 pushes): every push at Base would cost about 130 credits, at Plus 390, at Apex 1,300 (research note, §2).

**Considered options:**

- Rejected: one review of the build PR once it is finished (the research note's recommendation). It leaves most of the 500 unused and sees only the finished 30,000 lines.
- Rejected: Apex on every push. An M8-sized milestone would use a month's credits halfway through.
- Rejected: Auto, which picks the level from the PR's size. A build PR grows to thousands of lines, so it would pick Apex almost every time.
- Rejected: waiting for each review before the next ticket. At 3 to 5 minutes or more each, it adds hours to a night's build. Handling everything only at the end loses the point of reviewing each push.
- Rejected: running CI on drafts. It costs Actions minutes against decision 21's $0 budget; builders already run the tests on the development machine before each merge.
- Rejected: auto-approve and letting Greptile rewrite the PR description. Ronny merges each PR himself (decision 8), and the description holds "Your decision, Ronny".

**Changes:**

- Nov 3, 2026, widened (Ronny, in the grilling after the architecture review of M8's search code): a branch of several tickets outside a milestone, first `search-deepening`, gets a build PR's reviews too
- Nov 4, 2026, narrowed (Ronny, after making the whole-repo deepening its own milestone, M10): work of several tickets is now always a milestone (decision 75), so no new branch outside a milestone needs the widening above
- Nov 11, 2026 (Ronny): no more drafts. The free GitHub organization the repo moved to (decision 21) has no draft PRs on a private repo, and CI on Blacksmith is cheap enough to run on every push.
- Nov 11, 2026 (Ronny): no more build PR (decision 81). Greptile reviews each ticket's PR, labelled `build`, at Plus, on opening and on every push, and Claude deals with the review of the last push before merging. The end-of-milestone Apex review goes, since no single PR holds the milestone. Leftover credits near renewal go to Apex reviews of the biggest open ticket PRs, or of recent merged ones if Ronny asks.
- Nov 12, 2026, a stopgap (Ronny): Greptile reviews a PR when it opens and no longer on every push. With a PR per ticket, each fix push cost another review: five small tickets used 33 credits in two hours on Nov 11, 15 of them on one PR (#289). After its last fix a PR gets one more review, asked for with `@greptileai review`, so the commit that merges is still one Greptile read. CodeRabbit still reviews every push. When each reviewer runs is being decided afresh; this entry holds until then.
- Nov 12, 2026 (Ronny, spec #311; built in #315): CodeRabbit reviews on request too. `.coderabbit.yaml` turns its review of every push off, and the session asks with `@coderabbitai review` when a PR opens and once more for the re-check. Its hourly allowance is counted against the one bot that opens every PR, so a review of every push used it up (`docs/research/coderabbit.md`).
