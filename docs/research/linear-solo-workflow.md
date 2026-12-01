# Linear for one developer and three agent providers: a working system for team LCB

Checked on Nov 29 and 30, 2026 (Chicago time), for Ronny's request in T3: "a flood of issues, left over tags from github… no projects, agents from all three providers are filing issues without much thought… we need to nail down an actual system to use linear for all it offers." Sources, in trust order:

1. The live Local Cardboard workspace, read through the Linear MCP with read-only tools only: `whoami`, `get_workspace`, `list_teams`, `list_users`, `list_issue_statuses`, `list_issue_labels`, `list_issues`, `get_issue`, `list_projects`, `list_initiatives`, `list_cycles`, `list_custom_views`, `list_templates`, `list_agent_skills`, `list_release_pipelines`, `list_diffs`, `get_triage_responsibility` and `search_documentation`.
2. This repo's files, and `gh` used read-only (`gh pr list`, `gh pr view`, `gh issue list`, `gh issue view`, `gh label list`).
3. Linear's own pages: linear.app/docs, /method, /pricing, /developers, /changelog and /now. Each was read as raw HTML with `curl` and turned to text, so the quotes below are Linear's own words. **No WebFetch summary was used.**
4. The shared memory (Mem0 `search_memories`), for what Ronny has already told agents.

No blogs, forums or Reddit were used.

**Nothing in Linear was changed.** Every setting, label, project and view below is a proposal for Ronny. The workspace is on the Business plan because Ronny says so: the API does not report the plan tier (`get_workspace`, `whoami`). Everything marked _synthesis_ is my design reasoning, not a Linear fact. Anything I could not check is marked **not established**.

**Adopted design (Nov 30, 2026).** Ronny settled the system in [decision 150](../adr/0150-linear-solo-agent-workflow.md), and the agents' steps are in [docs/agents/linear.md](../agents/linear.md). The decision follows this proposal except where Ronny changed the draft:

- Cycles stay off for now. `Todo` is the queue agents work from (4.8).
- There is no Source label group. An agent writes `Filed by: Claude`, `Filed by: Codex` or `Filed by: Antigravity` on the issue's `Found while:` line (4.6, 5.3).
- `Visibility` says only whether a player sees the change. An agent starts work without asking only on a `Todo` issue with no `needs-decision` label. The new descriptions are "UI, copy, search results, or design visible to players" for `player-visible` and "No player-visible change: internal code, data, tests, or tooling" for `backend` (4.6).
- Agents always file with no priority, and Ronny sets every priority when accepting an issue from Triage (5.2, 5.6).
- Zero bugs is soft. A High or Urgent bug never waits in Backlog and carries an SLA, Urgent 24 h and High 1 week. A Low or Medium bug may sit in Backlog or a project (4.4).
- Weekly project-update reminders stay off (4.7, 7).
- The Hygiene view drops its project test. It shows open issues missing `Type`, `Area`, or `Visibility`, or missing priority outside Triage (4.9).
- Section 8's other questions go as proposed. The M plans return as projects, the Tulsa pilot initiative is on, auto-close waits about 3 months, a PR opened ready for review moves its issue to In Review, and LCB-209 is retired instead of kept as a log.

## Summary for Ronny

- **What is there today.** One team (LCB) holds 262 issues, LCB-1 to LCB-262, none missing and none archived. There are 0 projects, 0 initiatives, 0 cycles, 0 custom views, 0 templates and 0 agent skills, and Triage is off. Of the 262 issues, 66 are open (64 Backlog, 2 In Progress) and 196 are closed. No issue has an assignee, a project, a cycle or an estimate. 213 have no priority. (Section 1.)
- **The flood was mostly agents filing work and finishing it.** 179 issues (LCB-48 to LCB-226) were created on Nov 27, the day after the move to Linear, and 129 of them are already Done. Since Nov 28, 36 more were filed, and none of those 36 has a label. Who filed them can't be told (next point). Today 34 of the 66 open issues have no label at all.
- **GitHub left little behind, and all of it is on closed issues.** The leftovers are `documentation` (3), `question` (2), `enhancement` (2) and the importer's `Migrated` (34), and no open issue carries any of them. Your own GitHub labels came over as Linear label groups and are worth keeping: **Area** (6 labels), **Visibility** (`player-visible` / `backend`), `needs-decision` and `search-parity`. Two of their descriptions are stale: one names Foreman, and one says "LOC-24 to LOC-38". That matters because Triage Intelligence reads label descriptions.
- **You can't tell who filed what.** All three providers sign in to Linear as you, so the creator on 258 issues is "Ronny Huddleston". That also subscribes you to every one of them.
- **The GitHub link works, but agents rarely trigger it.** Merging PR #812 ("fix LCB-262") moved LCB-262 to Done by itself. But only 2 of the last 30 merged PRs used a magic word. PR #816 named LCB-247 and LCB-248 without one, and both are still in Backlog.
- **The system in one paragraph (synthesis).**
  - Keep one team.
  - Agents file into **Triage**, using one template and four single-choice labels: Type, Area, Visibility and Source.
  - You sweep Triage for about five minutes a day, and nothing leaves it without a priority.
  - **Projects** hold everything worth keeping: your M4–M18 milestone plans, plus a few short tooling projects. An issue that is in no project and goes untouched gets **auto-closed**.
  - Every PR carries `Fixes LCB-n` or `Refs LCB-n`, so GitHub moves the issue for you.
  - One weekly review, run on **1-week cycles**, chooses the next week's work.
- **Business features worth using.**
  - **Triage Intelligence**, for duplicates: 12 issues are already Duplicate.
  - **Required priority** when an issue leaves Triage.
  - **Insights**, for triage time and lead time.
  - Later, if wanted: Triage rules, SLAs for bugs, and team project statuses.
- **Skip for now.** Asks, Customer Requests, Releases, sub-teams, private teams, estimates and Loops, which cost AI credits. Nothing here needs Enterprise: Dashboards, sub-initiatives, SAML and the audit log are Enterprise-only.
- **Your decisions** are listed in section 8. The main ones:
  - whether to bring the M plans back as projects
  - whether to use cycles
  - a Source label now, or a separate Linear identity per agent provider
  - the auto-close period
  - whether an open PR should move its issue to In Review
- **The biggest gap.** I don't know whether an issue an agent creates through the MCP lands in Triage once Triage is on. The Triage docs suggest it won't, because the agent acts as you and you are a team member. So the protocol passes `state: "Triage"` explicitly. That was not tested, because testing it means writing to Linear. (Section 10.)

## 1. The workspace today

### 1.1 Shape

| Item                                                                                    | Today                                                                                                                                                        | Source                                                                                                                                   |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace                                                                               | "Local Cardboard", `linear.app/local-cardboard`; Ronny is admin                                                                                              | `whoami`, `get_workspace`                                                                                                                |
| Members                                                                                 | 2: Ronny, and the built-in "Linear" agent                                                                                                                    | `list_users`                                                                                                                             |
| Teams                                                                                   | 1: key **LCB**, "Local Cardboard", public, no parent, created Nov 26, 2026, 4:38 PM CT                                                                       | `list_teams`                                                                                                                             |
| Old key                                                                                 | Issues used to be `LOC-n`, and descriptions still link `LOC-n` URLs. `get_issue LOC-24` returns LCB-24, so old IDs still work                                | `get_issue LOC-24`                                                                                                                       |
| Statuses                                                                                | Backlog (backlog), Todo (unstarted), In Progress and In Review (started), Done (completed), Canceled (canceled), Duplicate (duplicate). **No Triage status** | `list_issue_statuses team=LCB` (7)                                                                                                       |
| Triage                                                                                  | `triageEnabled: false`; `list_issues state=triage` returns 0                                                                                                 | `get_triage_responsibility LCB`                                                                                                          |
| Projects, initiatives, cycles, custom views, templates, agent skills, release pipelines | 0 of each                                                                                                                                                    | `list_projects`, `list_initiatives`, `list_cycles`, `list_custom_views`, `list_templates`, `list_agent_skills`, `list_release_pipelines` |
| Reviews (Diffs)                                                                         | Lists PRs #807–#816, so the GitHub integration's code review is connected                                                                                    | `list_diffs`                                                                                                                             |

