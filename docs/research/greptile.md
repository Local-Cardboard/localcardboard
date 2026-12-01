# Greptile, the code review tool: research for review options

Checked on 2026-11-03 (about 16:30–17:30 UTC) against Context7's copy of Greptile's docs ([`/websites/greptile`][ctx7]), about 70 focused queries. Context7 gives no scrape date; the newest dated item in it is the changelog entry of 2026-10-21 ("Separate Filters and Tier Rules", [changelog][changelog]), and it mentions TREX going generally available on 2026-10-16 and self-hosted release `202609.10`, so the copy is no older than 2026-10-21. Where the docs had nothing after at least three phrasings, two greptile.com pages were read with WebFetch: [Pricing][pricing] and [Security][security], each marked "greptile.com page, not in the docs scrape". WebFetch returns a summary rather than the raw page, so the quotes from those two pages are as that tool gave them (see "Not verified"). Our own numbers were measured on GitHub the same day with `gh` (31 PRs, their commits, and the CI runs they started; §2). Nothing was installed, signed up for or configured. Nothing here is a decision.

On Nov 3, 2026, [the first review policy](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0078-greptile-reviews-every-push-to-the-draft-build-pr.md) called for a Plus review on every push to the draft build PR. On Nov 13, [the spec workflow](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) limited reviews to two per spec PR, on request. The [current Greptile review policy](../agents/git.md#greptile-reviews) sets the product-code boundary, budget and fallback.

**Seen after setup (Nov 3, Greptile's dashboard and [PR #170][pr170]),** settling some "docs don't say" items below:

- Greptile reviews a PR opened as a draft by `lcb-claude-ronny[bot]`, again after a push, and obeys `@greptileai review this at apex` posted by that bot (👀 on the request when it starts, 👍 when done).
- A review that finds nothing new posts no new GitHub review: Greptile edits its one summary comment, whose footer counts the reviews and names the last commit reviewed. Its check is called "Greptile Review"; each of the three reviews of this ~400-line PR took about 3 minutes.
- Credits come in batches with end dates, and the billing page warns before one ends: on Nov 3 it showed 542 credits, "43 credits expire on Nov 5, 2026". It doesn't say when the rest end. Its info note says only that manual purchases don't count toward the monthly spend limit.
- The dashboard's status check has a "Required confidence to pass" setting, 0 to 5. At 0, "The check never fails on confidence."
- The dashboard labels TREX "Beta", though the changelog calls it generally available since Oct 16.

## Summary for Ronny

Greptile is a robot reviewer. Once it is installed on our GitHub repository, it reads a pull request (a PR, the bundle of changes Claude sends you to approve), compares it with the rest of our code, and leaves comments on GitHub the way a human reviewer would: a summary at the top and notes on particular lines. It runs on Greptile's own computers, so it costs us no GitHub Actions minutes.

**What 500 credits buy.** One ordinary review costs 1 credit; a deeper one costs 3, and the deepest costs 10. Credits are spent per review, not per line. With Greptile's out-of-the-box settings (skip drafts, review once when a PR opens or is marked ready), our kind of month uses roughly **13 to 40 credits**, and even a very busy month about 110 to 160. The one way to run out is to let it re-review every push to the big build PRs at the deepest level: in a busy month that comes to about **900 credits**, almost twice the 500. The startup offer is 500 free credits a month **for 6 months** (Greptile's pricing page).

**What I'd recommend: option (d), "review when asked".** Turn automatic reviews off. Once per milestone, just before you mark the build PR ready, someone posts `@greptileai review this draft at apex` on it. That is one deep review, about 10 credits, plus perhaps one ordinary re-check after the fixes. Claude fixes what it finds while the PR is still a draft, so CI still runs only once. It comes to about 35–65 credits a month, about a tenth of the allowance, and still fits if the free credits end.

**Before relying on it, test it once on a small PR.** The docs don't say whether Greptile reviews PRs opened by a bot account like ours (it skips some well-known bots by default), whether it answers a review request posted by a bot, or how well it copes with a 30,000-line PR (its troubleshooting page warns that very large PRs can time out or get only partial reviews).

**Settings that matter for safety:** keep "auto-approve" off, because our `main` needs only one approval and doesn't say whose. Keep "update pull request description" off, so it can't rewrite the "Your decision, Ronny" part of a build PR. The "Help us improve Greptile" switch, which lets Greptile learn from our review activity, is on by default; whether to turn it off is your call.

## 1. What Greptile does

Answered, from the docs:

- **PR review is the product.** "Greptile is an AI code review agent that automatically reviews every pull request with complete understanding of your codebase" ([introduction][intro]). A review posts "a PR summary + inline comments" ([first PR review][firstpr]), with optional parts: a text summary, a 0–5 confidence score, a findings table and a diagram ("sequence, ER, class, or flow — auto-selected based on changes") ([quickstart][quickstart], [greptile.json reference][jsonref]).
- **Codebase indexing.** It parses every file into a graph of files, functions, imports and calls, and "Stores the complete graph for instant querying during code reviews" ([graph-based context][graph]).
- **Knowledge base.** "Every repository that Greptile reviews has a knowledge base - a living set of docs that explain how your codebase actually works": an index, per-area docs and a list of past revert PRs, which Greptile writes, keeps updated and reads on every review ([knowledge bases][kb]).
- **Review tiers**: Base, Plus, Apex, or Auto (§2) ([review tiers][tiers]).
- **Rules and context**: custom rules in the dashboard or repo files, and auto-detected agent rule files such as `CLAUDE.md` (§5).
- **Learning**: it adjusts to thumbs-up/down reactions, replies and whether comments get addressed, and suggests rules after about 10 PRs (§5).
- **Conversation**: it replies to follow-up comments in its review threads ([changelog][changelog]), answers `@greptileai` questions in PR comments ([developer essentials][essentials]), and has a "Chat with PR" panel in its own dashboard that can also act on the PR (comment, approve, merge, …) as the signed-in user ([review interface][review-ui]).
- **Auto-approve**: it can approve PRs with a clean 5/5 review, off by default (§6) ([auto-approve][autoapprove]).
- **TREX**: "TREX tests your pull requests end to end. It starts your app in a sandbox, clicks through the flows the change affects, and posts what it found with a video of each flow"; 3 credits per run on top of the review ([changelog][changelog], [TREX][trex]).
- **Tools for coding agents**: a CLI that reviews a local branch without a PR, an MCP server, a Claude Code plugin, agent skills, and a "Fix with your Agent" button on each comment (§8).
- **Self-hosting**: Docker Compose or Kubernetes, including air-gapped; needs an Enterprise licence ([deployment options][deploy]).

A general "chat with your codebase" product or a REST query API: I found only the MCP tools and the CLI's API key, nothing like a public `/query` API ("REST API v2 query repositories index endpoint authentication", "Greptile API query endpoint pricing per request API key", "api.greptile.com v2 query search endpoints for developers").

## 2. Credits, and how far 500 a month goes

### What spends a credit (answered)

The billing page's table is the whole list it gives ([billing][billing]):

| Usage | Credits |
|---|---|
| Base review | 1 |
| Plus review | 3 |
| Apex review | 10 |
| TREX run | 3 (on top of the review) |

- "With **Auto**, you pay for the tier that ran." Auto "picks a tier for each PR from its size, risk, and complexity" ([billing][billing], [review tiers][tiers]). So **cost does not scale with lines**; it scales with the tier, and Auto's tier depends partly on size.
- "Only completed reviews spend credits" ([billing][billing]); a review that fails or times out costs nothing.
- "[CLI reviews] cost the same as pull request reviews. The free plan doesn't include them" ([billing][billing]).
- **A push to an open PR** is a new review, at full price, only if automatic reviews include `push`: "`push` - reviews pushes that add commits"; the default is `["open"]`, which "reviews when the PR is opened, reopened, marked ready, or given a trigger label" ([controlling nitpickiness][nitpick], [greptile.json reference][jsonref]). The docs describe no cheaper "incremental" re-review.
- **A comment can raise the tier but not lower it**: "A request can raise the tier above the configured one but cannot lower it. The request applies only to that review; later pushes revert to the configured tier" ([review tiers][tiers]).
- "Credits cost **$1** each and are shared across your organization." "When credits run out, new reviews pause until you add more" ([billing][billing]).

**Docs don't say** whether these spend credits: chat questions (Chat with PR, `@greptileai` questions, thread replies), indexing and re-indexing, knowledge-base builds, MCP or API calls. None appears in the billing table; I asked "chat with codebase questions cost, Greptile chat feature", "does replying to Greptile in a thread or asking @greptileai a question cost credits", "does Chat with PR use credits; dashboard chat billing", "Does indexing a repository or re-indexing cost credits", "knowledge base generation billing cost, MCP tool calls cost, read-only tools free". The pricing page doesn't mention chat or API pricing either.

### Our PRs, measured

From `gh pr list --state all` and each PR's commits and timeline, 2026-11-03. Every merged PR was opened by `lcb-claude-ronny[bot]`; #1 was opened by Ronny and closed unmerged.

- **31 PRs in 7 days** (Oct 28 – Nov 3), 30 merged. 29 of them were opened Oct 28–30; since PR #69 (Oct 30) the only one is #165. Small doc edits now go straight onto the milestone branch.
- **5 build PRs:** #7 M0 (8,648 lines added, 31 files), #16 M1 (2,463, 19), #17 M2 (3,714, 26), #18 M3 (2,857, 28), #165 M8 (**30,694 added, 279 deleted, 338 files, 306 commits**).
- **25 side PRs:** median 72 changed lines, largest 1,445 (#27); 14 of 25 under 100 lines.
- **How #165 is made up** (`git diff --numstat` from its base `4236f6f`): test code 14,662 lines added, `src/` 8,671, Drizzle snapshot JSON 4,052, migration SQL 285, `docs/` 1,990, test fixtures 480, `data/` 413, lockfile 79.
- **Pushes while open.** CI starts one `pull_request` run per opened, push and ready-for-review event (our `ci.yml` listens to `opened, synchronize, reopened, ready_for_review`), and keeps a record even when it skips a draft. That makes the run count a measured count of these events. Build PRs: #7 2, #16 8, #17 9, #18 2, #165 **15** (opened as a draft 05:11 UTC, 13 pushes while a draft, marked ready 16:56 UTC, approved 17:01, merged 17:02). Side PRs #19–#69: 31 events across 20 PRs; #2–#6 predate CI, counted as 1 each. Averages: **7.2 events per build PR (36 / 5)**, **1.44 per side PR (36 / 25)**.
- **Tickets.** M8's commits name 109 different issue numbers (`(#n)` at the end of the subject line); M0–M3 had 2–9 issues each (`gh api milestones`).

### Credit sums

Estimates, with the arithmetic. The volume per month is my guess, built from the measurements:

- **Typical month:** 3 build PRs + 10 side PRs. Five milestones remain (M4, M5, M6, M7, M9); M8 ran Oct 29 – Nov 3.
- **Busy month:** 5 build PRs (every remaining milestone) + 107 side PRs (the first week's rate: 25 × 30 / 7 ≈ 107).
- **Tier guesses:** side PRs run at Base (1). Build PRs run at Apex (10) under Auto or under the docs' own advice, "Add a second rule where **Files changed** is **More than** `30`, and set **Review tier** to **Apex**" ([review tiers][tiers]); #165 changed 338 files. Pinned to Base, they cost 1.

| Case | Settings | Typical month | Busy month |
|---|---|---|---|
| Best | Defaults (drafts skipped, review on open/ready only), tier pinned to Base | 3×1 + 10×1 = **13** | 5×1 + 107×1 = **112** |
| Defaults | As above, but Auto picks Apex for build PRs | 3×10 + 10×1 = **40** | 5×10 + 107×1 = **157** |
| Worst | Every push reviewed, drafts reviewed, build PRs at Apex | 3×7.2×10 + 10×1.44×1 = 216 + 14 = **230** | 5×15×10 + 107×1.44×1 = 750 + 154 = **904** |

So the worst case of a busy month overruns 500 by about 400. A single M8-sized PR reviewed on every push costs 15 × 10 = 150 credits on its own. TREX would add 3 per review; it needs its own setup and is not counted above.

### Plan terms (answered, greptile.com page, not in the docs scrape)

From the [pricing page][pricing]: "Pre-Series A startups with under $2M revenue in the past 12 months get 500 free credits a month for 6 months." The free Starter plan has "1 active developer" and "50 free credits per month"; Pro is "Buy credits as you need them at $1 each", "Unlimited developers and agents, no seat fees", and "Credits are prepaid and shared across your whole org."

**Docs don't say** whether credits expire or roll over: neither the docs nor the pricing page answers it ("do unused credits expire or roll over to next billing period", "credit expiration date, purchased credits valid for how long" (no match), "billing period credits included per active developer"). The changelog's "Usage Limits" entry speaks of "the 50 credits included per active developer in a billing period" and a dollar cap on spend beyond them; when the cap is reached, "Greptile skips new reviews until the next billing period or until you raise the limit" ([changelog][changelog]). That wording doesn't match the pricing page's "no seat fees", so it may describe an older plan.

## 3. Setup

**Install (answered).** Through the **Greptile Apps** GitHub App: in Greptile, Code Providers → Connect → GitHub Cloud; in GitHub, pick the account, then "**All repositories**" or "**Only select repositories**"; back in Greptile, link the organization and click Enable on the repos to review ([quickstart][quickstart]). "GitHub App webhooks are managed by the app" ([code providers][providers]). Alternatively, `greptile onboard` in a terminal does the same and also imports agent rule files (§5) ([CLI onboarding][clionb]). For us: Ronny installs it on `healingpro` with "Only select repositories" → `localcardboard`. It would be a second GitHub App beside `lcb-claude-ronny`.

**Permissions: docs don't say what the hosted app asks for.** The quickstart shows them only in a screenshot. The closest written list is for a **self-hosted** GitHub App: "Permissions: Contents (read), Pull requests (read/write), Issues (read/write)", "Events: Pull request, Push, Issue comment" ([AWS Terraform deployment][sh-tf]). The hosted app also posts status checks and can approve PRs (§6), which would need more than that list (my inference). I asked "install GitHub App permissions requested repository access", "Greptile Apps GitHub permissions read write contents pull requests checks", "GitHub App permissions list: checks write, commit statuses, metadata, members read", "Greptile Apps GitHub requested permissions approve new permissions organization owner". The real list shows on GitHub's install screen.

**Settings that bear on §4–6 (answered).**

Dashboard, Settings → Code Review → Greptile Review Configuration ([quickstart][quickstart], [controlling nitpickiness][nitpick], [review tiers][tiers]):

- **Automatic reviews**: Never, On PR opened, On new pushes, or On all events.
- **Review draft pull requests**: a toggle, off by default.
- **Filters**: include or exclude PRs by author, label, branch or keyword.
- **Review tier**, plus tier rules (first match wins).
- Also under Settings → Code Review: PR Summaries (summary, confidence score, findings, sequence diagram, "Update pull request description", image badges) and Auto-approve PRs.
- Settings → Organization → Data & privacy: "Help us improve Greptile" ([organization settings][orgset]).
- Memory → Custom rules ([custom standards][custom]).

Repo files ([`.greptile/` configuration][cfg], [reference][cfgref], [greptile.json reference][jsonref]):

- `.greptile/config.json` (settings and structured rules), `.greptile/rules.md` (plain-markdown rules), `.greptile/files.json` (repo files to read as context). A `.greptile/` folder can sit in any directory, and nested ones cascade.
- `greptile.json` at the repo root is the older form. "If both `.greptile/` and `greptile.json` exist in the same directory, `.greptile/` takes precedence and `greptile.json` is ignored."
- Order of priority: "`.greptile/` folder", then "`greptile.json` in repository root", then "Dashboard settings"; "Rules from the dashboard and from config files all apply" ([greptile.json reference][jsonref]).
- "Greptile reads greptile.json from the source branch of the PR" ([troubleshooting][trouble]), while the auto-approve policy is read "from the PR's base branch" ([auto-approve][autoapprove]).
- A repo file is a commit in our repo; dashboard settings are not.

## 4. Control

Answered, except where marked:

- **Skip drafts: yes, by default.** "By default, Greptile **skips draft PRs** to reduce noise." To review one anyway: `@greptileai review this draft` ([developer essentials][essentials]). Config: `triggerOnDrafts`, "Default is `false`" ([greptile.json reference][jsonref]).
- **Review only when asked: yes.** "To disable automatic reviews entirely (manual trigger via `@greptileai` only)": `"autoReview": []` ([controlling nitpickiness][nitpick]); the legacy `skipReview: "AUTOMATIC"` "skips auto-reviews but allows manual triggers" ([greptile.json reference][jsonref]). Triggers are a comment (`@greptileai`, `@greptile`, `@greptileai review this at apex`) ([review tiers][tiers]) or the MCP tool `trigger_code_review` (§8). A **trigger label** counts as an "open" event, and `labels` means "Only review PRs with these labels" ([config reference][cfgref]). Where a trigger label is named, the docs don't say ("trigger label: review when a label is added to PR, label trigger setting", "labels filter only review PRs with label greptile, adding label triggers review").
- **Skip folders or files: yes.** `ignorePatterns`, in `.gitignore` syntax. But "`ignorePatterns` will only ignore those files during PR review. Greptile will still index them" ([controlling nitpickiness][nitpick]).
- **Filters:** `labels`, `disabledLabels`, `includeAuthors`, `excludeAuthors`, `includeBranches`, `excludeBranches`, `includeKeywords`, `ignoreKeywords`, with globs; "Negation is not supported" ([config reference][cfgref]).
- **Limit comments:** `strictness` 1–3 ("`3` = critical only"), `commentTypes` (`logic`, `syntax`, `style`), and `updateSummaryOnly` ("Only update the summary, don't post individual inline comments") ([config reference][cfgref]). Rules carry a `severity` ([`.greptile/` configuration][cfg]). **Docs don't say** of a maximum comment count: I asked "strictness levels, commentTypes, limit number of comments per review, severity threshold", "maximum number of inline comments Greptile posts per review, cap comments" and "too many comments noisy review, reduce comment volume settings"; the answers name only the levers above.
- **Ignore huge PRs or cap their size: docs don't say.** There is no "skip when more than N files or lines" filter. Tier rules can match "**Files changed** is **More than** `30`", but only to set the tier: "Tier rules only set the tier. **Filters** decide which PRs get reviewed" ([review tiers][tiers]). I asked "large pull request limits maximum files or lines, PR too large to review", "maximum number of files reviewed per PR, file count cap, diff truncated", "Greptile skipped review because PR has too many changed files or lines", "review failed or timed out on huge diff, troubleshooting large PRs".
- **A 30,000-line PR.** The docs name no hard limit. The troubleshooting page lists, under "Reviews Taking Too Long", the symptoms "Reviews never complete or take hours", "'Pending' status that doesn't update", "Timeouts or partial reviews", with first cause "**Large PR Size**" and the fixes "Split large changes into smaller, focused PRs" and `ignorePatterns` ([troubleshooting][trouble]). Expected times are "Small PR: ~1-2 minutes", "Medium PR: ~3 minutes", "Large PR: 3-5 minutes" ([developer essentials][essentials]). Apex is described as "our most intensive review for large, complex PRs" ([review tiers][tiers]). A failed review spends nothing (§2). My estimate: ignoring `drizzle/**/snapshot.json`, `docs/**`, `test/fixtures/**`, `data/**` and `package-lock.json` would take about 7,000 lines (4,052 + 1,990 + 480 + 413 + 79) off #165, leaving about 23,700, still far beyond "large".

## 5. Following our rules, and learning

**Rule files (answered).**

- The changelog's "Code Review v3" entry says reviews "auto-detect project rule files (e.g., `CLAUDE.md`, `.cursor/rules`)" ([changelog][changelog]).
- `greptile onboard` "scans your checkout and imports **every** match as org-wide custom context: `CLAUDE.md` and `.claude/rules/**/*.md`, `AGENTS.md`, `.cursorrules` and `.cursor/rules/**/*.mdc`. There is no picker — anything it finds, it takes" ([CLI onboarding][clionb]).
- For other folders, `.greptile/files.json` lists "Existing files the reviewer should read for context", each with a `path`, a `description` and an optional `scope` glob ("Files without a scope are included in every review") ([config reference][cfgref]). `docs/adr/`, `docs/architecture.md` and `GLOSSARY.md` would go there, the ADRs best scoped to the code they govern. The docs show single files, not folders, so 77 ADRs would mean 77 entries or a few chosen ones (my reading).
- Rules can also be written in the dashboard (Memory → Custom rules), in `rules.md`, or as `rules` in `config.json`. Free-form `instructions` exist too ([custom standards][custom], [config reference][cfgref]).
- My judgement: `CLAUDE.md`'s Hard rules (no storefront scraping, unaltered Scryfall images, User-Agent and rate limits, the MTGJSON/TCGplayer credit) are useful to a reviewer. Most of the rest, and all of `docs/agents/`, is session workflow that would add noise as review rules.

**Learning (answered).**

- "Thumbs up/down reactions provide immediate feedback" ([nitpicks][nitpicks]). Replies count too: "Reply with context | 'This is our pattern because...'"; "It takes 2-3 weeks of consistent reactions for Greptile to adapt to your team's preferences" ([developer essentials][essentials]).
- Ignored comments count: a comment type ignored "3+ times" that isn't a critical bug gets suppressed; security issues, memory leaks and missing input validation "Never Get Suppressed" ([nitpicks][nitpicks], [memory and learning][learn]). A comment counts as addressed "when there's a **commit after the comment** that modifies the relevant file" ([auto-fix][autofix]).
- "Reviews now learn your team's standards from past GitHub and GitLab PR comments" ([changelog][changelog]).
- Suggested rules: "After ~10 PRs, Greptile detects consistent patterns. You can approve, modify, or ignore suggestions" ([custom standards][custom]).

**Inspecting and turning it off.**

- **Inspect: yes.** Memory → Custom rules shows each rule's status ("Active, Inactive, or Suggested"), a Usage count and an Addressed Rate ([custom standards][custom]). The MCP tool `list_custom_context` filters on `greptileGenerated` ([MCP tools][mcptools]).
- **Product-wide training: yes, it can be turned off.** "**Help us improve Greptile** is on by default. Greptile learns from your organization's review activity (comments, replies, reactions) to improve the code review agent. Turn it off to exclude your organization" ([organization settings][orgset]).
- **The per-organization learning (suppressing ignored comment types, learning from past comments): docs don't say** of an off switch. I asked "memory and learning: how to view, edit, disable learned rules", "turn off learning or disable automatically generated suggested rules in Memory dashboard", "opt out of Greptile learning from team comments, setting to stop learning". Suggested rules need approval before they apply ("Approve suggested rules before testing them", [custom standards][custom]).
- Our risk (my judgement): Claude sessions replying to, or not acting on, Greptile's comments also train it. Agents that push back on comments, or ignore them, could teach it to stay quiet about things Ronny would want flagged.

## 6. Cost beyond credits: Actions, checks, merging

- **GitHub Actions minutes: none for the hosted app, by its design.** Reviews start from the app's webhooks ("GitHub App webhooks are managed by the app", [code providers][providers]) and run on Greptile Cloud. The only Actions-style setup in the docs is optional: running the CLI in a CI job with `GREPTILE_API_KEY`, written for self-hosted deployments ([self-hosted CLI reviews][sh-cli], [CLI][cli]). **Docs don't say** "uses no Actions minutes" in so many words ("does Greptile run in GitHub Actions workflow minutes", "run Greptile CLI review in CI pipeline GitHub Actions job example", "how Greptile receives pull request events webhook from GitHub App, where reviews run"). The docs describe nothing that adds a workflow file.
- **Indirect Actions cost (measured).** Every fix pushed to a *ready* PR reruns our CI. A code run took 203–227 s on Nov 3 and a docs-only run about 25 s. A draft costs nothing: #165's 13 draft pushes were all skipped in 1–9 s.
- **Status checks: yes, by default.** `statusCheck` defaults to `true`: "Post a review status check on GitHub … Set to `false` to disable" ([config reference][cfgref]). Elsewhere: "Greptile posts a status check (pass/fail indicator) instead of a comment like 'X files reviewed, no comments'" ([greptile.json reference][jsonref]).
- **Blocking merges: not on its own (measured).** `gh api repos/healingpro/localcardboard/rules/branches/main` shows one required check, `CI` from integration 15368 (GitHub Actions), `required_approving_review_count: 1`, `require_code_owner_review: false`, `required_review_thread_resolution: false` and `dismiss_stale_reviews_on_push: true`. Greptile's check would show on the PR but not be required unless Ronny adds it, and its open comment threads don't block either.
- **Auto-approve is the one way it could affect merging.** It is off by default (`autoApprove.enabled` "`false`"). If turned on with no cap, "the ceiling is **Critical** — Greptile can approve any PR with a clean 5/5 review" ([auto-approve][autoapprove]). Our rule asks for one approval without saying whose. Whether GitHub would count Greptile's approval toward it is a GitHub question the Greptile docs don't answer (see "Not verified"). Keep auto-approve off.
- **PR description.** "Update pull request description" (`shouldUpdateDescription`) would change the PR body ([quickstart][quickstart], [config reference][cfgref]). Our build PR bodies carry Ronny's decisions, so it stays off.
- Greptile also adds an "eyes" emoji reaction to the PR when it starts and a thumbs-up when it posts ([first PR review][firstpr]).

## 7. Data

From the docs (answered where stated):

- "Greptile Cloud (SOC2 Type II)" ([introduction][intro], [key features][features]).
- **What it keeps:** the code graph ("Stores the complete graph", [graph-based context][graph]) and the knowledge base, a set of Greptile-written Markdown docs about our code that it refreshes "on a schedule" ([knowledge bases][kb], [MCP tools][mcptools]). The self-hosted design stores "Repository metadata and summaries", "Code embeddings (via pgvector)", "Review history and analytics" in Postgres ([self-hosted architecture][sh-arch]); the hosted service probably keeps the same kinds of data, but that is my inference. TREX recordings "are kept for 30 days" ([TREX results][trexres]).
- **Deleting:** "This permanently deletes the organization, cancels its subscription, and removes all its data for every member. It cannot be undone" ([organization settings][orgset]).
- **Training:** the "Help us improve Greptile" switch (§5).
- **Self-hosting** ("if you need data sovereignty, air-gapped environments, or custom LLM providers") needs an Enterprise licence ([deployment options][deploy]).

From the [Security page][security] (greptile.com page, not in the docs scrape):

- "Greptile stores customer code on an encrypted filesystem on our servers." "Code remains cached on our machines until access is revoked in your code host." "For Greptile Cloud, code is stored on AWS infrastructure provisioned by Greptile." No region is given.
- "Within 24 hours of administrator-initiated deletion, Greptile hard deletes all Customer Data"; "Greptile-maintained backups of services and data may be destroyed within 30 days."
- "Greptile uses third-party LLM providers for AI inference"; "our zero data retention agreements with LLM providers are available under Resources" (on its Trust Center).
- "Greptile may aggregate and anonymize Customer Data" and "may use such data to train and improve artificial intelligence algorithms and models". The opt-out is the same "Help us improve Greptile" switch.
- "Greptile is SOC 2 Type II compliant"; the report is available on request from the Trust Center.

**DPA (data processing terms): docs don't say.** The pricing page lists "a custom DPA" under Enterprise only; whether Pro or startup accounts get a standard one, neither says. Greptile's terms and privacy pages weren't found at `/terms` or `/privacy` (both returned 404).

## 8. Working with Claude Code

- **Its comments are ordinary GitHub comments (answered, with my reading of the IDs).** The MCP docs' example shows Greptile's summary with `commentId` `IC_kwDO…` and an inline note with `PRRC_kwDO…`, both by `greptile-apps[bot]` ([MCP tools][mcptools]). Those are GitHub's ID prefixes for an issue comment and a pull-request review comment, so `gh api repos/healingpro/localcardboard/issues/<n>/comments`, `…/pulls/<n>/comments` and `…/pulls/<n>/reviews` should read them, and our App's "Pull requests: read/write" allows replies. Greptile answers replies in-thread: "A classifier decides whether to respond and skips acknowledgments, approvals, or human-to-human discussion" ([changelog][changelog]).
- **MCP server (answered).** `claude mcp add --transport http greptile https://api.greptile.com/mcp`, then `claude mcp login greptile` ("For an SSH or headless session, run `claude mcp login greptile --no-browser`") ([MCP setup][mcpsetup]). "Greptile MCP uses OAuth for authentication"; "Each developer authenticates separately." Its tools include `list_pull_requests`, `get_merge_request` (with `hasNewCommitsSinceReview`), `list_merge_request_comments` (filter `addressed`), `trigger_code_review`, `list_code_reviews`, `search_greptile_comments`, custom-context tools and four knowledge-base tools ([MCP tools][mcptools]). **This is a new connector: ask Ronny.**
- **Claude Code plugin (answered).** `/plugin marketplace add greptileai/claude-plugin`, then `/plugin install greptile@greptile-claude-plugin`. It bundles the MCP server and the CLI and adds `/greptile:review`, which "dispatches a **headless** review: it reviews your working branch and does not need an open pull request". "Both surfaces sign in with OAuth. There is no API key to create" ([Claude Code integration][cc]).
- **CLI (answered).** `npm install -g greptile@latest`, "Requires Node.js 22 or newer"; `greptile review` "compares the current branch with the repository's default branch, reviewing committed changes that have not been merged. Uncommitted changes are ignored". `-b, --branch` sets another base; `--json`, `--plus` and `--apex` are flags; "The CLI holds back changed files that look like they contain secrets"; `greptile review status` has exit codes for scripts ([CLI][cli]). Sign-in is through the browser or `greptile login --api-key` / `GREPTILE_API_KEY`. **An API key is a new secret: ask Ronny.** Whether the npm package needs a compiler (we have none) the docs don't say.
- **Agent skills (answered).** `check-pr`, `cli-review` and `greploop`, installed with `npx skills add greptileai/skills`. `greploop` loops "until Greptile gives a 5/5 confidence score with zero unresolved comments" ([agent skills][mcpskills]). Each loop is a paid review (my reading of §2), so it can spend credits fast.
- **"Fix with your Agent"** buttons send a comment to Claude Code and other agents ([fix with your agent][fixagent]). They work on a person's computer, not our server sessions (my reading).

## 9. Other things that change the picture

- **Bot-authored PRs: docs don't say.** All our PRs come from `lcb-claude-ronny[bot]`. "Greptile excludes common bots such as `dependabot[bot]` and `renovate[bot]` by default", and setting `excludeAuthors` "replaces the default list" ([billing][billing]). The docs never list the defaults in full or say whether any `[bot]` author is skipped. I asked "PRs authored by bots or GitHub Apps, excluded authors default list, [bot] accounts reviewed", "default excluded authors list which bots are excluded by default", "reviewing pull requests opened by AI coding agents like Devin, Codex, Claude Code bot accounts". Whether a trigger comment *posted by* a bot is obeyed, the docs don't say either. The pricing page's "Unlimited developers and agents" suggests agent-made PRs are expected. A one-PR test settles both.
- **Credit expiry and rollover: docs don't say** (§2).
- **When credits run out:** "new reviews pause until you add more" ([billing][billing]).
- **Startup terms:** 500 free credits a month for 6 months, for "Pre-Series A startups with under $2M revenue in the past 12 months" (greptile.com pricing page, not in the docs scrape). The page doesn't say what happens after the 6 months. Presumably the account falls back to Starter's 50 free credits, or $1 a credit on Pro, but that is my guess. CLI reviews are not on the free plan ([billing][billing]).
- **Rate limits and repo size limits: docs don't say** ("rate limits and repository size limits for indexing"; "429 too many requests rate limited MCP or API, requests per minute" found nothing; "indexing large repositories time, monorepo size limit, indexing failed"). The only limits found are MCP paging caps (e.g. "max: 100" results, a 15-second search budget) ([MCP tools][mcptools]). Our repo is small: 465 tracked files, about 51,600 lines (measured).
- **Languages: answered.** "**All languages supported** — Greptile works with any programming language in your codebase" ([introduction][intro]), with TypeScript and SQL examples on its graph page ([graph-based context][graph]).
- **Review targets:** `includeBranches` / `excludeBranches` filter on the PR's *target* branch ([config reference][cfgref]). Our build PRs and side PRs all target `main`.

## Our review flow today

From [CLAUDE.md][claude-md] (Workflow), [`ci.yml`][ci], the [builder brief][brief] and [overnight runs][run]:

- **A milestone's tickets** are built one at a time by builder helpers, each in its own worktree. Each builder runs lint, typecheck and its tests, and the orchestrator merges the work into the milestone's branch (`search` for M8).
- **Review before the PR.** When every ticket is built, the build session runs the `code-review` skill (a Standards reviewer and a Spec reviewer side by side) on that branch and fixes what it finds.
- **The build PR** is then opened as a **draft**. CI skips drafts ("Drafts are work in progress; CI runs once the PR is marked ready"). Ronny reads the "Your decision, Ronny" part and marks it ready, which runs CI once; then he approves and merges. For #165 that was ready at 16:56 UTC, CI done in 227 s, merged at 17:02.
- **Side PRs** are opened ready. CI runs on each push (about 25 s for docs-only), and Ronny approves and merges, often within minutes. Since Oct 30 small doc edits have gone on the milestone branch instead.
- No review happens per ticket on GitHub: tickets never get their own PR.

## Options: where Greptile could fit

Credits use the typical/busy months of §2. "Catches" is my judgement.

| Option | Credits a month (typical / busy) | Actions minutes | What it catches | Risks |
|---|---|---|---|---|
| (a) Don't use it | 0 / 0 | 0 | Nothing new; `code-review` and Ronny remain | None new |
| (b) Side PRs only | open only: 10×1 = **10** / 107×1 = **107**; with pushes: 10×1.44 ≈ **14** / 107×1.44 ≈ **154** | 0 extra unless fixes are pushed (≈25 s–4 min each) | Slips in small docs/config PRs; little real code there (median 72 lines) | Low value; comments on docs PRs Ronny merges in minutes; side PRs are rare now |
| (c) Build PR once, automatically when marked ready | Base: 3×1 = **3** / 5×1 = **5**; Apex: 3×10 = **30** / 5×10 = **50**; with one re-review after fixes: **60** / **100** | Each fix push reruns CI (≈4 min); approvals are dismissed on push | Cross-cutting bugs in the whole milestone | Review lands after Ronny has usually merged (#165 merged 6 minutes after ready); a 30k-line review may time out or be partial; fixes on a ready PR mean extra CI runs and a second approval |
| (d) On request only, on the draft build PR just before it's marked ready | 3×(10 Apex + 1 Base re-check) = **33** / 5×11 = **55**; plus a few Base requests on side PRs (≈5–10) → ≤ **65** | 0: fixes land while still a draft | Same as (c), with time to fix before Ronny decides | Bot-posted trigger may be ignored (untested) — fall back to Ronny typing it or the MCP tool; same size limits as (c); one more step in the build session |
| (e) Each ticket before it lands, via headless CLI review (`greptile review --branch <milestone branch>` or `/greptile:review`) | Base: an M8-sized milestone ≈ 109 + two small ones ≈ 20 → ≈ **130** / ≈ **250**; at Plus ×3 ≈ **390** / **750** | 0 | Bugs in each ~300-line change, the size reviews handle best | Needs the CLI or plugin installed, an OAuth sign-in or API key (new secret), and the repo connected; free plan excludes CLI reviews; overnight sessions must sign in unattended; whether reviews need the branch pushed is undocumented |

What each option changes in our docs and process:

- **(a)** Nothing.
- **(b)** Settings only (`includeBranches` can't tell side PRs from build PRs, since both target `main`; a `disabledLabels` label or `ignoreKeywords` such as "Milestone" in the title would).
- **(c)** Ronny waits for Greptile's review before approving, and a session handles its comments; CLAUDE.md Workflow gains a line.
- **(d)** Step 11 of [overnight runs][run] gains: post the trigger, wait for `greptile-apps[bot]`'s review, fix and push on the draft, record what was changed in the PR body. CLAUDE.md Workflow gains a line.
- **(e)** The [builder brief][brief]'s "Checks" gains a CLI review step; CLAUDE.local.md gains the install and sign-in facts.

## Recommendation

**Option (d): review on request, once per build PR, while it is still a draft.** My judgement, for these reasons:

- It puts a second, outside reader on the work that matters, the build PR, at the one moment it can still change cheaply: before Ronny decides and before CI runs.
- It uses about 35–65 of the 500 credits in a month, so it survives a busy month. When the free credits end, the Base-only form (6 or so credits a month) fits even the free plan's 50, if a bot counts as its one developer.
- It adds no workflow, job or required check and spends no Actions minutes, so it stays inside CLAUDE.md's CI rule.
- It needs no new secret or connector if the trigger is a plain comment.
- (e) catches more but needs an install, a sign-in and Ronny's say on a secret. It is the natural next step if (d)'s reviews of 30,000-line PRs turn out partial.

**First, a one-off trial on a small side PR** to settle the three unknowns: Greptile reviews a PR by `lcb-claude-ronny[bot]`; it obeys `@greptileai review this draft` posted by that bot (if not, Ronny types it); and a large review completes.

**Settings it would need (described, not applied):**

- Install Greptile Apps on `healingpro` → Only select repositories → `localcardboard`; enable that repo.
- Automatic reviews: **Never** (`"autoReview": []`). Review draft pull requests: **off** (the trigger comment still reviews a draft).
- Review tier: **Base**, pinned (not Auto), with no tier rules; the build PR's comment asks for Apex: `@greptileai review this draft at apex`.
- Filters: make sure `lcb-claude-ronny[bot]` is not excluded.
- Auto-approve PRs: **off**. Update pull request description: **off**. Status check: **off** (`statusCheck: false`), to keep the PR's checks to our one `CI`.
- Strictness **2** (or 3 if noisy); comment types `logic` and `syntax`.
- `ignorePatterns`: `drizzle/**/snapshot.json`, `package-lock.json`, `docs/research/**`, `test/fixtures/**`, `data/*.json`.
- Context: `.greptile/files.json` naming `CLAUDE.md` (for its Hard rules), `GLOSSARY.md`, `docs/architecture.md` and the ADRs that govern the code each scope covers. That is a repo file, so it lands through a PR; skip `docs/agents/`. Don't run `greptile onboard`, which imports every rule file it finds with "no picker".
- Memory → Custom rules: approve no suggested rule without reading it.
- Settings → Organization → Data & privacy, "Help us improve Greptile": Ronny's choice; off stops Greptile using our review activity to improve its product.
- If Greptile is dropped later: Delete Organization (removes all its data), then uninstall the app on GitHub.

## Not verified

- **The two greptile.com pages were read through WebFetch**, which summarises. Its quotes from [Pricing][pricing] and [Security][security] were not checked against the raw HTML: a plain `curl` with a browser User-Agent was refused by this session's permissions, and I didn't try again.
- **The hosted GitHub App's permissions** (§3): only a screenshot in the docs.
- **Whether GitHub counts a Greptile approval** toward our one required approval (§6). This is GitHub's rule, not Greptile's; check GitHub's docs before ever enabling auto-approve.
- **Whether bot-authored PRs are reviewed, and whether bot-posted trigger comments are obeyed** (§9).
- **How Auto would tier our PRs.** The Apex figure for build PRs is my estimate from the docs' ">30 files → Apex" advice.
- **Push counts** come from CI runs, which also count "opened" and "ready" events; a push of several commits counts once, which is how Greptile's `push` trigger would see it too (my reading). Volumes per month are estimates.
- **Whether chat, thread replies, indexing or MCP calls spend credits** (§2), and **whether credits expire** (§2).
- **Whether CLI reviews need the branch pushed to GitHub first**, and **whether `npm i -g greptile` installs without a compiler** on this server (§8).
- **What happens after the 6 startup months** (§9).
- **Whether `excludeAuthors` is dashboard-only.** The docs contradict themselves: [billing][billing] shows it in `greptile.json`, while a troubleshooting note on [controlling nitpickiness][nitpick] says "This is dashboard-only, not available in greptile.json".

[ctx7]: https://context7.com/websites/greptile
[pr170]: https://github.com/healingpro/localcardboard/pull/170
[intro]: https://www.greptile.com/docs/introduction
[graph]: https://www.greptile.com/docs/how-greptile-works/graph-based-codebase-context
[kb]: https://www.greptile.com/docs/how-greptile-works/knowledge-bases
[features]: https://www.greptile.com/docs/code-review/key-features
[billing]: https://www.greptile.com/docs/account/billing-seats
[tiers]: https://www.greptile.com/docs/code-review/review-tiers
[changelog]: https://www.greptile.com/docs/changelog
[nitpick]: https://www.greptile.com/docs/code-review/controlling-nitpickiness
[essentials]: https://www.greptile.com/docs/code-review/developer-essentials
[quickstart]: https://www.greptile.com/docs/quickstart
[firstpr]: https://www.greptile.com/docs/code-review/first-pr-review
[cfg]: https://www.greptile.com/docs/code-review/greptile-config
[cfgref]: https://www.greptile.com/docs/code-review/greptile-config-reference
[jsonref]: https://www.greptile.com/docs/code-review/greptile-json-reference
[custom]: https://www.greptile.com/docs/code-review/custom-standards
[trouble]: https://www.greptile.com/docs/troubleshooting/common-issues
[learn]: https://www.greptile.com/docs/how-greptile-works/memory-and-learning
[nitpicks]: https://www.greptile.com/docs/how-greptile-works/nitpicks
[orgset]: https://www.greptile.com/docs/account/organization-settings
[autoapprove]: https://www.greptile.com/docs/code-review/auto-approve-prs
[review-ui]: https://www.greptile.com/docs/code-review/review-interface
[cli]: https://www.greptile.com/docs/code-review/greptile-cli
[clionb]: https://www.greptile.com/docs/code-review/cli-onboarding
[mcpsetup]: https://www.greptile.com/docs/mcp/setup
[mcptools]: https://www.greptile.com/docs/mcp/tools
[mcpskills]: https://www.greptile.com/docs/mcp/skills
[autofix]: https://www.greptile.com/docs/mcp/auto-fix
[cc]: https://www.greptile.com/docs/integrations/claude-code
[fixagent]: https://www.greptile.com/docs/integrations/fix-with-your-agent
[providers]: https://www.greptile.com/docs/integrations/code-providers
[trex]: https://www.greptile.com/docs/trex/overview
[trexres]: https://www.greptile.com/docs/trex/results
[deploy]: https://www.greptile.com/docs/self-hosting/deployment-options
[sh-arch]: https://www.greptile.com/docs/self-hosting/system-architecture
[sh-tf]: https://www.greptile.com/docs/self-hosting/docker-compose/aws-terraform
[sh-cli]: https://www.greptile.com/docs/self-hosting/cli-reviews
[pricing]: https://www.greptile.com/pricing
[security]: https://www.greptile.com/security
[claude-md]: ../../CLAUDE.md
[ci]: ../../.github/workflows/ci.yml
[brief]: ../agents/builder-brief.md
[run]: https://github.com/healingpro/localcardboard/blob/34d0b07/docs/agents/implement-spec-run.md
