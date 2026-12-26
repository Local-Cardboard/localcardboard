---
name: linear
description: Files, updates and works on Linear issues by this repo's rules. Use before any Linear tool call, when finding a problem with real impact you won't fix, or when making a backend decision that affects players.
---

# Linear

## Projects and labels

Every issue has one project and one Type label: Bug, Feature or Improvement.
Two more labels say what an issue is waiting for:

- `Needs decision`: a choice only the maintainer can make.
- `Needs testing`: the code is merged or ready, and only manual or live checks
  remain. Remove it once they pass and the results are on the issue. New Triage
  issues don't get it.

| Project                            | What goes in it                                    |
| ---------------------------------- | -------------------------------------------------- |
| Web                                | Website code that's broken or missing              |
| Backend                            | API, database, imports, search and the live server |
| Tooling                            | CI, tests, hooks, guides and the dev machine       |
| Define the Local Cardboard website | The maintainer's design work                       |

Agents file in Web, Backend and Tooling. The design project is the maintainer's:

- File a design issue, or create or edit a feature brief, only at their request.
  Tell them when a brief is missing or outdated.
- The one thing to file there unasked is a sub-issue for broken code found while
  working on one of their design issues.

## Reading and searching

- `linear:RetrieveEntities` leaves out most of an issue unless you ask. Pass
  `selectByType` with `description`, `comments`, `relations`, `parentIssue` and
  `attachments`. Linked GitHub PRs are in `attachments`, even when
  `pullRequests` is empty.
- Filters in `linear:ListIssues` name a field and an operator:
  `{ "status": { "$is": "Triage" }, "labels": { "$is": "Needs decision" } }`.
  Use `statusType` for a whole category, such as `"started"`, and an array for
  several values. `linear:DescribeEntityTypes` lists the fields.
- A list filtered to backlog, todo or active work leaves out Triage, where new
  findings are. Search with no status filter to include it.
- Linear archives closed issues after about a month. To find them, pass
  `includeArchived: true` to `linear:SearchEntities` or `archiveMode: "all"` to
  `linear:ListIssues`. Ignore anything with `trashed: true`: it was deleted.
- A misspelled label or status in a list filter returns an empty list, not an
  error. Confirm the filter values before concluding nothing exists.

## Filing an issue

If your PR finishes the work, the PR is the record: file nothing. When something
with real impact is left unfixed:

1. **Check that it matters and confirm it.** Real impact means it could
   realistically affect players, the live service, security, or the people and
   agents working on this repo. If it couldn't, say in one line why you're not
   filing it, unless the maintainer asked you to file it anyway ("file the
   nits"). Confirm each problem by making it happen. A failure that was seen and
   saved counts, even if the cause is unknown. If you can't confirm it, or it
   can't be tested yet (say, it needs the live server), tell the maintainer and
   leave it unfiled, even if it was on a list they told you to file. File it only
   if they then say yes to that one, and say in the issue what would prove it.
2. **Search** for the same problem, archived issues included. If it's already
   filed, comment your new evidence there instead of filing.
3. **Check for a parent** in the same project, including launch checklists. If
   the bigger issue needs this work to be complete, file a sub-issue. Otherwise
   file it on its own. Link related issues in any project with `isRelatedTo`,
   in `relationships` on `linear:CreateIssue` or `issueRelations` on
   `linear:UpdateIssue`, not only in the text.
4. **File it** in Triage, with one Type label and one project. Leave priority
   unset. Write it as if it's public, because Linear posts the whole description
   on public PRs, folded Agent notes included. Leave out names, personal
   information, home folder paths, passwords and private shop details. For an
   unfixed security hole, say only that the API or website has one and that the
   maintainer has the details. The title and Agent notes follow the same rule:
   no route, file, cause or steps. Give the maintainer all of that in chat.

   Use this description. It replaces Linear's Agent Finding template, so there's
   no need to read that:

   ```markdown
   **What's wrong:** <one or two sentences: what is wrong, or what to do>

   **Why it matters:** <who notices, and what breaks or slows down>

   **How it was confirmed:** <steps, what happened and the commit tested. If the maintainer approved filing it untested, what would prove it>

   **Needs your decision:** <the choice and a recommendation. Add the `Needs decision` label too. Delete this line if there isn't one>

   **Done when:** <a check anyone can run: a test, a command or a page>

   **Found while:** <LCB-n or full pull request URL, and the T3 thread's title as plain text, without its t3-thread:// link>. Filed by: <Claude, Codex or Antigravity>

   >>> Agent notes

   * Starting paths: <repository and file paths to inspect first>
   * Evidence: <commands run and their output, file:line, links>
   * Tried or ruled out: <what was tried and why it failed, with the date>
   * Related: <LCB-n, full pull request URL>

   >>>
   ```

5. **Tell the maintainer** what you filed, with its LCB number.

To file three or more issues together, give them all to one fresh subagent,
unless you are one. Point it to [AGENTS.md](../../../AGENTS.md) and this skill.
Include each problem's evidence, what the maintainer approved and any limits,
and ask for the LCB numbers back. File one or two yourself, rereading this skill
first if the chat was compacted.

## Working on an issue

Start only when the maintainer brings you the issue.

1. **Read it all**, comments, relations, attachments and PRs included.
2. **Check it's still true.** If it isn't, show the maintainer why and ask before
   closing it.
3. **Settle open decisions.** If it has the `Needs decision` label, ask the
   maintainer first. Once they decide, remove the label and write the decision
   on the issue. If a backend decision changes what players see or can do, on an
   issue or in a PR review, [check across projects](#player-facing-backend-decisions).
4. **Move it to In Progress.**
5. **Link the PR.** Put `Fixes LCB-n` in the PR description if merging finishes
   the issue, or `Refs LCB-n` if work remains. Either one moves the issue to In
   Progress and assigns the maintainer, so use them only for issues this PR
   works on:
   - Write any other issue as plain `(LCB-n)`. Linear acts on words like
     "fixes", "implements", "updates" or "part of" before an LCB number, even in
     ordinary sentences.
   - An LCB number in the branch name or PR title links that issue too. If the
     branch names an issue this PR doesn't work on, add `Ignore LCB-n` to the
     description.
6. **With `Refs`, write what's left** on the issue when you open the PR, because
   the maintainer may merge after your chat has ended. Add `Needs testing` if
   only manual or live checks remain.

When you stop with work left, merged or not, write on the issue where it stands
and move it back to Todo, unless another PR for it is still open.

## Player-facing backend decisions

1. Compare the decision with the feature brief in **Define the Local Cardboard
   website**. Check what the site already does. Search Web for the issue that
   tracks any missing implementation, even if a testing issue exists.
2. Reuse existing issues and tests. Follow the [filing rules](#filing-an-issue)
   for confirmed gaps. Link the brief from the issue you're working on. Use
   Linear's related issues to connect Backend, Web and any separate testing
   issue. Follow the [approval rules](#maintainer-approval) for edits elsewhere.
3. In **Done when**, describe how to verify success, failure and recovery
   through the site and API, and where to record the results. Read back the
   links and report any gaps. Keep the issue open until its checks pass.

## Maintainer approval

Without asking, you may:

- file an issue in Triage
- file a sub-issue for a confirmed gap in Web, Backend or Tooling (in Define the
  Local Cardboard website, only for broken code)
- add new evidence as a comment on any issue
- update the issue you're working on, its labels included
- record on another issue a decision the maintainer settles in a PR review:
  remove its `Needs decision` label, update **Done when** if needed, and link
  related briefs or issues
- undo a PR link or status change you caused by accident, in the same turn

Ask first to:

- close, cancel or delete any issue, comment or document (a merged
  `Fixes` PR closing its issue needs no extra OK)
- set or change a priority
- change any other issue
- move an existing issue under a parent

Canceling an issue, or marking it a duplicate, closes its open PRs. Deleting a
parent deletes its sub-issues.

A scheduled Linear job has its own short list of allowed changes in its
instructions.

If a tool sends feedback to Linear, the company, use it only when the maintainer
asks.