### 1.2 Issues

All counts come from `list_issues team=LCB includeArchived=true`: two pages, 262 issues.

| Count by                                     | Result                                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Status                                       | Done 164, Backlog 64, Canceled 20, Duplicate 12, In Progress 2 (LCB-168, LCB-209)            |
| Priority (all issues)                        | None 213, Low 40, Medium 7, High 2                                                           |
| Priority (66 open)                           | None 36, Low 22, Medium 7, High 1 (LCB-248)                                                  |
| Assignee, delegate, project, cycle, estimate | None on any issue                                                                            |
| Sub-issues                                   | 1: LCB-11 under LCB-10                                                                       |
| Creator                                      | "Ronny Huddleston" on 258. None on LCB-1 to LCB-4, Linear's onboarding issues (all Canceled) |
| Labels on open issues                        | 34 of 66 have none: no Area and no Visibility                                                |

**Created per day (Chicago time).** Days before Nov 26 show GitHub's original dates for the 34 imported issues (LCB-5 to LCB-38):

| Day             | Issues  | What they are                                                                        |
| --------------- | ------- | ------------------------------------------------------------------------------------ |
| Oct 27 – Nov 24 | 34      | Imported from GitHub (all labelled `Migrated`): 24 Done, 10 Canceled                 |
| Nov 26          | 13      | LCB-1 to LCB-4 (onboarding) and LCB-39 to LCB-47                                     |
| **Nov 27**      | **179** | LCB-48 to LCB-226. Now Done 129, Backlog 31, Duplicate 12, Canceled 5, In Progress 2 |
| Nov 28          | 11      | None labelled                                                                        |
| Nov 29          | 25      | None labelled                                                                        |

The milestone plans came over as issues and were closed. LCB-5 to LCB-10 are "M4: Stock", "M5: First screens", "M6: Server and deploy", "M7: Launch prep", "M9: Dated events" and "M18: Home screen", with LCB-11 "Autocomplete and the status panel" under M18. All seven were closed as not planned on GitHub at 04:25 UTC on Nov 27 and went to Canceled in Linear a few seconds later (`list_issues`, `canceledAt`). Each still has a full plan with **Covers / Not covered / Waits on / To grill** sections (`get_issue LCB-5`, `LCB-6`, `LCB-8`). That is exactly what a Linear project description holds. **Why they were closed is not established.** It may simply have been the move to Linear.

**Duplicates and logs.**

- LCB-75, 76 and 77 duplicate LCB-72 to 74.
- The other nine duplicates (LCB-130, 136, 144, 173, 199, 204, 205, 206, 207) are all "a step ran over 10 minutes" reports. LCB-113, 115, 117 and 176 are more of the same.
- LCB-209, "Slow steps log", is In Progress and describes itself as "a log, not a fix ticket. Do not treat comments here as work to do" (`get_issue LCB-209`). It also says each slow step is posted to Foreman, which Mem0 says is retired.

### 1.3 Labels

17 labels and 2 label groups (19 entries from `list_issue_labels team=LCB includeGroups=true`). Usage counts are over all 262 issues; the open counts are over the 66 open ones.

| Label               | Level / group              | Issues (open)         | Where it came from                                                     | Proposal (section 4.6)                                                               |
| ------------------- | -------------------------- | --------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Bug                 | workspace                  | 2 (0): LCB-19, LCB-21 | Linear default                                                         | Move into a new **Type** group                                                       |
| Feature             | workspace                  | 0                     | Linear default                                                         | Move into **Type**                                                                   |
| Improvement         | workspace                  | 0                     | Linear default                                                         | Move into **Type**                                                                   |
| area: tooling/tests | team, group **Area**       | 98 (11)               | GitHub                                                                 | Keep; rename to `tooling`                                                            |
| area: search        | Area                       | 67 (11)               | GitHub                                                                 | Keep; rename to `search`                                                             |
| area: docs          | Area                       | 19 (0)                | GitHub                                                                 | Keep; rename to `docs`                                                               |
| area: stock         | Area                       | 8 (1)                 | GitHub                                                                 | Keep; rename to `stock`                                                              |
| area: design        | Area                       | 8 (6)                 | GitHub                                                                 | Keep; rename to `design`                                                             |
| area: shops         | Area                       | 5 (3)                 | GitHub. Description: "Shop records, import, hours, events, or listing" | Keep; rename to `shops`; keep "listing", GLOSSARY.md's word for a shop (**Listed**)  |
| player-visible      | team, group **Visibility** | 47 (11)               | GitHub. "UI, copy, search results, or design; needs Ronny's yes"       | Keep                                                                                 |
| backend             | Visibility                 | 157 (21)              | GitHub. "No player-visible change; Foreman can start without asking"   | Keep; fix the description: Foreman is retired (Mem0)                                 |
| needs-decision      | team, flat                 | 11 (6)                | GitHub. "Ronny has to choose something before work can start"          | Keep                                                                                 |
| search-parity       | team, flat                 | 30 (2)                | GitHub. "Scryfall search parity issue (LOC-24 to LOC-38)"              | Keep; fix the stale description                                                      |
| Migrated            | team, flat                 | 34 (0)                | Added by Linear's importer                                             | Archive (it stays on old issues)                                                     |
| documentation       | team, flat                 | 3 (0): LCB-14, 16, 22 | GitHub default label                                                   | Merge into `docs`                                                                    |
| enhancement         | team, flat                 | 2 (0): LCB-15, 20     | GitHub default label                                                   | Merge into Improvement                                                               |
| question            | team, flat                 | 2 (0): LCB-17, 18     | GitHub default label                                                   | Archive                                                                              |

`gh label list` shows that GitHub holds the same project labels, alongside GitHub's defaults and Dependabot's `dependencies` and `javascript`. Linear's import guide says GitHub labels arrive as team labels ("Labels → Labels (team-level)") and that the importer adds "Migrated" ([GitHub to Linear][gh-import], mapping table). No file in this repo names a Linear label: `rg` for the label names finds only unrelated text. So renaming the labels breaks no doc.

### 1.4 The GitHub link

- **PR automation is live.** `get_issue LCB-262` (`stateHistory`) shows LCB-262 going from Backlog to In Progress at 04:32:10 UTC on Nov 30. PR #812 was opened at 04:32:06, and its body says "Goal: fix LCB-262". The issue went to Done at 04:46:44, when the PR merged. That matches Linear's default: linked issues move to "In Progress" when the PR opens and to "Done" when it merges ([GitHub][github], "Workflow automation: Issue status updates"). `list_diffs` lists PRs #807–#816.
- **Importer sync was used once to close the GitHub copies.** GitHub #638 was closed at 14:01:08 UTC on Nov 27, by `lcb-claude`, with "Moved to Linear: [LOC-24]… Closing per the Linear migration (LOC-45)". LCB-24 went to Done at 14:01:10. GitHub now has 0 open issues (`gh issue list --state open`), and its newest issue is #665 from Nov 25. Linear's guide says "The GitHub Issues Importer will sync imported issues bidirectionally" and calls two-way sync "a temporary transition tool rather than a permanent solution" ([GitHub to Linear][gh-import], "Syncing issues", "Transition Tool"). **Whether that sync is still switched on is not established.**
- **Agents rarely link PRs.** Of the last 30 merged PRs (`gh pr list --state merged --limit 30`), only #812 and #785 carry a magic word with an issue ID, and 16 name no issue at all. PR #816's body names LCB-247 and LCB-248 without a magic word (`gh pr view 816`, line 8). Both are still in Backlog, and LCB-248's only attachment is PR #808 (`get_issue LCB-248`). Linear links a PR from the branch name, from an issue ID in the PR **title**, or from a magic word plus ID in the title or description; "Magic words in PR comments won't create links" ([GitHub][github], "Link through pull requests"). So a bare ID in a PR body does nothing, and #816 is the proof.
- **No PR assigns anyone.** "If the issue is unassigned when linking takes place, you will be added as the assignee" ([GitHub][github]). The PR author here is the `lcb-claude[bot]` GitHub App, not a Linear member, which fits every issue still having no assignee. _Synthesis; not tested._

