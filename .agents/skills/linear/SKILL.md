---
name: linear
description: Use before any Linear tool call, when finding a problem with real impact you won't fix, or when making a backend decision that affects players.
---

# Linear

## Projects and labels

Every issue has one project and one Type label: Bug, Feature or Improvement.
Two workflow labels track waiting states:

- `Needs decision` — waiting on a choice only the maintainer can make.
- `Needs testing` — code is merged or ready, but needs further testing or live
  verification before closing. Remove it once the remaining checks pass; leave
  it off initial Triage filings.

| Project                            | What goes in it                                    |
| ---------------------------------- | -------------------------------------------------- |
| Web                                | Website code that's broken or missing              |
| Backend                            | API, database, imports, search and the live server |
| Tooling                            | CI, tests, hooks, guides and the dev machine       |
| Define the Local Cardboard website | The maintainer's design work                       |

Agents file in Web, Backend and Tooling. The maintainer owns the design project.
Flag missing or outdated feature briefs to the maintainer, and create or edit a
brief only at their request. File design issues in that project only at the
maintainer's explicit request; the one unsolicited exception is a sub-issue for
broken code found while working on one of the maintainer's design issues.

## Reading and searching

- `RetrieveEntities` returns metadata only by default. Pass `selectByType` with
  `description`, `attachments` (where linked GitHub PRs live; `pullRequests` can
  be empty), `comments`, `relations` and `parentIssue` (read `parentIssue`,
  write `parent`).
- A list filtered to backlog, todo or active work (or `facet: "active"`) leaves
  out Triage, where new findings are. Search with no status filter or
  `facet: "all"`, filter status categories with `statusType` (not `state` or
  `status.type`), and keep `SearchEntities.queries` to 5 or fewer items.
- Linear archives closed issues after about a month. Turn on archived results
  (`includeArchived: true` or `archiveMode: "all"`) to find them. Ignore
  anything with `trashed: true`.
- A misspelled team, label or status in a list filter returns an empty list, not
  an error. Confirm the filter values before concluding nothing exists.

## Filing an issue

If your PR finishes the work, the PR is the record: file nothing. When something
with real impact is left unfixed:

1. **Confirm it** by making it happen. A failure that was seen and saved counts,
   even if the cause is unknown. Real impact means it could realistically affect
   players, the live service, security, or the people and agents working on this
   repo. Otherwise, say in one line why you're not filing it. If you can't
   confirm a real-impact problem, including when it can't be tested yet (say, it
   needs the live server), tell the maintainer and leave it unfiled. Even
   shorthand requests like "file the nits" still require confirming each item,
   or stating what would prove it if the maintainer approves filing untested.
2. **Search** for the same problem, archived issues included. If it's already
   filed, comment your new evidence there instead of filing.
3. **Check for a parent** in the same project, including umbrella or launch
   checklists. If the bigger issue needs this work to be complete, file a
   sub-issue. Otherwise file it on its own, and link related issues in the same
   or another project with Linear's structured relationships (`relationships` on
   create, `issueRelations` on update, each with `isRelatedTo`), not prose
   alone.
4. **File it** in Triage, with one Type label, one project, and the
   `Needs decision` label whenever the issue asks the maintainer to choose.
   Leave priority unset. Write it as if it's public, because Linear posts the
   whole description on public PRs, folded Agent notes included: leave out
   names, personal information, home folder paths, passwords, private shop
   details and unfixed security holes. Fill in this exact `Agent Finding`
   skeleton, preserving the bold-colon headings and collapsible `Agent notes`
   block:

   ```markdown
   **What's wrong:** <one or two sentences: what is wrong, or what to do>

   **Why it matters:** <who notices, and what breaks or slows down>

   **How it was confirmed:** <steps, what happened and the commit tested. If the maintainer approved filing it untested, what would prove it>

   **Needs your decision:** <the choice and a recommendation; also add the Needs decision label. Delete this line if there isn't one>

   **Done when:** <a check anyone can run: a test, a command or a page>

   **Found while:** <LCB-n or full pull request URL, and plain T3 thread title or short 8-char ID — never a t3-thread:// URI>. Filed by: <Claude, Codex or Antigravity>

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
3. **Settle open decisions.** If it has the Needs decision label, ask the
   maintainer first. Once they decide, remove the label and write the decision
   on the issue. For any backend decision that changes what players see or can
   do—on an issue or during a PR review—[check across projects](#player-facing-backend-decisions).
4. **Move it to In Progress.**
5. **Link the PR.** Put `Fixes LCB-n` in the PR description if merging finishes
   the issue, or `Refs LCB-n` if work remains. `Refs LCB-n` auto-moves the issue
   to In Progress and assigns the maintainer, so mention unworked follow-ups as
   plain `(LCB-n)`. Keep branch names to the issue this PR works on; if a branch
   carries another `LCB-n`, add `Ignore LCB-n` to the PR body. Anywhere else in
   the PR, avoid "fixes", "implements" or "part of" before an LCB number: Linear
   acts on those words even in ordinary sentences.
6. **With `Refs`, write what's left** on the issue when you open the PR. Add
   `Needs testing` if only manual or live verification remains, and remove it
   once the remaining checks pass and are recorded on the issue. The maintainer
   may merge after your chat has ended.

If work stops without a merge, write on the issue where it stands and move it
back to Todo, unless another PR for it is still open.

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
- update the issue you're working on, including adding `Needs testing` when only
  manual or live verification remains and removing it once verified and recorded
- record on another issue a decision the maintainer explicitly settles during a
  PR review, remove its `Needs decision` label, update **Done when** if needed,
  and link related briefs or issues
- revert your own accidental PR attachment or status side effect in the same
  turn

Ask first to:

- close, cancel or delete anything else (a merged `Fixes` PR closing its issue
  needs no extra OK)
- set or change a priority
- change any other issue
- move an existing issue under a parent

Canceling an issue, or marking it a duplicate, closes its open PRs. Deleting a
parent deletes its sub-issues.

A scheduled Linear job has its own short list of allowed changes in its
instructions.

If a tool sends feedback to Linear, the company, use it only when the maintainer
asks.
