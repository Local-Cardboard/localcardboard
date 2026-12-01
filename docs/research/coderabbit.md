# CodeRabbit, the code review tool: limits, price and review settings

**No longer in use:** CodeRabbit was uninstalled on Nov 13, 2026 (#402; [ADR 83](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) (removed Nov 18, 2026)). This note is a record of the research.

Checked on Nov 12, 2026 (about 00:40–01:10 Chicago time) against Context7's copy of CodeRabbit's docs ([`/websites/coderabbit_ai`][ctx7], about 14 focused queries), two pages read with WebFetch ([live pricing page][pricing] and [rate limits][ratelimits]; WebFetch returns a summary, so quotes marked "WebFetch" are as that tool gave them) and our own PRs [#289–#294][prs] read with `gh api` the same day. Context7 gives no scrape date, but its copy already has the current plan names (Essentials, Team, Advanced) and the pricing page's numbers agree with it. Nothing was installed or configured. Nothing here is a decision.

## Summary for Ronny

CodeRabbit is a second robot reviewer, like Greptile. It reads a pull request (PR), posts a summary comment and notes on lines, and reports a check called "CodeRabbit".

- **Plans have been renamed.** The plan you are trialling, the 14-day "Advanced" trial, is Advanced, and it is the top self-serve plan: $72 per developer a month billed yearly, or $90 monthly. Essentials (what used to be called Pro) is $24 or $30; Team (formerly Pro+) is $48 or $60. After the trial, an organization that doesn't subscribe falls back to Free, which gives PR summaries only, no line-by-line reviews.
- **The hourly limit is per developer, and our "developer" is one bot.** Advanced allows 10 reviews an hour, Team 8, Essentials 5. Every review of a PR we open is counted against `lcb-claude[bot]`, because it is the author. Each push to an open PR spends one review (unless pushes are batched). The limit is a rolling window, and it tightens if we use a lot in 7 days (for Advanced: 50 or more reviews in 7 days drops the refill to 8 an hour, 80 or more to 1 an hour).
- **When the limit is hit, nothing is queued.** CodeRabbit posts a comment saying no review ran, plus a check named "Review rate limited" that shows as passing. The blocked push costs nothing. Someone has to comment `@coderabbitai review` later.
- **The bot needs a seat, and its seat is a manual step.** GitHub Apps "never get a paid seat automatically". You gave it one on Nov 11. The docs don't say whether that seat adds to the bill; they say bots with seats "count toward your used seats". Ask CodeRabbit support before paying, or check Billing after the trial.
- **Today's behaviour is more than "review every push".** CodeRabbit by default pauses its automatic reviews after 5 reviewed commits on one PR (`auto_pause_after_reviewed_commits`, default 5). A long ticket PR can stop being reviewed on its own; a comment `@coderabbitai review` (works from our bot) asks again.
- **To review only when asked:** `reviews.auto_review.enabled: false` in a `.coderabbit.yaml` (or the dashboard's equivalent), then comment `@coderabbitai review` when the PR is ready. That costs one review per request.
- **A review takes 1.5 to 10 minutes.** Our six PRs: 1m 30s for a 2-line PR, up to 9 minutes 15 seconds for a 586-line one.
- **Public repositories are free** ("Open source": Team features, no card). Our repository is private (`gh repo view` says PRIVATE), so this does not apply.

## 1. Plans, price and the trial

Answered, from the docs and the live pricing page:

- Plans: "CodeRabbit offers Free and OSS access plus four paid plans: Essentials, Team, Advanced, and Enterprise" ([plans][plans]).
- Prices per developer per month, annual / monthly ([plans][plans], [pricing][pricing]): Essentials $24 / $30 ("Previously called Pro."); Team $48 / $60 ("Previously called Pro+."); Advanced $72 / $90; Enterprise "Contact Us".
- Free plan: "PR summarization only; code reviews are available through the VS Code extension and CLI." "Organizations that do not subscribe revert to Free with lower rate limits" ([plans][plans]).
- Trial: "New organizations start with a **14-day Advanced trial**" ([plans][plans]). "The default 14-day trial includes Advanced features and 50 chat messages per hour" ([plans][plans]). The trial runs Nov 11 to about Nov 25, 2026 ([ADR 81](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0081-each-ticket-merges-to-main-through-its-own-pr.md) (removed Nov 18, 2026)).
- Pay-as-you-go: "Usage-based reviews can continue past the included allowance at $0.25 per reviewed file, billed monthly" (pricing page, WebFetch). Admins pick what happens at the limit: Automatic (keeps reviewing and bills), On demand (a seated developer authorizes each review), or Off ([usage-based reviews][usage]). During an eligible initial trial, "that review and later eligible trial overages are free" ([rate limits][ratelimits], WebFetch); the usage-based page agrees: "Eligible trial PR overages are free; other overages are billed." **Docs don't say** what the default mode is for a new organization (searched: "After included review limits default", "usage-based reviews enabled by default"). Check the Usage-based add-on tab before the trial ends so that no review bills by surprise.
- Open source: "Unlimited public repositories, no credit card required. Open-source projects receive Team features with no paid subscription required. OSS reviews use a separate rate-limit tier" ([plans][plans]).
- Seats: "You're billed only for developers who create pull requests" (pricing page, WebFetch).

## 2. Seats and the bot account

Answered ([seat assignment][seats]):

- Two modes. Automatic: "CodeRabbit assigns a seat to the member entry containing a Git identity when that identity opens a new pull request, up to the purchased seat count." Manual: admins assign and unassign seats.
- A seat is assigned only when a PR is opened: "Activity on an existing pull request doesn't assign a seat: pushing commits, commenting, reopening a closed pull request, or marking a draft ready for review leaves an unseated author unseated."
- Bots: "Accounts that the Git provider identifies as bots, such as GitHub Apps and the Azure DevOps Build Service, never get a paid seat automatically." "Seats held by bots can be assigned or unassigned in either mode." Trial: "This never adds seats to the subscription or assigns seats to bots" (WebFetch).
- A bot with no seat is not reviewed, and a comment cannot override that: `@coderabbitai full review` overrides "drafts, ignored authors, and disabled automatic reviews, but not a locked conversation, a bot author without a seat, or a pull request with no reviewable files" ([status check][status]). Our PR #290 shows the first-contact message: a comment "Review skipped. Bot user detected. To trigger a single review, invoke the `@coderabbitai review` command" and a skipped check.
- **Whether the bot's seat is billed on top: docs don't say.** What they say is that "Bots and external users with seats count toward your used seats, but they're displayed separately" ([seat assignment][seats], troubleshooting). The pricing page says it bills "developers who create pull requests" and "doesn't mention bots" (WebFetch). I searched: "bot seat billed", "does a bot seat count toward billing", "bot users not billed seat". A self-serve plan "adds one seat to the subscription ... and bills it as a prorated charge" when a developer without a seat opens a PR and no seat can be freed ([seat assignment][seats]); "Unassigning a seat ... doesn't change what you pay". My reading: after the trial, `lcb-claude[bot]` takes one purchased seat, so the cost is one developer's price (Essentials $24 to Advanced $72 a month on yearly billing), not an extra on top of a human. We have no human developer opening PRs, so one seat is probably the whole bill. Not verified with CodeRabbit.
- The seat may be released: after 30 days with no activity, a seat is released when every purchased seat is in use and a new author opens a PR, "including admins, bots, and manually assigned seats". Manual mode never releases ([seat assignment][seats]). The trial's seat is not counted as activity afterwards.
- **Docs don't say** whether a GitHub App's seat can be bought separately or at a discount.

## 3. Review limits and what happens at the limit

Answered ([FAQ and plans][plans], [rate limits][ratelimits]):

| Plan | Reviews per developer per hour |
|---|---|
| Essentials | 5 |
| Team | 8 |
| Advanced (also the default trial) | 10 |
| Enterprise | 12 |

- "Each limit is a rolling allowance rather than a one-time quota: additional reviews become available as earlier reviews age out of the window instead of resetting all at once at the top of the hour." The 5 or 10 "can be used at once".
- **Fair usage tightening:** "For sustained high-volume PR review activity, review availability may adjust under the Fair Usage Limits Policy." Advanced: 0–49 reviews in the last 7 days gives 10 an hour; 50–59 gives 8; 60–69 gives 4; 70–79 gives 2; 80 or more gives "1 review/hour, one review at a time". Team: 0–39 gives 8; down to "70+" giving 1. Essentials: 0–29 gives 5; "60+" gives 1 ([rate limits][ratelimits]).
- **What spends a review** ([rate limits][ratelimits]): PR opened 1; each push 1 (`commit, push, commit, push, commit, push` is 3; three commits then one push is 1); `@coderabbitai review` or `full review` 1 each; "Force-push, rebase, reopen, or draft marked ready for review" 1; editing in GitHub's web UI 1 per edit; GitHub's "Update branch" 1; "Push that was rate-limited" 0; a review that "continued with credits" 0, billed as usage.
- **What happens at the limit:** "When a push is rate-limited, CodeRabbit posts a rate-limit comment on the pull request and a passing check titled 'Review rate limited' — the check passes by design so it never blocks merging on protected branches. The comment is the authoritative signal that no review ran." On GitHub it shows as Neutral ([status check][status]). "A blocked push does not consume a review or delay when your next review becomes available." "CodeRabbit pauses new reviews until more reviews become available". So: skipped with a comment, not queued. No automatic retry is described ("Docs don't say" of one; searched "queued", "retry", "automatically resumes"). The way back: `@coderabbitai rate limit` to see when a review is available, then `@coderabbitai review`.
- **Shared identity:** the docs advise to "Attribute automated PRs to the developers they belong to, so per-developer allowances aren't all drawn from one bot identity" (WebFetch). All our PRs come from one bot, so we share one allowance of 10 an hour on Advanced (5 on Essentials).
- **Our usage (measured, Nov 12 04:38–06:22 UTC):** CodeRabbit check runs on PRs #289–#294 add up to 10 completed reviews, 2 cancelled and 2 skipped runs in about 100 minutes (the docs don't say whether a cancelled run uses a review); #289 alone ran four reviews (three on `@coderabbitai review` comments by the bot, others on pushes). That is below the 10 an hour of Advanced but would not be below Essentials' 5 if it came in one hour. The 7-day count is the figure to watch: 10 reviews in under two hours is small against the 50 where Advanced's refill first drops, but a busy week of ticket PRs with several pushes each could reach it.

## 4. Settings that control when it reviews

All from [`reviews.auto_review` in the configuration reference][config] and the [automatic review controls][autoreview] unless marked.

| Key (`reviews.auto_review.`) | Default | What it does |
|---|---|---|
| `enabled` | `true` | "Review PRs automatically." Off means only on request, or per the keys below. |
| `description_keyword` | none | With `enabled: false`, "CodeRabbit reviews the PR only when this keyword is present in the description." |
| `auto_incremental_review` | `true` | "Re-run the review on each push." Off: "only the opening push is reviewed automatically" ([rate limits][ratelimits], WebFetch). |
| `auto_pause_after_reviewed_commits` | `5` | "Pause automatic reviews after this many reviewed commits since the last pause. Set to 0 to disable." The counter resets when the pause is lifted. |
| `drafts` | `false` | "Include draft PRs." |
| `ignore_title_keywords` | none | "Skip reviews when the PR title contains any of these keywords (case-insensitive)", silently. |
| `labels` | none | A positive label opts a PR in; "Labels starting with '!' are negative matches." With `enabled: false`, "a positive label match (for example ['review-ready']) triggers a review". |
| `base_branches` | default branch only | "Base branches (other than the default branch) to review. Accepts regex patterns", unanchored. |
| `ignore_usernames` | none | Skip PRs by these authors; "Matching is exact and case-sensitive"; it "takes precedence over all other controls". |

- **Path filters** are a separate key, `reviews.path_filters`: patterns with `!` exclude, patterns without include ([path instructions][paths]). `reviews.path_instructions` adds per-path guidance, "maximum total length of 20000 characters" ([configuration][config]). A docs-only PR with every file excluded gets "No files to review", a skipped check ([status check][status]). **Docs don't say** of a setting that skips a PR by its changed paths alone other than that (searched: "skip PR docs only", "ignore PR if only markdown files changed"); the title, label and path filters are the levers.
- **Draft handling:** a draft is skipped by default. `@coderabbitai full review` "overrides configuration skips such as drafts" ([status check][status]). A draft marked ready spends 1 review ([rate limits][ratelimits]).
- **Config file vs dashboard:** a repo `.coderabbit.yaml` is used "instead of the central configuration; repository settings take precedence" ([central configuration][central]). The dashboard route: "In your repository or organization settings, switch to **All Settings**, then under **Reviews**" ([commit status][azure], which names `Commit Status` this way). **Docs don't say** the dashboard label for each `auto_review` key; I did not find a list (searched: "dashboard Auto Review toggle", "organization settings auto review drafts"). Our repo has no `.coderabbit.yaml` (per the PR doc of that day, now `docs/agents/pull-requests.md`), so the dashboard defaults apply.
- **Free summary on unseated authors:** `enable_free_tier` ([seat assignment][seats]) controls the free summary posted on PRs whose author has no seat; it is not a review setting.

## 5. Commands in a PR comment

Answered ([command reference][commands], [commands guide][guide]). Posted as a PR comment unless marked:

- `@coderabbitai review`: "Incremental review of new changes" ("does only incremental review (what changed since last review)").
- `@coderabbitai full review`: "Complete review from scratch" (disregards its earlier comments).
- `@coderabbitai pause` / `resume`: stop or restart automatic reviews on that PR. Manual `review` still works while paused.
- `@coderabbitai ignore`: in the **PR description**; "While present, CodeRabbit will not automatically review any commits; other commands and chat still work."
- `@coderabbitai rate limit`: "Show PR review availability and when to try again".
- `@coderabbitai summary` (description), `resolve`, `approve` ("Resolve threads and approve PR"), `configuration`, `generate configuration`, `help`, `generate docstrings`, `generate unit tests`, `fix comments`, `autopilot`, `fix-ci`, `generate sequence diagram`, `configuration override` (description, "Adjust select settings for one PR").
- `approve` would approve the PR as the bot; our rule is one approval of any kind and Greptile's rule is never to ask for approval, so treat it the same way (my judgement).
- **Do commands work when a bot posts them? Yes, seen on our repo.** On PR #289 `lcb-claude[bot]` posted `@coderabbitai review` at 04:50:16, 05:01:16 and 05:12:22 UTC. The 05:01 and 05:12 requests got a CodeRabbit reply comment ("Review finished.") and a completed review whose check started 16 seconds (05:01:32) and 51 seconds (05:13:13) after the request. The 04:50 request, while the bot still had no seat, left no CodeRabbit run on the commit I could find. The docs say nothing either way about bot-posted commands ("Docs don't say"; the rate-limits page "doesn't say how bot-posted commands are treated", WebFetch).
- The reply carries this note: "CodeRabbit is an incremental review system and does not re-review already reviewed commits. This command is applicable only when automatic reviews are paused." That is the comment's own wording; whether a `review` request on a commit already reviewed does nothing is not stated more precisely. Use `full review` to force it (spends 1 review).

## 6. How a finished review shows on GitHub

From [the status check page][status] and the six PRs (all by `gh api`, Nov 12):

- **A check run named `CodeRabbit`**, created by the GitHub App `coderabbitai`. States on GitHub: in progress (`Review in progress`), then "success (`Finished`), skipped, neutral, failure, or cancelled". "A skipped review shows **Skipped** and a rate-limited review shows **Neutral**."
- **Finished review, observed (e.g. PR #294):** `status completed`, `conclusion success`, `output.title` "Finished", `output.summary` starting "Result: Success - Review completed", then a Run ID, a link, and a table of steps with times ("Time taken | | 1m 30s 703ms"). The docs: "`Finished` on GitHub, `Review completed` ... CodeRabbit reviewed the commit and posted its results, or found nothing to review."
  - **Correction to our notes:** `output.summary` does not equal "Review completed"; it begins "Result: Success - Review completed". A test for exact equality would fail. `output.title` reads "Finished".
- **Skipped, observed (PRs #289 first commit and #290):** `completed skipped`, title "Review skipped: bot user not eligible for review", plus a PR comment "Review skipped. Bot user detected" (the comment text) as quoted in §2.
- **Cancelled, observed:** `completed cancelled`, title "Review cancelled", summary "Result: Cancelled - Head commit changed" (PR #289, a push during a review) and "Result: Cancelled - Pull request is closed" (PR #293 after merge). The docs: "A required check does not pass."
- **Rate limited:** `Review rate limited`, Neutral, passes. Not observed on our repo.
- **Failed:** "The check fails only when `reviews.fail_commit_status` is `true`. Otherwise it passes." So with the default (`false`) a failed review reads `completed success` with a title such as "Review failed". For a success to mean a review happened, read `output.summary` for "Review completed", not only the conclusion ([Azure DevOps page][azure]: "A `succeeded` state alone does not prove a review completed").
- **GitHub review objects:** with findings, CodeRabbit posts a review (state `COMMENTED`) whose `commit_id` is the commit it read, plus line comments. Observed: #289 had 19 `COMMENTED` reviews, in groups sharing one commit; #291 3; #292 7. With no findings, none: #293 and #294 have no review object. PR #294's summary comment says "No actionable comments were generated in the recent review."
- **Walkthrough comment:** one issue comment by `coderabbitai[bot]` per PR, created when the first review starts and edited later (#289: created 04:43:59, updated 06:03:41). Parts seen: a summary, an "Estimated code review effort" line, "Walkthrough", "Pre-merge checks" and a review-info section. A skipped bot PR (#290) got a comment of the "Review skipped" kind instead.
- **Timing, observed:** check start to finish on completed reviews: 1m 30s (#294, 2 lines), 5m 27s (#292, first push), about 6 to 9 minutes for the others; the longest 9m 15s (#289, 05:01:32–05:10:47) and 9m 24s (#289, 05:13:13–05:22:37). GitHub reviews were posted about 3 to 7 minutes after a check began, and further line comments kept arriving for several minutes after the check finished (#289 reviews at 05:24–05:27 after a check that finished 05:22:37).
- Some commits in a PR have no check at all (e.g. #289's `3b8ce47`, `a6c279f`). I did not establish whether those were pushed together with a later commit, paused, or never picked up. **Docs don't say** how long CodeRabbit may take to start; the PR doc (now `docs/agents/pull-requests.md`) says ten minutes.
- The docs add: "Missing: No `CodeRabbit` check on the head commit ... A required check waits and blocks merging."

## 7. Cost and timing, other

- **Docs-only PRs:** each one still spends a review unless every file is excluded by `path_filters` or the title/label controls skip it (§4). PR #294 was 2 changed lines and spent a review and a minute and a half.
- **Actions minutes:** none; CodeRabbit runs on its own side and reports through a check run (§6). **Docs don't say** "uses no Actions minutes" in so many words (searched: "GitHub Actions minutes", "runs on CodeRabbit servers"). Our workflow file doesn't mention it.
- **Chat:** the default trial has "50 chat messages per hour" ([plans][plans]). **Docs don't say** whether a command comment counts as a chat message (`review` is described as a PR review that costs one review).
- **Required checks:** a skipped, rate-limited or (by default) failed review shows as passing. A required `CodeRabbit` check would pass without a review; a cancelled one would not.
- **Data and privacy:** not covered here.

## What this means for when to ask

My judgement, from the above:

- The default (review each push, pause after 5 reviewed commits) fits small ticket PRs. For a PR that gets many fix pushes, the 5-commit pause quietly stops automatic reviews; only the check's "Review paused" title or the comment shows it.
- The cheapest way to ask once per PR: `enabled: false` plus a comment `@coderabbitai review` after the last push, one review per request. It would save reviews if we are near the fair-usage bands; at the pace measured in §3 we are not near Advanced's hourly limit, and the 7-day count matters more.
- One shared bot identity means one shared allowance; run several tickets at once and the hourly limit is shared.

## Not verified

- The two pages read with WebFetch (pricing and rate limits, seat assignment) were summarised by the tool; the Context7 copy agrees with the figures, but the rate-limit comment's exact text was not seen (no rate limit has been hit on our repo).
- Context7's copy has no date.
- Whether our bot's seat adds a charge, the default usage-based mode, and the dashboard labels for each setting need Ronny to look in CodeRabbit's dashboard or ask its support.

[ctx7]: https://context7.com/websites/coderabbit_ai
[plans]: https://docs.coderabbit.ai/management/plans
[pricing]: https://www.coderabbit.ai/pricing
[ratelimits]: https://docs.coderabbit.ai/management/rate-limits
[usage]: https://docs.coderabbit.ai/management/usage-based-addon
[seats]: https://docs.coderabbit.ai/management/seat-assignment
[status]: https://docs.coderabbit.ai/pr-reviews/status-check
[config]: https://docs.coderabbit.ai/reference/configuration
[autoreview]: https://docs.coderabbit.ai/configuration/auto-review
[paths]: https://docs.coderabbit.ai/configuration/path-instructions
[central]: https://docs.coderabbit.ai/configuration/central-configuration
[azure]: https://docs.coderabbit.ai/platforms/azure-devops
[commands]: https://docs.coderabbit.ai/reference/review-commands
[guide]: https://docs.coderabbit.ai/guides/commands
[prs]: https://github.com/Local-Cardboard/localcardboard/pull/289