### 1.5 How agents file today

From `get_issue` on LCB-45, 129, 209, 213, 236, 246, 248 and 252:

- **The good part.** Many issues already follow the Linear MCP's own advice: a short readable part, then a collapsible `>>> Agent notes` block holding evidence, file paths and related issues or PRs. LCB-129 uses "What is wrong / Evidence" headings.
- **The weak parts.**
  - Some issues are a title and one line with no "done when" (for example LCB-113 and LCB-259).
  - Some are bundles of many separate problems. LCB-252 lists one bypass form after another, each a fix of its own.
  - Logs and status reports get filed as issues: LCB-209 and the 13 "slow step" reports.
  - Since Nov 28, no new issue has a label.
- **The MCP's own instructions** (served to every client since Nov 5, 2026 per the [changelog][changelog]) ask clients to:
  - check `list_issues` before creating, to avoid duplicates
  - always pass a team
  - use `addLabels` and `removeLabels`, because `labels` replaces the whole set
  - put "extensive agent-specific detail… in a collapsible 'Agent notes' section at the end of the description… opens with +++ followed by its title, and closes with +++ on its own line"

  These instructions are quoted from this session's Linear MCP server instructions. The `save_issue` schema accepts both `>>>` and `+++`.

### 1.6 What the repo and memory already say

- `AGENTS.md:64`: "File side findings as Linear issues in team LCB… never as GitHub issues. Do not fix side findings in the same thread. If a thread has no Linear tools, list each finding in the finish report for Foreman to file". Foreman is retired (Mem0).
- `docs/agents/memory.md:33-34`: when an approach is ruled out, the agent comments on the Linear issue with `Ruled out:`, saying what was tried, what showed it failed, and the date. With no issue, the comment goes on the PR.
- `docs/architecture.md:5`: "Linear team LCB tracks what comes next, in place of GitHub Issues and milestones." `docs/architecture.md:8` sets the next review "Before M4 (stock) starts".
- `src/tools/host-check.ts:355,435,866-878` checks that each of the three providers has a Linear MCP server: `linear-server` for Claude, `linear` for Codex and in Antigravity's server list.
- **Missing:** a `docs/agents/linear.md`, and any skill that mentions Linear.
- **Mem0:**
  - side findings go to Linear LCB and are never fixed in the same thread
  - only a player-facing bug, a failed gate, a check that passes while broken, or a wrong shipped doc blocks work; everything else is a follow-up
  - Foreman is retired
  - Codex sees two sets of Linear tools (LCB-246)

## 2. What the Business plan gives

From [pricing][pricing], unless another source is named.

| Feature                                                                                                                                         | Plan                                                                                                                        | Use it here? (synthesis)                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Issues, projects, milestones, cycles, initiatives, views, templates, recurring issues, import, Triage, MCP, Agent platform, Linear Agent, Pulse | All plans                                                                                                                   | Yes: these are the core of the system     |
| Unlimited teams, private teams, guests, team owners                                                                                             | Business                                                                                                                    | No: one team is enough (4.3)              |
| **Triage Intelligence**: suggested labels, projects and assignees, plus duplicate and related issues                                            | Business, Enterprise ([Triage Intelligence][ti]). Linear's Sep 2025 post called it "a technology preview" ([blog][ti-blog]) | **Yes**: duplicates are already a problem |
| **Triage rules**: on entry to Triage, set team, status, assignee, label, project or priority                                                    | Business, Enterprise ([Triage][triage], "Triage rules")                                                                     | Later, once patterns repeat               |
| **Required priority before leaving Triage**                                                                                                     | Team Settings > Triage ([Triage][triage], FAQ). Plan not stated                                                             | **Yes**                                   |
| Triage responsibility (a rota)                                                                                                                  | Business, Enterprise                                                                                                        | No: one person                            |
| **Insights**: issue count, effort, cycle time, lead time, triage time, issue age                                                                | Business, Enterprise ([Insights][insights])                                                                                 | Yes, in the weekly review                 |
| Issue SLAs (defaults: Urgent 24 h, High 1 week)                                                                                                 | Business, Enterprise ([issue properties][props], "SLAs")                                                                    | Optional, for bugs (4.4)                  |
| Team project labels, team project statuses                                                                                                      | Business ([project labels][project-labels], [project status][project-status])                                               | No: the defaults are enough               |
| Code Intelligence, guided reviews (Guides)                                                                                                      | Business; Guides on Basic and up ([Reviews][diffs])                                                                         | Optional; outside this design             |
| Linear Asks (Slack and email intake)                                                                                                            | Business; web forms are Enterprise ([Asks][asks])                                                                           | No: there is no Slack or email intake     |
| Releases (CI/CD pipelines, 15 on Business)                                                                                                      | Business ([Releases][releases])                                                                                             | Not until M6 deploys exist                |
| Sub-teams (1 level)                                                                                                                             | Business; 5 levels on Enterprise ([sub-teams][sub-teams])                                                                   | No                                        |
| 2× API rate limits                                                                                                                              | Business                                                                                                                    | Helps agents                              |
| Customer Requests                                                                                                                               | All plans ([Customer Requests][customer-requests])                                                                          | Not until shops or players send requests  |
| Loops, cloud coding agent                                                                                                                       | All plans, **paid by AI credits**; a triage loop run "typically" costs $0.07–$0.20 ([Loops][loops], [AI credits][credits])  | Not now                                   |

**Enterprise only:** Dashboards ([Dashboards][dashboards]), sub-initiatives ([sub-initiatives][sub-init]), saved initiative views ([custom views][views]), Asks web forms, multiple Slack workspaces, SAML and SCIM, audit log, IP restrictions, and sub-teams more than 1 level deep ([pricing][pricing]). None is needed.

**Billing facts:**

- "Agents are not counted as billable seats in Linear" ([Agents in Linear][agents], FAQ).
- Cancelling paid plans with more than 250 issues blocks creating new ones ([billing][billing]). This workspace has 262, so dropping to Free would stop issue creation.

## 3. What the Linear Method says to a small team

Linear's Method pages are written for teams. **No Method page addresses one developer working alone (not established)**, and nothing I read addresses one developer with AI agents filing issues. The parts that carry over:

- **"Simple first, then powerful"**, **"Say no to busy work"** and **"Don't invent terms"** ([Method intro][m-intro]).
- **"Keep a manageable backlog… Important ones will resurface, low priority ones will never get fixed"** ([Method intro][m-intro]). This is the case for auto-close.
- **"If it's not a task, then it doesn't belong in the issue tracker"**, plus short titles and optional descriptions: "frame it as an ask or describe the problem" ([write issues][m-issues]). This is the case for keeping logs and slow-step reports out of issues.
- **"Scope issues to be as small as possible"**, "Mix feature and quality work" and "Decide and move on" ([Method intro][m-intro]).
- **"Work in n-week cycles… 2-week cycles are the most common… let unfinished items move to the next cycle automatically"** ([Method intro][m-intro]).
- **"Design projects so that they can be completed in 1–3 weeks with a team of 1–3 people"** ([scope projects][m-scope]).
- On initiatives: "Whether you're part of a three-person startup or one thousand employee company" ([product direction][m-direction]).
- How Linear runs its own projects: "If multiple people work on it, and it takes over two weeks, that's a project. If a single person works on something for two weeks, that's probably not quite a project yet". Milestones define what "done" means, and projects get weekly updates ([how we run projects][run-projects]).
- Linear's own bugs: they cleared about 175 bugs, then "eliminated the option of sending bugs to the backlog": a bug is either fixed or declined, with a 48-hour target for high priority and 7 days for the rest ([zero-bugs policy][zero-bugs]).

**What changes for one developer with agents (synthesis).**

