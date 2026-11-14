---
status: superseded by 0083
date: Nov 3, 2026
---

# Greptile reviews each PR when it opens, and once more after a fix round

Greptile, an outside code reviewer, reviews our PRs on its startup program's 500 credits a month. It reads a ticket's PR, labelled `build`, once when it opens, at Plus (3 credits), and once more, on request, as the re-check after the first fix round; a doc PR is read once, at Base (1), with no re-check. The session that owns the PR fixes the real findings and answers the rest in their threads with a reason, and every finding it turns down is listed for Ronny in the PR body. Greptile's status check is never required to merge: it says only that a review finished. Greptile never spends money: automatic recharge is off, and when credits run out its reviews pause until the next month while PRs merge on the other outside reviewer and our own review. Credits left about a week before renewal go to extra Apex reviews (10), when Ronny asks. TREX, Greptile's click-through testing, waits for an M5 ticket, once the site has screens and Ronny has drawn its flows on paper. How a session does each step is in [`docs/agents/pull-requests.md`](https://github.com/Local-Cardboard/localcardboard/blob/dd8fb1a/docs/agents/pull-requests.md), as it stood before decision 83; the settings are in `.greptile/` and on Greptile's dashboard. The title and this paragraph were rewritten on Nov 12, 2026 (below); the reasons and rejected options are as first written, for the draft build PR of Nov 3.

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
- Nov 12, 2026 (Ronny, spec #311; written in #325): the stopgap above is closed off and is now the rule. When Greptile reads a PR follows `docs/agents/pull-requests.md`, "A ticket's PR" and "A doc PR": once at opening and one re-check after fix round 1, so a ticket's PR costs 3 to 6 credits; fix round 2 is read by Sol alone, and a real bug found after it becomes its own ticket. The reason, from the spec: on Nov 11 each fix push bought another review, and nothing said when to stop.
- Nov 13, 2026, replaced by decision 83 (Ronny, plan #402, spec #404): Greptile reads a spec's single PR only when asked, once when the draft is complete and once after all fixes, at 3 credits until Nov 30 and the deepest tier after; never a docs-only PR, and one 1-credit read on a small no-spec PR. CodeRabbit is no longer used.
