# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments,milestone,parent,blockedBy,blocking`. A hook (`.claude/hooks/bash-guard.mjs`) stops a view without `--json`, `--comments` alone included. Its blockers are the `blockedBy` nodes; it can start once each is `CLOSED`. Its open blockers: `gh issue view <number> --json blockedBy --jq '[.blockedBy.nodes[] | select(.state=="OPEN") | .number]'`.
- **Read one spec section**: a spec's sections open with a bold title, so read only the ones a ticket cites: `gh issue view <spec> --json body -q .body | awk '/^\*\*The stock table\*\*/{p=1;print;next} p&&/^\*\*[A-Z]/{exit} p'`. A ticket names the spec sections it needs beside its decisions.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Milestones**: named `M<n>: <short name>`, e.g. `M8: Search`; a number never changes, and a new milestone takes the next free one (decision 75). The plan issue's title is the milestone's name. Every issue and PR belongs to the GitHub milestone of the work it serves: the plan issue, its spec, every ticket and their PRs. A small piece of repo-wide upkeep (a CLAUDE.md, skill, glossary or coding-standards edit) belongs to none; work of several tickets, upkeep included, gets a milestone of its own (decision 75). Create with `gh issue create --milestone "<title>" ...` or `gh pr create --milestone "<title>" ...`, or set it afterwards with `gh issue edit` / `gh pr edit <number> --milestone "<title>"`. List them with `gh api repos/{owner}/{repo}/milestones --jq '.[].title'`. A new milestone is `gh api repos/{owner}/{repo}/milestones -f title="..." -f description="... Plan: #<n>."`. A milestone closes on Ronny's word, after its last PR has merged (`docs/agents/pull-requests.md`, "Ronny's ok"): `gh api -X PATCH repos/{owner}/{repo}/milestones/<number> -f state=closed`, the number from `gh api repos/{owner}/{repo}/milestones --jq '.[] | [.number, .title]'`.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close <number> --comment "..."`

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

## Ticket size

A code ticket comes to about 300 changed lines, tests and review fixes included, and is cut smaller to get there (Ronny, Nov 12, 2026). Changed lines are added lines, as `ticket:sizes` counts them and as the first number of `git diff --shortstat` gives them; removed lines don't count. The numbers behind these rules are M13's, in plan issue #352.

- **Cut by count.** A code ticket lists at most three test cases in its acceptance criteria and changes at most one thing outside the repository's files (git, GitHub, the database schema, a browser). A fourth case is the next ticket. A failure the ticket calls harmless needs its own test (`CODING_STANDARDS.md`, "Failures"), so it counts as a case. A case costs about 100 built lines, which is where 300 comes from.
- **Estimate from the table.** The estimate is two numbers, source and all, and names the nearest merged ticket of the same kind with what it came to at merge, from `npm run ticket:sizes` (usage at the top of `src/tools/ticket-sizes.ts`). Source counts the interface, the real code behind it, error paths and wiring, not only the rule. An estimate below its named ticket says why.
- **Re-estimate after the first code ticket.** When a milestone's first code ticket merges, compare it with its estimate. Over 1.5 times: every open code ticket of the milestone is re-estimated from it and re-split before the next starts, and Ronny gets one line saying so.
- **"Size and model"** on every ticket carries: its cases, what it touches outside the repo, the estimate and its named ticket, and who builds it. The ticket's estimate sits on a line starting "Estimate:", which `ticket:sizes` reads.

A doc ticket keeps a single number, from a merged doc ticket: those have held.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42 --json title,body,comments`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`).
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open children, drop any with an open blocker; first in map order wins. One command prints the frontier in map order:

  ```sh
  gh issue view <map> --json subIssues --jq '.subIssues.nodes[] | select(.state=="OPEN") | .number' |
    while read n; do gh issue view "$n" --json number,title,blockedBy --jq 'select(([.blockedBy.nodes[] | select(.state=="OPEN")] | length) == 0) | "\(.number) \(.title)"'; done
  ```

  Without sub-issues, scope to the map's task list and read each child's `Blocked by` line instead.
- **Claim**: nothing on GitHub, which refuses our bot as an assignee. One session works a map at a time and says in chat which ticket it took.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