- Agents do most of the building, so the work is wider than one person's. That makes 1–3 week projects with milestones the right size, even though there is "a single person".
- The scarce resource is Ronny's attention, not build time. So the system's job is to keep the queue that needs Ronny short: Triage, `needs-decision` and `player-visible`, and to let agents take `backend` work without asking. That matches the meaning the Visibility labels already have.
- The flood comes from agents finding things while working on something else. So the filter has to sit at the door (Triage plus a bar for what deserves an issue), not in an occasional cleanup.

## 4. The system (synthesis, built on the facts above)

### 4.1 On one page

```
Initiative "Tulsa pilot" (optional)
  └─ Projects (M4 Stock, M5 First screens, M6 Server and deploy, M7 Launch prep, …,
     plus short tooling projects such as "Shell guard enforcement (W4)")
       └─ Milestones (what "done" means, in steps)
            └─ Issues (one task each; sub-issues only when one finding really splits)

Door:  agent or Ronny files → Triage → Ronny accepts (with priority and project) or declines
Flow:  Backlog → Todo (this week) → In Progress (an agent picked it up) → In Review (PR open) → Done (merged)
Decay: auto-close takes untouched issues in no project and no active cycle; auto-archive tidies closed ones
Labels: Type · Area · Visibility · Source (one of each) + needs-decision · search-parity
Rhythm: 5 minutes a day on Triage; 20–30 minutes a week on review and planning (1-week cycles)
```

### 4.2 Use, later, skip

| Use now                                                                                                                                                                                                                                                                                                                             | Later, if a need appears                                                                                                                                                                                                                                                        | Skip                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| One team; Triage with required priority; Triage Intelligence (suggestions shown, not auto-applied); projects with milestones and weekly updates; label groups; one issue template; 6–8 custom views as favourites; auto-close and auto-archive; GitHub PR automation with magic words; Insights in the weekly review; 1-week cycles | One initiative; Triage rules; SLAs on bugs; recurring issues (for example a monthly label review); Linear Documents for logs; a Linear identity per agent provider (4.6); a Linear Agent skill for triage; Releases once M6 deploys; Customer Requests once shops send requests | Asks, sub-teams, private teams, guests, estimates, Loops, Dashboards (Enterprise), two-way GitHub Issues sync |

### 4.3 Team: keep one

"If you are unsure of how to structure your teams, keeping everyone on one team is the simplest approach" ([teams][teams]). Statuses, cycles, templates, Triage and automations are all set per team ([teams][teams]), so a second team would mean a second copy of each. Areas of the product belong in the Area labels, not in teams. A team per agent provider is not needed either: the Source label (4.6) answers "who filed this?".

### 4.4 Statuses and priority

**Statuses.** Keep the seven that exist and turn Triage on, which adds the Triage status. Linear's default is "Backlog > Todo > In Progress > Done > Canceled" plus a reserved Duplicate ([issue properties][props], "Issue status"). LCB already adds In Review. Linear's own team also uses Icebox, Ready to Merge, Could not reproduce and Won't Fix ([issue properties][props]). None of those is needed here: auto-close covers what an Icebox would hold, and a Canceled issue with a comment covers "won't fix". The meanings:

| Status      | Means here (synthesis)                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------ |
| Triage      | Filed, not yet seen by Ronny                                                                     |
| Backlog     | Accepted, worth doing, not this week. Auto-close takes it if it sits untouched outside a project |
| Todo        | Chosen for this week (this cycle). An agent may start it                                         |
| In Progress | An agent or Ronny is working on it now                                                           |
| In Review   | Its PR is open, waiting for CI or for Ronny                                                      |
| Done        | Merged, or finished                                                                              |
| Canceled    | Declined, or overtaken by events; the comment says why                                           |
| Duplicate   | Merged into another issue                                                                        |

The default status stays the first Backlog status ([issue properties][props]). Accepting from Triage moves an issue to the team's default status ([Triage][triage]).

**Priority.** Linear has five fixed levels (none, low, medium, high, urgent) and no custom ones ([issue properties][props], "Priority"). The meanings below are synthesis: High follows Mem0's list of what blocks work, and the zero-bugs rule follows [Linear's policy][zero-bugs].

| Priority | Means here                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------- |
| Urgent   | The live site is broken for players. Can't happen before M6                                                |
| High     | Something a player can see is broken, a gate fails, a check passes while broken, or a shipped doc is wrong |
| Medium   | Needed for the current milestone of an active project                                                      |
| Low      | Worth doing; nothing waits on it                                                                           |
| None     | Only in Triage; nothing leaves Triage without a priority                                                   |

**Bugs, the zero-bugs way (optional).** A Type: Bug issue is fixed or declined, never parked. It can get an SLA (Business; High defaults to 1 week), but an issue carries an SLA or a due date, not both ([issue properties][props], "SLAs").

**Estimates: skip.** Unestimated issues count as 1 point ([issue properties][props], "Estimates"), so cycle charts still work by issue count.

### 4.5 Triage: the only door

**Settings** (Team Settings > Triage, and Settings > AI for Triage Intelligence):

1. Turn Triage on ([Triage][triage]).
2. Require a priority before an issue leaves Triage ([Triage][triage], FAQ).
3. Turn on Triage Intelligence. It needs an admin, under Settings > AI. Show suggestions for labels, projects and duplicates, and **don't auto-apply** them until they prove right. Suggestions can be shown, hidden or auto-applied per property, and "additional guidance" can correct persistent wrong suggestions ([Triage Intelligence][ti]). It reads label descriptions ([issue properties][props], "Label descriptions"), so fix the stale ones first (6.1). "Find Suggestions" runs it on Backlog issues too, which helps the 66-issue clean-up ([Triage Intelligence][ti]).
4. Don't use Triage responsibility, a rota for teams.

**How an issue gets into Triage.** Linear says: "New issues will default to Triage status if they are created through an integration (e.g. Slack, Sentry), created when inside of the Triage view, or if members outside of your specific team create the issue. Setting default templates in Team Settings > Templates can override the triage status" ([Triage][triage]). The agents use Ronny's sign-in and Ronny is a team member, so their issues would probably go to Backlog. **Whether an MCP client counts as "an integration" here is not established.** The protocol therefore tells agents to pass `state: "Triage"` on create (section 5). A default template for team members with status Triage would also send Ronny's own issues to Triage, which is fine for one person ([issue templates][templates], "Default templates"). **Whether the MCP's `save_issue` applies default templates is not established.**

**Working the queue:** G then T opens Triage. Press 1 to accept (with a comment if wanted), 2 to decline (Canceled), 3 or MM to mark a duplicate (attachments move to the canonical issue, and the new one goes to Canceled-type Duplicate), and H to snooze until a time or until new activity ([Triage][triage]). Triage issues don't appear in other views unless a view's status filter includes Triage ([Triage][triage], FAQ).

### 4.6 Labels: four groups and two flags

The design below is synthesis; the label mechanics are from [issue properties][props], "Issue labels".

| Group          | Level     | Type                    | Labels                                                         | Why                                                                                                                              |
| -------------- | --------- | ----------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Type**       | workspace | single-select           | Bug, Feature, Improvement (all three exist already)            | Linear's own defaults. Feeds the bug views and the zero-bugs rule. "Bug" should be a workspace label ([issue properties][props]) |
| **Area**       | team      | single-select (already) | search, stock, shops, design, docs, tooling, **imports** (new) | Which part of the product. 7 open issues about imports and the HTTP client (LCB-230 to 240) have no Area today                   |
| **Visibility** | team      | single-select (already) | player-visible, backend                                        | Who must say yes before work starts. The meaning already exists                                                                  |
| **Source**     | team      | single-select (new)     | ronny, claude, codex, antigravity                              | Who filed it, because the creator is always Ronny (1.2)                                                                          |
| flag           | team      | —                       | needs-decision                                                 | Ronny must choose before work can start                                                                                          |
| flag           | team      | —                       | search-parity                                                  | A search answer differs from Scryfall's                                                                                          |

