# Codex and Antigravity on their $20 plans: what they give and what each is for

**Antigravity is no longer in use:** Ronny uninstalled it on Nov 13, 2026 (#402; [ADR 83](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) (removed Nov 18, 2026)). Its half of this note is a record of the research. Codex is now on the $100 plan, so the limits given here for it are the $20 plan's.

Checked on Nov 12, 2026 (about 00:40–01:15 Chicago time) against OpenAI's and Google's own pages, read with WebFetch (which returns a summary of the page rather than the raw text, so quotes are as that tool gave them) and WebSearch to find the pages. Context7 was loaded first but covers library docs, not these products' pricing or help pages, so it was not used. OpenAI's `developers.openai.com/codex/*` pages now redirect to `learn.chatgpt.com/docs/*`; the links below are the final addresses. OpenAI's help centre (`help.openai.com`) answered HTTP 403 to both WebFetch and `curl`, so its articles are cited only through search-result snippets, marked as such. Local facts come from read-only looks at `~/.t3/userdata/` (no auth, token or credential file was opened). Nothing was installed or signed up for. Nothing here is a decision. Plans and limits at both companies change often; pages dated below should be re-read before relying on a number.

## Summary for Ronny

**Codex** is OpenAI's coding agent. It comes with **ChatGPT Plus, $20 a month**. Plus includes **GPT-6.1 Sol and GPT-6 Luna** (Sol is the model you call "GPT Sol"), and also GPT-6.1 Terra and a small amount of GPT-6 Astra. The allowance is counted in **messages per 5-hour window**, with an unspecified weekly cap on top. OpenAI's own estimate for Plus is **15–160 Sol messages per 5 hours**, a wide range because bigger tasks use more. Messages sent from the command line, the app and cloud tasks all come out of **one shared allowance**. When you run out you wait for the reset, or buy **credits** (Plus users can buy them without changing plan). For reviewing, Codex has a built-in `/review` command and a GitHub reviewer you call with `@codex review`.

**Antigravity** is Google's coding agent, run on **Google AI Pro, $19.99 a month**. Pro includes **Gemini 4 Argon, Gemini 3.8 Flash**, and (on a paid, non-trial subscription) **Claude 5.5 models**, plus GPT-OSS-120b. The allowance is counted by **how much work the agent does**, not by messages: "a high, generous quota, refreshed every five hours until the weekly limit is reached", and Gemini models share one pool "drawn down according to API pricing". Claude and GPT models are a **separate, fixed pool**. At the limit you wait, or turn on **AI credits**, which are pay-as-you-go. Google publishes no numbers for Pro, and many forum posts from spring 2026 complain of multi-day lockouts instead of 5-hour resets. Those are user reports, not Google statements.

**What this means for roles, in one line each:**

- Both give a secondary reviewer enough room for the council's pattern (a few deep read-only reviews per milestone). Neither page gives a number you could plan a month around: Codex gives a per-5-hour estimate, Antigravity gives none.
- Codex's allowance is the clearer one, and it has a purpose-built review command. Antigravity is the only route in this setup to Google's Gemini 4 Argon (Gemini 4 Carbon is Ultra-only).
- Antigravity in T3 Code lists Claude models too, but they are hidden in T3's settings (`hiddenModels`), and Antigravity's Claude models sit in the separate fixed "Claude and GPT models" pool (§2).
- Neither company says a flat dollar cost for a review. A review spends allowance you have already paid for, up to the limit.

## 1. Plans and models

### Codex (OpenAI)

- **Plan:** ChatGPT Plus, "$20/month", tagline "Power a few focused coding sessions each week." Plus includes "Codex on the web, in the CLI, in the IDE extension, and on iOS" ([Codex pricing][codex-pricing]). The same page, fetched through `chatgpt.com`, showed only "/ month" with no amount, so the $20 is from the `learn.chatgpt.com` copy ([ChatGPT's Codex pricing page][codex-pricing-cg]).
- **Models on Plus:** the Plus bullet reads "GPT-6.1 Sol and GPT-6 Luna". "GPT-6.1 Terra is available in Work and Codex on Plus, Pro, Business, Enterprise, and Edu plans." The Plus column also lists GPT-6 Astra, GPT-6 Sol, GPT-5.6 Sol, GPT-5.6 Luna and GPT-5.5; the page says GPT-6 Astra "has no separate compute-unit charge at launch" and that Plus includes limited Astra usage ([Codex pricing][codex-pricing], [ChatGPT's Codex pricing page][codex-pricing-cg]).
- **Docs don't say:** which model is the "flagship" or which is best for review. Searched: "Codex models", the pricing pages above. The model-ranking is not stated; only the names and message ranges are.

### Antigravity (Google)

- **Plan:** Google AI Pro, "$19.99/ month" ([Gemini subscriptions][gem-subs]). Google AI Plus is $4.99 and has no Antigravity listing; Google AI Ultra starts at $99.99 (5x Pro's limits) with a $199.99 tier (20x) ([Gemini subscriptions][gem-subs]). The Antigravity blog of May 19, 2026 says the "$20/month Google AI Pro plan is the entry-level option for experimentation" ([Changes to Antigravity plans][ag-changes]).
- **Models (Pro):** "Adds Gemini 4 Argon (paid or eligible trial only) and Claude 5.5 models (non-trial subscriptions only). Also includes 3.8 Flash, 4.6 models, and GPT-OSS-120b" (that is the fetch tool's summary of [Models][ag-models]). The page's full list: Gemini 4 Carbon, Gemini 4 Argon, Gemini 3.8 Flash, Gemini 3.7 Flash, Gemini 3.6 Flash, Gemini 3.1 Pro; Claude Sonnet 5.5 and Opus 5.5 (thinking), Claude Sonnet 4.6 and Opus 4.6 (thinking); GPT-OSS-120b. **Gemini 4 Carbon is Ultra only.** Claude 4.6 and GPT-OSS-120b are "marked for removal on November 18, 2026."
- **Docs don't say:** a default model ([Models][ag-models] states none).

## 2. Usage limits

### Codex

- **How measured:** "estimated local messages per five-hour period", per model. Plus column ([Codex pricing][codex-pricing]):

  | Model | Plus, per 5 hours |
  |---|---|
  | GPT-6.1 Sol | 15–160 |
  | GPT-6 Astra | 5–45 |
  | GPT-6.1 Terra | 35–285 |
  | GPT-6 Sol | 15–150 |
  | GPT-6 Luna | 350–3,000 |

  The page calls these "not fixed message limits" and points to the usage dashboard.
- **Windows and resets:** search-result snippet of the help article: "Depending on your plan, usage limits may apply over a five-hour window and a weekly window." It says Plus and standard Business use both windows, and that Pro 100/200/500 have no five-hour limit ([Using Codex with your ChatGPT plan][help-codex], via search snippet, article itself returned 403). To see remaining allowance and reset times: "In an active Codex CLI session, enter /status. Check Settings → Usage" (same snippet).
- **Cloud tasks cost more:** "Cloud tasks may use more allowance than local messages" (snippet of [the same article][help-codex]).
- **At the limit:** "ChatGPT Plus and Pro users who reach their usage limit can purchase additional credits" ([Codex pricing][codex-pricing]). "Credits let you use Codex beyond the usage included in your plan" ([ChatGPT's Codex pricing page][codex-pricing-cg]). Mid-task: "the agent will be able to continue working on that turn, subject to fair use limits." Also: "All users may also run extra local chats using an API key, with usage charged at" the API rate (the fetch tool's quote was cut off there). "OpenAI Support does not reset ChatGPT or Codex usage limits" (snippet of [the help article][help-codex]).
- **Docs don't say:** the weekly cap in any unit (the page says only "Weekly limits may also apply"); whether Codex falls back to a smaller model at the limit; the credit price per message. Searched: "weekly limit", "fall back", "credit cost per message" on the pages above. The credit rate card ([help.openai.com 20001106][rate-card]) is for Business and Enterprise and could not be read (403).
- **Faster mode:** T3 shows a `serviceTier` option with `default` and `priority` (§6). **Docs don't say** what priority costs: the pricing pages fetched don't mention fast mode.

### Antigravity

- **How measured:** by the agent's work, not by message or line count: limits "correlate with the amount of work done by the agent," so complex tasks use more. They are "primarily determined by available capacity and exist to prevent abuse" and "are subject to modification" ([Plans][ag-plans]).
- **Pro:** "A high, generous quota, refreshed every five hours until the weekly limit is reached," plus "A higher weekly rate limit." Free users: "A meaningful quota, refreshed weekly." Ultra: "The highest, most generous quota, refreshed every five hours" ([Plans][ag-plans]).
- **Pools:** since May 19, 2026 Gemini Flash and Gemini Pro "now share one pool, which is 'drawn down according to API pricing.'" "Non-Gemini models stay on a separate, fixed rate limit because of capacity constraints" ([Changes to Antigravity plans][ag-changes]). The model selector shows two pools, "Gemini Models" and "Claude and GPT models", each with "Weekly Limit Remaining" and "Five Hour Limit Remaining" ([Models][ag-models]).
- **At the limit:** "Pro and Ultra users can use purchased AI credits (or any one-time promotional credits) for additional overage usage above the baseline quota"; "AI credits are consumed at standard Gemini Enterprise consumption pricing." A setting, AI Credit Overages, is **Never** ("wait until the baseline quota refreshes") or **Always** ("use AI credits when the baseline quota is exhausted") ([Plans][ag-plans]). Since May 19, credits are "used solely as an overage mechanism" and no longer bundled in the base plan ([Changes to Antigravity plans][ag-changes]).
- **No figures:** Docs don't say how much work the Pro quota is, the weekly cap, or the Pro-to-Free ratio. Searched: "Pro quota", "weekly limit", "tokens" on [Plans][ag-plans], [Models][ag-models], [FAQ][ag-faq] (which says "Refer to the Plans documentation for more details"), and [the subscriptions page][gem-subs], which says only "Entry rate limits to agent model". Only the multiples are stated: Ultra is 5x or 20x Pro.
- **Reliability warning (user reports, not Google):** the search turned up many threads on Google's developer forum, from roughly March to May 2026, where AI Pro users report multi-day lockouts instead of the 5-hour reset (for example [a thread on a 7-day lock][forum-7day]). Google's response, per press coverage, was to triple Gemini limits and reset weekly quotas ([Android Authority][aa-limits]). I did not fetch the forum threads; this is from search-result summaries only. Whether it still happens after May 19 is unknown.

## 3. Does the command line share the chat allowance?

- **Codex: yes, in effect.** Plus covers "Codex on the web, in the CLI, in the IDE extension, and on iOS", and "Local messages and cloud chats share your plan's usage allowance" ([Codex pricing][codex-pricing]). The pricing page says in so many words that local and cloud share; it does not separately say that CLI and IDE are the same pool as the ChatGPT chat app. The help article's snippet says Codex and ChatGPT Work "share usage" ([help article][help-codex], search snippet). **Docs don't say** that plain ChatGPT chat (not Work or Codex) draws from this allowance; searched "chat", "ChatGPT app" in the snippets.
- **Antigravity: probably, not stated.** Plans lists the CLI as a baseline feature ("Access to all product features, such as scheduled tasks and the CLI") ([Plans][ag-plans]). The CLI "integrates with your subscription to monitor and manage your AI Premium credits and usage quotas" ([CLI credits][ag-cli-credits]). The CLI skills page says skills at `~/.gemini/config/skills` apply to "App, CLI, IDE" ([Skills][ag-skills]). **Docs don't say** whether the CLI, app and IDE draw from one quota or whether headless `agy -p` runs count the same. Searched: [Plans][ag-plans], [CLI credits][ag-cli-credits], [headless][ag-headless], [FAQ][ag-faq]. "Gemini CLI" appears only as a migration page link ([getting started][ag-start]).
- **Docs don't say** how T3 Code (which drives each tool through its own protocol layer) is treated by either company. T3 runs Codex and Antigravity as the subscriber's own logged-in account (Antigravity's settings file records `oauth-personal`), so the usage lands on the personal plan; whether either company limits third-party harnesses is not stated on any page I read.

## 4. What the agent can do by default

### Codex

- **Sandbox and approvals:** "Codex pairs an OS-enforced sandbox with an approval policy that decides when it must stop and ask you first." In version-controlled folders Codex recommends `Auto` ("workspace write with on-request approvals"); in non-version-controlled folders it recommends `read-only` and "may also start in read-only until you trust the working directory" ([Agent approvals and security][codex-security]).
- **Folders:** under `Auto` Codex can read files, edit and run commands "in the working directory without asking"; it asks to edit outside the workspace or run commands needing network. The workspace is "the current directory and temporary directories like `/tmp`." `<writable_root>/.git` is read-only, and `.agents`, `.codex`, `.aws` directories are read-only ([same page][codex-security]).
- **Network:** "network access turned off" by default; on in `workspace-write` only with `sandbox_workspace_write.network_access = true` ([same page][codex-security]).
- **Read-only run:** `codex --sandbox read-only --ask-for-approval on-request` ([same page][codex-security]).
- **Instruction files:** `AGENTS.md`. "Codex builds an instruction chain when it starts"; global file from the Codex home directory, then one file per directory from the project root toward the working directory; "Files closer to your current directory override earlier guidance because they appear later in the combined prompt"; cap `project_doc_max_bytes`, default 32 KiB ([AGENTS.md][codex-agents]). `CLAUDE.md` is not named, so it is not read by Codex (Docs don't say; searched "CLAUDE.md" on that page).
- **Skills:** folders named `SKILL.md` (needs `name` and `description`) in `.agents/skills` in the working directory and each parent up to the repository root, `$HOME/.agents/skills`, `/etc/codex/skills`, and built-in system skills. Run by naming the skill, `/skills` or `$`, or implicitly when the task matches the description ([Build skills][codex-skills]).

### Antigravity

- **Permission modes (app):** four presets, Request Review, Default ("Ask before sensitive operations"), Auto, Turbo. Default and Auto read and write project files without asking; "Workspace + temp dirs" are accessible; Turbo allows "Full filesystem" access. The terminal sandbox runs commands with "no network access" by default. Deny beats Ask beats Allow ([Permissions][ag-perms]). The CLI's default mode "prompts for diff review before file changes and checks shell commands against your `toolPermission` policy" (same page).
- **Headless (`agy -p`):** "There is no interactive prompt in headless mode, so tools that would normally ask for confirmation are handled by policy"; actions needing approval are "soft-denied" and the run exits 0. `--dangerously-skip-permissions` approves everything. `--sandbox` runs "with terminal sandbox restrictions enabled." **Docs don't say** of a dedicated read-only flag ([headless][ag-headless]; the page lists none). `agy models` lists model slugs; `--model` and `--effort` (low, medium, high) pick them.
- **Instruction files:** both `AGENTS.md` and `GEMINI.md` are read: workspace `<dir>/AGENTS.md` or `GEMINI.md`, `<dir>/.agents/...`, and parent folders up to the repository root; global `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md` and under `~/.gemini/config/`. Modular rules in `.agents/rules/*.md` take a `trigger` (`always_on`, `model_decision`, `glob`, `manual`; the CLI doesn't support `manual`). "Nested folders below the workspace folder aren't scanned" ([Rules][ag-rules]). `CLAUDE.md` is not mentioned.
- **Skills:** "Antigravity defaults to `.agents/skills`"; workspace `.agents/skills/<name>/` and each parent up to the repository root; global `~/.gemini/config/skills/<name>/`. A skill is a folder with `SKILL.md`, `description` required. The agent sees names and descriptions each turn and decides when to load one ([Skills][ag-skills]).

## 5. Code review specifically

- **Codex:** local `/review` in the CLI and IDE: "Codex's built-in `/review` command reviews changes in your Git checkout", against a base branch or uncommitted changes, with "a dedicated reviewer" that "reports findings without changing your working tree" ([Code review][codex-review]). On GitHub, mention `@codex review` in a PR comment; "Codex flags only P0 and P1 issues so review comments stay focused on high-priority risks"; automatic reviews can be switched on in Codex settings; the reviewer applies a "## Code Review Rules" section from the nearest `AGENTS.md` ([Review GitHub pull requests][codex-github]). The help-centre snippet says "auto-review safety checks are free and don't count toward your plan's usage limits" ([help article][help-codex], snippet); that is about safety checks on the agent's own actions, not PR reviews. **Docs don't say** whether a PR review spends plan allowance or credits, or which plans include GitHub review (both pages above are silent; searched "usage", "plans", "cost").
- **Antigravity:** the nearest feature is `/diff` in the CLI and a Review pane in the app, which show "the changes in your project's Git repository, including the agent's edits" ([Review changes][ag-review]). **Docs don't say** of a PR reviewer product, a review command, or a cost for reviewing. Antigravity's own skills page shows a `code-review` skill as the example of a skill ([Skills][ag-skills]), so review there is whatever skill or prompt we give it.

## 6. What T3 Code actually offers on this machine (Nov 12, 2026)

Read from the T3 provider event logs in `~/.t3/userdata/logs/provider/` (an `orchestrator_capabilities` reply captured in `events.3a49cab5-d583-44e5-9e94-f7b38e1d266b.log`, Nov 12, 00:22) and `~/.t3/userdata/settings.json`. Nothing in `~/.t3/userdata/providers/` was read except its folder listing and `antigravity-acp/settings.json`, which holds only `{"auth":{"type":"oauth-personal"}}`.

- **Codex** (provider instance id `codex`, driver `codex`, display name "Codex"). Models offered: `gpt-6.1-sol` (option `reasoningEffort`: low, medium, high, xhigh, max, ultra; default **low**), `gpt-6-astra` (same values; default medium), `gpt-6.1-terra` (label "GPT-6.1 Terra"; default low), `gpt-6-luna` (low to max, no ultra; default medium). Each also has `serviceTier`: `default` or `priority`. The reply says `omittedModels: 4`, so four more models exist that it did not list. **"GPT Sol" is `gpt-6.1-sol`.** The `reasoningEffort` and `serviceTier` options are T3's names for them.
- **Antigravity** (provider instance id `antigravity`, driver `antigravity`, display name "Antigravity"). Models offered: `gemini-4-argon` ("Gemini 4 Argon"), `gemini-3.8-flash` ("Gemini 3.8 Flash"), `gpt-oss-120b-medium` ("GPT-OSS 120B (Medium)"). Option `thinking_level`: low, medium, high (default **high** on the two Gemini models). Runtime modes listed: `approval-required`, `auto-accept-edits`, `full-access`. The Claude models (`claude-opus-5-5`, `claude-sonnet-5-5`) are in T3's `hiddenModels` for Antigravity in `settings.json`, so they do not show. Gemini 4 Carbon is not offered, consistent with Ultra-only.
- **Both** report `canRunChildTask: true` and `canRunCrossProviderChildTask: true`, no constraints.
- **Other providers** in the same reply: `claudeAgent` (our own), and `cursor`, `fx`, `grok`, `kiro`, `muse`, `opencode`, `pi` (cursor, fx, kiro and muse are marked "Provider instance is disabled"; the status of the rest was not read).
- **Usage counts seen in logs** (how often a model id appears, not a quality ranking): `gpt-6.1-sol` 132 `model` fields, `gemini-4-argon` 38, `gemini-3.8-flash` 9.
- **Docs don't say / unknown:** what runtime mode T3 launches a Codex or Antigravity delegate in for a read-only review. The captured reply shows `"runtimeMode":"full-access"` for the calling thread, but not what a delegate gets. T3's `delegate_task` description is not in the logs I looked at. The council skill says only "keep their work read-only" (the council skill), which is an instruction to the delegate, not a sandbox setting.

### How the council uses them

Both copies of the council skill (`tstack/skills/council/SKILL.md` and `~/.claude/skills/council/SKILL.md`) say: three delegates from three different providers at high reasoning effort, "the latest flagship model from each provider, for example Claude Opus, GPT Sol, and Gemini Pro", resolved through `orchestrator_capabilities` and started with `delegate_task`; read-only work; each gives a score out of 10 per round. Differences between the two: the `~/.claude` copy adds "delegates from other providers can read only the project folder and `~/.t3/userdata/attachments`, not your scratchpad or `~/.claude`, so put any file they need ... in one of those two." One mismatch to note: the skill's example says "Gemini Pro", but T3 offers `gemini-4-argon`, not a model called "Pro" (the Antigravity models page lists Gemini 3.1 Pro, not offered in T3).

## 7. What I'd read from this for roles (not a decision)

- **GPT Sol (`gpt-6.1-sol`) at `high`**: the council's second reviewer. Plus allows 15–160 Sol messages per 5 hours, which a handful of read-only reviews per milestone fits easily. It has a read-only sandbox flag and a documented review command.
- **Gemini 4 Argon at `high`**: the council's third reviewer, available on Pro. The amount you can use is not published, and forum reports of long lockouts mean a review request could simply be refused for days; the council should treat Gemini as non-blocking (the skill already allows "non-blocking" delegates).
- **Cheap and fast models** (`gpt-6-luna`: 350–3,000 per 5 hours; `gemini-3.8-flash`): fit bulk, low-stakes reads, such as summarising a diff or checking links. Neither source says how good they are.
- **Neither is the main builder**: the project's main agent is Claude; secondary providers cost allowance on accounts that are separate from the Anthropic subscription.

## Not verified

- **help.openai.com** (Codex plan article, GPT-6 Astra article, rate card) returned HTTP 403 to WebFetch and `curl` with a browser-like User-Agent; its content here is from search-result snippets only.
- **WebFetch summarises**, so quotes are as returned; a quote ending mid-sentence (the API-key line) is cut by the tool.
- **Forum posts and press** on Antigravity quota (Google developer forum, Android Authority) were seen only as search summaries and are not Google statements.
- **Plan prices** on `chatgpt.com/codex/pricing` showed "/ month" with no amount in the fetched copy; $20 is from `learn.chatgpt.com`.
- **Whether `agy` or the Codex CLI is installed on this machine** was not checked; T3 Code runs both through its own drivers.
- **Whether prices include tax or differ by country** (US-only search).

[codex-pricing]: https://learn.chatgpt.com/docs/pricing
[codex-pricing-cg]: https://chatgpt.com/codex/pricing/
[help-codex]: https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan
[rate-card]: https://help.openai.com/en/articles/20001106-codex-rate-card
[codex-security]: https://learn.chatgpt.com/docs/agent-approvals-security
[codex-agents]: https://learn.chatgpt.com/docs/agent-configuration/agents-md
[codex-skills]: https://learn.chatgpt.com/docs/build-skills
[codex-review]: https://learn.chatgpt.com/docs/code-review
[codex-github]: https://learn.chatgpt.com/docs/third-party/github
[gem-subs]: https://gemini.google/subscriptions/
[ag-plans]: https://antigravity.google/docs/plans/
[ag-changes]: https://antigravity.google/blog/changes-to-antigravity-plans/
[ag-models]: https://antigravity.google/docs/models
[ag-faq]: https://antigravity.google/docs/faq/
[ag-start]: https://antigravity.google/docs/getting-started
[ag-cli-credits]: https://antigravity.google/docs/cli/credits/
[ag-perms]: https://antigravity.google/docs/permissions/
[ag-headless]: https://antigravity.google/docs/cli/headless/
[ag-rules]: https://antigravity.google/docs/rules/
[ag-skills]: https://antigravity.google/docs/skills/
[ag-review]: https://antigravity.google/docs/review-changes/
[forum-7day]: https://discuss.ai.google.dev/t/google-ai-pro-baseline-quota-refresh-showing-7-days-lock-instead-of-advertised-5-hour-reset-in-antigravity/145183
[aa-limits]: https://androidauthority.com/gemini-antigravity-limits-increased-3670209