**What happens to each leftover:**

- `documentation` merges into `docs`.
- `enhancement` merges into Improvement.
- `question` and `Migrated` are **archived**, not deleted.

Archiving "keeps it on any issues where it's been applied, but stops people from using that label moving forward". Deleting "is not reversible (including by Linear support) and will remove it from issues" ([issue properties][props], "Archive labels", "Delete labels"). The MCP calls archiving "retire" (`retire_issue_label`: "The label stays visible on issues that already have it… Undo with restore_issue_label"). Merging is documented ("If you find duplicates, merge multiple labels into a single label"), but **whether a merge can be undone is not established**.

**How to build the groups.**

- Select the existing labels and choose "Create new group". A group made this way "will automatically be a multi-select group", so switch it to single-select under Group type ([issue properties][props], "Label groups").
- Labels can be moved between workspace and team level ([issue properties][props], "Manage labels").
- Since Oct 22, 2026 groups can be multi-select, and since Nov 12 label descriptions show on hover ([changelog][changelog]).
- Reserved names to avoid: assignee, cycle, effort, estimate, hours, priority, project, state, status ([issue properties][props]).

**Source label, or a Linear identity per provider?** The MCP accepts a bearer token or API key "to interact with the MCP server as an app user" ([MCP][mcp], FAQ "Can I authenticate with my own API keys or OAuth access tokens?"). Linear's agent platform gives an OAuth app its own actor with `actor=app` ([developers: agents][dev-agents]), and agents aren't billable seats ([Agents in Linear][agents]). With one app per provider, the creator would read "Claude", "Codex" or "Antigravity", and Ronny would stop being auto-subscribed to every issue an agent files ([Inbox][inbox]).

**Recommendation (synthesis): use the Source label now and treat app identities as a later step.** The app route needs a token stored for each of the three clients, and **how each client takes a bearer token for the Linear MCP is not established**. Any such token would be a secret: a 0600 file in `~/.config/localcardboard/`, never in the repo (SERVER.local.md, "Hosting and secrets").

### 4.7 Projects, milestones and one initiative

What Linear says:

- A project is a grouping with a clear outcome and one lead, and an issue belongs to only one project ([projects][projects]).
- The projects FAQ discourages never-ending projects. Its suggestions: no target date, time-boxed projects, or a custom "Maintenance" status ([projects][projects]).
- Milestones show percent complete, and a milestone can be turned into a project ([milestones][milestones]).
- Projects can block one another, end to start, on the timeline ([project dependencies][deps]). That fits the "Waits on" lines in the M plans.
- Weekly updates carry a health of On track, At risk or Off track, with reminders ([updates][updates]).
- "Issues will not auto-close while they belong to an active cycle or unfinished project" ([archive][archive]). **Putting an issue in a project is what keeps it.**

**Proposed projects.** Each is built from the open issues and your M plans, and the issue lists are proposals for your review.

| Project                                     | From                                                                  | Open issues to move in                                                                                                          | State to start in                                                                                                                                                                     |
| ------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M4: Stock**                               | LCB-5's plan (Covers / Not covered / Waits on / To grill)             | LCB-58 (Moxfield deck, needs-decision), 233, 234, 238                                                                           | Backlog: it waits on a shop agreeing to a route (`docs/architecture.md:8`)                                                                                                            |
| **M5: First screens**                       | LCB-6's plan                                                          | LCB-49, 50, 51, 95, 96, 97, 111. Maybe 213, 216 and 217 (shop schedule code with no caller yet), if the shop page will use them | Planned                                                                                                                                                                               |
| **M6: Server and deploy**                   | LCB-7's plan                                                          | LCB-201 (JIT in production) could also sit here                                                                                 | Backlog                                                                                                                                                                               |
| **M7: Launch prep**                         | LCB-8's plan (uptime and import alerts, a restore test, credits pass) | LCB-202 (no one is told when the nightly check fails)                                                                           | Backlog                                                                                                                                                                               |
| **M9: Dated events**                        | LCB-9's plan                                                          | none                                                                                                                            | Backlog                                                                                                                                                                               |
| **M18: Home screen**                        | LCB-10's plan; LCB-11 becomes a milestone or issue                    | none                                                                                                                            | Backlog                                                                                                                                                                               |
| **Search speed target**                     | LCB-66 asks for a written target                                      | LCB-66 (needs-decision), 201, 223, 224                                                                                          | Planned. Milestone 1: the target is written down; milestone 2: searches meet it                                                                                                       |
| **Shell guard enforcement (W4)**            | The guard work after #810 (decision 147)                              | LCB-244, 247, 248, 250, 252, 253, 254, 260, 261                                                                                 | In Progress. Milestones: "Read denies cover every secret" (244, 247, 248); "Guard installed for Codex and Antigravity" (250, 252, 253, 260, 261); "host:check checks the guard" (254) |
| **Bare `npm test` passes on a busy server** | Repeated timeouts under load                                          | LCB-210, 212, 229, 235, 249, 251                                                                                                | Planned; time-boxed to 1–2 weeks                                                                                                                                                      |

**Kept out of projects on purpose:**

- **Search parity** (LCB-159, 168, 208, 221; also 211) has no natural end. Leave it on the `search-parity` label, or run time-boxed rounds ("Search parity: December") if that helps ([projects][projects], FAQ).
- **Knip's production findings** (LCB-213 to 220) are eight tiny issues: too small for a project ([how we run projects][run-projects]). Make one parent issue, "Act on Knip's production findings", with these as sub-issues. Each sub-issue ends in a deletion, or in a move to the project that will call the code.
- **Agent host stragglers** (LCB-241, 243, 245, 246, 255, 256, 257, 258, 259) and **imports and HTTP client bugs** (LCB-230, 231, 232, 236, 237, 239, 240) stay in Backlog under Area tooling or imports. The import bugs are `backend` and small: good work for an agent's week (Todo) under the zero-bugs rule. The rest can wait for auto-close.

**Initiative (optional).** Turn initiatives on (Settings > Initiatives, all plans) and make one, **"Tulsa pilot"**, holding M4 to M7 ([initiatives][initiatives]). Its statuses are Proposed, Planned, Active, Completed and Canceled. Sub-initiatives are Enterprise ([sub-initiatives][sub-init]), so keep it to one level.

**Project statuses.** Keep the defaults; team project statuses are Business but aren't needed ([project status][project-status]).

### 4.8 Cycles or views

**Recommendation (synthesis): 1-week cycles, switched on after the clean-up (6.3).**

- A week matches the weekly review.
- Unfinished issues roll over by themselves.
- Issues in an active cycle are safe from auto-close.
- Insights and the cycle graph give a weekly picture.

Settings, from [cycles][cycles]:

- length of 1 week, with no cooldown (allowed range: 1–8 weeks, up to 15 upcoming cycles)
- "Auto-add active issues": Started issues, which includes In Review, and Completed issues with no cycle go into the current cycle. Work an agent starts mid-week is then counted.
- Capacity comes from the last three cycles.
- "Cycle success" counts a started issue as 25%.

**The lighter alternative:** no cycles, and Todo is "this week". It costs nothing to set up, but it loses rollover, the cycle graph and the auto-close protection for the week's work. Either choice works with the views below.

### 4.9 The cockpit: views to favourite

Custom views can belong to the workspace or a team, and can be favourited and subscribed to ([custom views][views]). Filter rules that matter here, from [Filters][filters]:

- AND/OR advanced filters exist.
- "To filter for no labels, you'll have to select all labels and then switch the operator to does not include".
- "To filter by milestones, you must filter by project first".
- Triage must be named in a status filter to show up ([Triage][triage]).

| View            | Filter (team LCB)                                                                                                  | Group / order                  | Used                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------ | -------------------------------------------- |
| **Triage**      | Built-in Triage view (G then T)                                                                                    | —                              | Daily                                        |
| **Needs Ronny** | Label is `needs-decision`, OR (Visibility is `player-visible` AND status is Todo or Backlog). Status is not closed | Group by project               | Daily                                        |
| **This week**   | Cycle is the current cycle (or status is Todo, In Progress or In Review, without cycles)                           | Group by status                | Daily                                        |
| **In flight**   | Status is In Progress or In Review                                                                                 | Order by updated, oldest first | Daily: anything idle for over a day is stuck |
| **Agent queue** | Status is Todo, Visibility is `backend`, label is not `needs-decision`                                             | Order by priority              | When starting agents                         |
| **Bugs**        | Type is Bug, status is not closed (Triage included)                                                                | Group by Visibility            | Weekly (zero-bugs)                           |
| **Hygiene**     | Status is not closed AND (project is empty OR no Area label OR no Type label)                                      | Order by created               | Weekly, until it stays empty                 |
| **Going stale** | Status is Backlog, project is empty, updated more than 60 days ago                                                 | Order by updated               | Weekly, before auto-close takes them         |

A view subscription can notify on issues entering a status ([notifications][notifications]). That is the alternative to being subscribed to every issue.

### 4.10 GitHub automation

What Linear supports:

- Status changes can be set for when a PR is drafted, opened, has a review requested, is ready for merge, and is merged. They are set per team, with branch-specific rules. "By default, we will move linked issues to 'In Progress' when PRs are open and 'Done' when PRs merge" ([GitHub][github], "Workflow automation: Issue status updates").
- "Ready for merge" needs GitHub to report a stable PR, and any failing check blocks it. Without branch protection, which `main` doesn't have (SERVER.local.md), a review request skips straight to "ready to merge" ([GitHub][github], "Branch protection rules").

**Proposal (synthesis):**

| Event                             | Move the issue to                                                                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent starts work                 | In Progress, set by the agent itself (5.5), as Linear's agent guide says: "move the issue to the first status in started when your agent begins work" ([agent best practices][dev-best]) |
| PR drafted                        | In Progress                                                                                                                                                                              |
| PR opened                         | **In Review**. This changes the default, so that In Review means "PR open, waiting"                                                                                                      |
| Review requested, ready for merge | No automation: no branch protection, so these would fire oddly                                                                                                                           |
| PR merged                         | Done (the default)                                                                                                                                                                       |

Other settings:

- **"Automatically link or create issues on merge": leave off.** On Business, Linear would use AI to write a new issue for every unlinked merged PR ([GitHub][github], "Automatically link or create issues"). That adds issues instead of fewer. The current state of this setting is **not established**. The evidence (16 unlinked PRs, and no issue created for them) suggests it is off.
- **Automatic PR cancellation: know it's there.** "When you directly cancel an issue, Linear closes open GitHub pull requests linked with the Closes or Contributes relationship. Marking an issue as duplicate has the same effect… Completing an issue and automated cancellations do not close pull requests" ([GitHub][github]). Cancelling or de-duplicating an issue that has an open PR closes that PR. Auto-close does not.
- **Autolink:** "If you change your Linear team name/ID, you may need to reconfigure the Autolink settings" ([GitHub][github], "Enable Autolink"). The key changed from LOC to LCB. **Whether GitHub's autolink is set up, and for which prefix, is not established**: the GitHub App has no Administration permission.
- **Importer two-way sync:** turn it off once you're sure nothing needs it. Linear calls it temporary (1.4). GitHub Issues hold nothing open, and `AGENTS.md:64` forbids filing there. **Where that switch lives, and whether it is still on, is not established.**

### 4.11 Auto-close and auto-archive

From [archive][archive]:

- **Auto-close** (Team settings > Automations) closes "issues that have not been updated after a certain time period", marks them with a Closed status, writes the change to the issue's history and notifies subscribers. Such an issue can be reopened by changing its status.
- It skips issues in an active cycle or an unfinished project, and waits on a future due date, an active SLA, or sub-issues that can't close yet.
- **Auto-archive** archives closed issues once they have stayed closed and untouched for the chosen period. It usually takes effect within 24 hours. Issues can't be archived by hand.
- Deleted issues are kept for 30 days.

**Proposal (synthesis):**

- Auto-close about **3 months** for Backlog. Agents file fast, and "Important ones will resurface" ([Method intro][m-intro]).
- Auto-archive a closed issue after about **1 month**. Archived issues stay in the team's archives (`G` then `X`) and can be restored anytime ([archive][archive]); through the MCP, `list_issues` excludes them unless `includeArchived: true` is passed.
- **Which periods the settings offer, and which closed status auto-close uses, are not established** in the docs I read: the old `/docs/auto-close` page returns 404. Choose the nearest option.
- **Order matters:** create the projects and sort the open issues _before_ switching on auto-close, so the keepers are protected.

### 4.12 Notifications

You are subscribed to every issue you create, are assigned or are mentioned in ([Inbox][inbox]). Because the agents act as you, that means all 258. The Inbox keeps up to 2,000 open notifications and archives the rest by itself ([notifications][notifications]). _Synthesis:_ treat the Triage view and "Needs Ronny" as the to-do list, not the Inbox. Agent identities (4.6) would fix this properly. Leave Linear's personal preference "always assign issues you create to yourself" off ([GitHub][github], "Auto-assign and move issue to start"): with the agents acting as you, it would assign every agent finding to you.

## 5. Filing protocol for agents (Claude, Codex, Antigravity)

This is the text to put in `docs/agents/linear.md`. All three providers read `AGENTS.md`, and Claude reads it through `CLAUDE.md`'s `@AGENTS.md`. The rule at `AGENTS.md:64` would point to it.

### 5.1 What deserves an issue

File one when there is **a task someone could finish**: "If it's not a task, then it doesn't belong in the issue tracker" ([write issues][m-issues]). Don't file:

- **A log, a status report, or "this step was slow".** Add it to the log Document instead. This is LCB-209's content, turned into a Linear Document ([Documents][documents]) if the log is still wanted.
- **Something the current PR fixes.** The PR says what it fixed.
- **A finding that is already filed.** Comment on the existing issue with the new evidence instead.
- **A question for Ronny with no task behind it.** Ask it in the thread.
- **Several problems in one issue.** One problem per issue. Use sub-issues only when one finding truly splits ([sub-issues][sub-issues]).

Side findings still go to LCB and are never fixed in the same thread (`AGENTS.md:64`, Mem0).

### 5.2 Steps

1. **Search first.** Run `list_issues team="LCB" query="<2–3 distinctive words: a file, function or error text>"`, and look at open and closed matches.
   - An open match: add a comment with the new evidence (`save_comment`) and stop.
   - A Done match that has come back: file a new issue related to the old one (`relatedTo`).
   - The MCP's own instructions ask for this check too (1.5).
2. **Create it in Triage.** Call `save_issue` with:
   - `team: "LCB"`
   - `state: "Triage"`
   - `title`
   - `description`, from the template in 5.3
   - `labels`: one from each of Type, Area, Visibility and Source, plus `needs-decision` when Ronny must choose
   - no `priority`. Ronny sets every priority in Triage, as 5.6 says (decision 150)
   - no `project`, unless the issue belongs to the project of the work in hand
   - `relatedTo`, `blockedBy` or `parentId` when they apply
3. **Labels after creation:** use `addLabels` and `removeLabels`, never `labels`, which replaces the whole set (MCP instructions).
4. **Report it.** Name the new issue (`LCB-n`) in the thread's finish report.

### 5.3 Template (name: "Agent finding")

Templates can live in a workspace or a team, can hold placeholder text and default properties (team, status, priority, assignee, delegated agent, project, labels, estimate, sub-issues), and can be a team's default ([issue templates][templates]). `save_issue` takes a `template` field. **Whether the MCP applies a template's default status and labels is not established.** So agents also pass the fields themselves (5.2).

```markdown
<One or two sentences: what is wrong, or what to do. Player and shop words when it is player-visible.>

**Why it matters:** <who notices, what breaks or slows down>

**Done when:** <a check anyone can run: a test, a command, a page>

**Found while:** <LCB-n or PR #n, and the T3 thread>

+++ Agent notes

- Evidence: <commands run and their output, file:line, links>
- Tried or ruled out: <what was tried and why it failed, with the date>
- Related: <LCB-n, PR #n, decision n>

+++
```

The title is the problem or the ask, short ([write issues][m-issues]), written with GLOSSARY.md's words. Ruled-out approaches found later go in a comment starting `Ruled out:` (`docs/agents/memory.md:33`).

### 5.4 Label allowlist

| Group      | Pick exactly one                                                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Type       | Bug (something is wrong), Feature (something new for players or shops), Improvement (anything else: tooling, docs, speed, clean-up) |
| Area       | search, stock, shops, design, docs, tooling, imports                                                                                |
| Visibility | player-visible (Ronny must say yes), backend (an agent can start without asking)                                                    |
| Source     | claude, codex, antigravity (ronny is for Ronny)                                                                                     |
| Optional   | needs-decision; search-parity                                                                                                       |

Agents never create, rename, archive or delete labels.

### 5.5 Status moves and PR linking

- **Starting work:** set the issue to In Progress (`save_issue id=… state="In Progress"`).
- **Branch:** if the branch name can carry the issue ID, use the issue's `gitBranchName` (from `get_issue`), which links the PR by itself ([GitHub][github]). T3 names its own branches, so the PR text below is the dependable route.
- **PR title or body: one line per issue.**
  - `Fixes LCB-123` when the PR finishes it. Any closing word works: close, fix, resolve, complete, implement and their forms.
  - `Refs LCB-123` (or `Part of`) when it only contributes. Non-closing words: ref, refs, references, part of, contributes to, toward, towards.
  - `Related to LCB-123` for a relation only.
  - Several issues can share one line: `Fixes LCB-1, LCB-2`.
  - A bare ID in the body does **not** link (1.4).
  - All from [GitHub][github], "Link through pull requests".
- **A PR with no issue:** the body says `No Linear issue: <reason>` (synthesis). That makes the 16-in-30 gap visible.
- **Don't move to Done by hand** an issue a PR will close. The merge does it.
- **Ruled-out approaches:** add a `Ruled out:` comment to the issue (`docs/agents/memory.md:33-34`).

### 5.6 Agents never

- Cancel an issue or mark it Duplicate while it has an open PR linked as Closes or Contributes: Linear closes that PR ([GitHub][github]).
- Accept or decline Triage issues, or set or change any priority. Those are Ronny's calls, and 5.2 leaves priority blank to match (decision 150).
- Create or change projects, milestones, cycles, views, templates, labels or initiatives.
- Delete or archive anything.
- File in GitHub Issues (`AGENTS.md:64`).

### 5.7 Where the protocol lives

- **The repo (source of truth):** `docs/agents/linear.md`, plus a shorter rule in `AGENTS.md:64` that points to it and drops Foreman. That needs a PR (6.1, step 9).
- **Linear's agent guidance:** Settings > Agents > Additional guidance, at workspace or team level, holding a short pointer to the repo doc. Linear says guidance is passed to agents working on issues, that "how it is interpreted or applied depends on the specific agent integration", and that "Both workspace and team level guidance may not exist in all agent contexts" ([Agents in Linear][agents]). It reaches Linear Agent and agents on Linear's platform through the session's `promptContext` ([developers: agents][dev-agents]). **Whether MCP clients such as Claude Code, Codex and Antigravity ever see it is not established.** So it backs up the repo doc and doesn't replace it.
- **Codex:** use the `[mcp_servers.linear]` tools. Codex also carries the ChatGPT Linear app's 92 tools (LCB-246), which is a separate open issue.

## 6. Clean-up playbook

### 6.1 Phase 1: settings and structure (one sitting, about an hour)

1. **Labels: descriptions first, because Triage Intelligence reads them.**
   - `backend`: "No player-visible change; an agent can start without asking."
   - `search-parity`: "A search answer differs from Scryfall's."
2. **Labels: structure.**
   - Make **Type** from Bug, Feature and Improvement, and switch it to single-select.
   - Add `imports` to Area.
   - Make a single-select **Source** group with ronny, claude, codex and antigravity.
   - Optionally drop the "area: " prefix from the Area labels.
3. **Labels: leftovers.**
   - Merge `documentation` into `docs` and `enhancement` into Improvement.
   - Archive `question` and `Migrated`.
   - Leave GitHub's own labels alone: GitHub Issues are unused.
4. **Triage:** turn it on; require priority; turn on Triage Intelligence with suggestions shown, not applied.
5. **Template:** create "Agent finding" (5.3) for team LCB.
6. **Projects:** create those in 4.7 with no issues yet. Paste each M plan's Covers / Not covered / Waits on text into its project description, and add the "Waits on" links as project dependencies ([project dependencies][deps]). Optionally, turn on initiatives and add "Tulsa pilot".
7. **Views:** create the views in 4.9 and favourite them.
8. **Auto-archive:** switch it on. Auto-close waits for phase 2.
9. **Repo PR** (ask Ronny first; not done here): add `docs/agents/linear.md` with section 5, and update `AGENTS.md:64`.

### 6.2 Phase 2: sort the 66 open issues (two or three short sittings)

Work through the "Hygiene" view. For each issue:

- **Keep it.** Give it a project (4.7) or leave it in Backlog. Add Type, Area, Visibility and a Source: use `ronny` for old issues where the provider is unknown, because the creator field can't tell. Set the priority.
- **Decline it.** Use Canceled with a one-line comment. Check first that no open PR is linked (4.10).
- **Merge it.** Use MM into the canonical issue. Run "Find Suggestions" first ([Triage Intelligence][ti]).

Candidates for Ronny to look at first (synthesis; your call, not decisions):

| Issue                                 | Why                                                                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| LCB-209 "Slow steps log"              | A log, not a task. Move its content to a Document if it's still wanted, then cancel it. Its Foreman step is gone |
| LCB-129 Greptile not answering        | Tied to the Dec 1 credit reset ([Greptile review budget](../agents/git.md#december-review-procedure)). Check after Dec 1, then close or keep              |
| LCB-168 (In Progress, needs-decision) | In Progress _and_ waiting on a decision: one of the two is wrong                                                 |
| LCB-252 bundle of bypass forms        | Split it into sub-issues under the shell guard project, or keep it as one checklist that a single PR closes      |
| LCB-245 audit wording                 | A one-line doc fix; could go with LCB-259's wording fixes                                                        |

Once the open issues are sorted:

- Leave the 196 closed issues alone; auto-archive will file them away.
- Don't restore LCB-5 to LCB-10. Their text lives on in the projects, and they can stay Canceled as history.

### 6.3 Phase 3: switch on the automation (after phase 2)

1. Auto-close for Backlog, at about 3 months (4.11).
2. 1-week cycles with auto-add (4.8). Plan the first cycle from "Agent queue" and the active projects' next milestones.
3. GitHub automation: PR opened → In Review (4.10). Check that "link or create on merge" is off and that two-way issue sync is off.

### 6.4 Phase 4: later, only if a need shows up

- A Linear identity per agent provider (4.6).
- Triage rules, for example: `area: search` plus `search-parity` lands with project "Search parity: <month>".
- SLAs on Bug + High.
- A recurring issue for the monthly label review ([creating issues][creating], "Create recurring issues").
- A team-shared Linear Agent skill such as "Triage issues for the team" ([Linear Agent][linear-agent]).

## 7. Rhythm

| When                  | What (about)                                                                                                                                                                                                                                                                                                                     | Where                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **Daily, 5 min**      | Empty Triage: 1 accept (pick project and priority), 2 decline, MM duplicate, H snooze. Answer anything in "Needs Ronny". Glance at "In flight" for stuck work                                                                                                                                                                    | Triage; favourites                |
| **Weekly, 20–30 min** | Close the cycle: look at what rolled over and why. Pick next week's Todo from the projects' next milestones and "Agent queue". Write one update per active project with its health ([updates][updates]). Empty "Hygiene"; skim "Going stale"; check "Bugs". Look at triage time and lead time in Insights ([Insights][insights]) | Cycle view; project pages         |
| **Monthly, 15 min**   | Check label usage in label settings (the Usage column; [GitHub to Linear][gh-import], "Label Organization"). Archive labels nobody uses. Move the initiative's projects along                                                                                                                                                    | Settings > Labels; the initiative |

## 8. Decisions for Ronny

1. **Bring the M plans back as projects?** LCB-5 to LCB-10 were closed as not planned on Nov 27. If those plans still stand, they become projects (4.7). If not, which ones do?
2. **Cycles: 1-week cycles, or Todo as "this week"?** (4.8)
3. **Who filed it: a Source label now, or one Linear identity per provider?** The second needs three tokens stored as secrets (4.6).
4. **Auto-close period** for untouched Backlog: about 3 months is proposed (4.11).
5. **PR opened → In Review**, replacing Linear's default of In Progress? (4.10)
6. **Strictness on bugs:** adopt "fix or decline, never backlog" for Type: Bug, and maybe SLAs? (4.4)
7. **The slow-steps log:** keep it as a Linear Document, or stop it now that Foreman is gone? (6.2)
8. **Initiative "Tulsa pilot":** yes or not yet? (4.7)

## 9. Side findings (to file in LCB, not fixed here)

This thread was read-only on Linear by instruction, so these are listed for filing:

1. `AGENTS.md:64` still tells agents to leave findings "for Foreman to file", and Foreman is retired (Mem0). Area docs, Visibility backend, Type Improvement.
2. Linear label `backend`'s description says "Foreman can start without asking", and `search-parity`'s says "(LOC-24 to LOC-38)". Both are stale, and Triage Intelligence reads label descriptions. Area tooling. Fixing them is a Linear settings change, not a repo change.
3. PR #816 named LCB-247 and LCB-248 without a magic word, so neither issue is linked or moved. Both may be fixed and still open (`gh pr view 816`; `get_issue LCB-248` attachments). Area tooling.
4. LCB-209's description still sends slow steps to Foreman. Area tooling.
5. 34 of the 66 open issues have no labels, and none of the 36 issues created since Nov 28 has one: the label rule isn't written anywhere agents read. Area docs. This is the reason for `docs/agents/linear.md`.

## 10. Not established

- **The plan tier.** The API doesn't report it (`get_workspace`, `whoami`); "Business" rests on Ronny's word.
- **Whether issues created through the MCP land in Triage** once Triage is on, and whether the MCP counts as "an integration" ([Triage][triage]). Testing it needs a write.
- **Whether `save_issue` with `state: "Triage"` is accepted**, and whether `template` applies a template's default status and labels. Untested for the same reason.
- **Whether Linear's agent guidance reaches MCP clients** (Claude Code, Codex, Antigravity), or only Linear's own agent platform ([Agents in Linear][agents]).
- **Which GitHub automation switches are set today:** the per-event statuses, "link or create on merge", and the two-way import sync. Only the default open and merge behaviour is shown by evidence (LCB-262).
- **Whether GitHub autolink is set up**, and for LOC or LCB. The GitHub App can't read repository settings.
- **What renaming, merging or archiving a label does** on the GitHub side of synced issues, and whether a label merge can be undone.
- **Which periods auto-close and auto-archive offer**, and which closed status auto-close uses: `/docs/auto-close` returns 404, and [archive][archive] doesn't list them.
- **How each of the three clients would take a Linear bearer token** for an app identity.
- **How often agents use the Agent notes block.** Only a sample was read: `list_issues` cuts descriptions at 500 characters, and I read eight issues in full.
- **Why LCB-5 to LCB-10 were closed** as not planned.
- **No Linear Method page addresses one developer**, or a developer with agents (section 3).
- **Triage Intelligence's current maturity.** The Sep 2025 blog called it a technology preview, and the current docs don't use that label.

## Sources

**Live workspace (Linear MCP, read-only, Nov 29–30, 2026):**

- `whoami`; `get_workspace`; `list_teams` (1 team); `list_users` (2)
- `list_issue_statuses team=LCB` (7); `get_triage_responsibility LCB` (Triage off)
- `list_issue_labels team=LCB includeGroups=true` (17 labels, 2 groups; 19 entries)
- `list_issues team=LCB includeArchived=true` (262 issues, 2 pages)
- `get_issue` on LCB-5, 6, 8, 24 (as LOC-24), 45, 129, 209, 213, 236, 246, 248, 252, 262
- `list_projects` (0); `list_initiatives` (0); `list_cycles` (0); `list_custom_views` (0); `list_templates` (0); `list_agent_skills` (0); `list_release_pipelines` (0)
- `list_diffs` (PRs #807–#816); `search_documentation`
- The Linear MCP's server instructions and tool descriptions, as served to this session

**GitHub (read-only):** `gh pr list --state merged --limit 30`; `gh pr view 812`, `816`; `gh issue list --state open` (0); `gh issue view 638`; `gh label list`.

**Repo:** `AGENTS.md:64`; `docs/agents/memory.md:33-34`; `docs/architecture.md:5,8`; `src/tools/host-check.ts:355,435,866-878`; `GLOSSARY.md` (words to avoid); `docs/research/paper.md` and `docs/research/t3-code.md` (format).

**Memory:** Mem0 `search_memories`: side findings, the blocking definition, Foreman retired, LCB-246.

**Linear pages:** each read as raw HTML with `curl` and turned to text, between Nov 29 and 30, 2026. None is a WebFetch summary. Section names are given inline.

[pricing]: https://linear.app/pricing
[billing]: https://linear.app/docs/billing-and-plans
[triage]: https://linear.app/docs/triage
[ti]: https://linear.app/docs/triage-intelligence
[props]: https://linear.app/docs/issue-property
[archive]: https://linear.app/docs/delete-archive-issues
[github]: https://linear.app/docs/github
[gh-import]: https://linear.app/docs/github-to-linear
[templates]: https://linear.app/docs/issue-templates
[views]: https://linear.app/docs/custom-views
[filters]: https://linear.app/docs/filters
[insights]: https://linear.app/docs/insights
[projects]: https://linear.app/docs/projects
[milestones]: https://linear.app/docs/project-milestones
[deps]: https://linear.app/docs/project-dependencies
[project-labels]: https://linear.app/docs/project-labels
[project-status]: https://linear.app/docs/project-status
[updates]: https://linear.app/docs/initiative-and-project-updates
[initiatives]: https://linear.app/docs/initiatives
[sub-init]: https://linear.app/docs/sub-initiatives
[cycles]: https://linear.app/docs/use-cycles
[teams]: https://linear.app/docs/teams
[sub-teams]: https://linear.app/docs/sub-teams
[creating]: https://linear.app/docs/creating-issues
[sub-issues]: https://linear.app/docs/parent-and-sub-issues
[documents]: https://linear.app/docs/documents
[inbox]: https://linear.app/docs/inbox
[notifications]: https://linear.app/docs/notifications
[mcp]: https://linear.app/docs/mcp
[agents]: https://linear.app/docs/agents-in-linear
[linear-agent]: https://linear.app/docs/linear-agent
[credits]: https://linear.app/docs/ai-credits
[loops]: https://linear.app/docs/loops
[asks]: https://linear.app/docs/linear-asks
[customer-requests]: https://linear.app/docs/customer-requests
[releases]: https://linear.app/docs/releases
[dashboards]: https://linear.app/docs/dashboards
[diffs]: https://linear.app/docs/diffs
[dev-agents]: https://linear.app/developers/agents
[dev-best]: https://linear.app/developers/agent-best-practices
[changelog]: https://linear.app/changelog
[m-intro]: https://linear.app/method/introduction
[m-issues]: https://linear.app/method/write-issues-not-user-stories
[m-scope]: https://linear.app/method/scope-projects
[m-direction]: https://linear.app/method/product-direction
[zero-bugs]: https://linear.app/now/zero-bugs-policy
[run-projects]: https://linear.app/now/how-we-run-projects-at-linear
[ti-blog]: https://linear.app/now/how-we-built-triage-intelligence
