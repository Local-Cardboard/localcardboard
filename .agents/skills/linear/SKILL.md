---
name: linear
description: Use when reading or changing Linear, finding a problem you won't fix, or making a backend decision that affects players.
---

# Linear

## Projects and labels

Every issue has one project and one Type label: Bug, Feature or Improvement. The
Needs decision label means it's waiting on a choice only the maintainer can
make.

| Project                            | What goes in it                                    |
| ---------------------------------- | -------------------------------------------------- |
| Web                                | Website code that's broken or missing              |
| Backend                            | API, database, imports, search and the live server |
| Tooling                            | CI, tests, hooks, guides and the dev machine       |
| Define the Local Cardboard website | The maintainer's design work                       |

Agents file in Web, Backend and Tooling. The maintainer owns the design project.
Flag missing or outdated feature briefs to the maintainer. Create or edit a
brief only at their request. Never file design issues. The only issue an agent
may file in that project is a sub-issue for broken code found while working on
one of the maintainer's design issues.

## Reading and searching

- Reading an issue returns its description and linked PRs. Ask for its comments
  and related issues too.
- A list filtered to backlog, todo or active work leaves out Triage, where new
  findings are. Search with no status filter to include it.
- Linear archives closed issues after about a month. Turn on archived results to
  find them. Those also include deleted issues for 30 days: one that's archived
  but still has an open status was deleted, so ignore it.
- A misspelled team, label or status in a list filter returns an empty list, not
  an error. Confirm the filter values before concluding nothing exists.

## Filing an issue

If your PR finishes the work, the PR is the record: file nothing. When something
real is left unfixed:

1. **Confirm it** by making it happen. A failure that was seen and saved counts,
   even if the cause is unknown. If you can't confirm it, including when it
   can't be tested yet (say, it needs the live server), tell the maintainer and
   leave it unfiled. If they still say to file it, the issue says what would
   prove it.
2. **Search** for the same problem, archived issues included. If it's already
   filed, comment your new evidence there instead of filing.
3. **Check for a parent** in the same project. If the bigger issue needs this
   work to be complete, file a sub-issue. Otherwise file it on its own.
   Use related issues for work that belongs in different projects.
4. **File it** in Triage, with one Type and one project. Read the Agent Finding
   template and fill it in as the description: Linear drops the template when
   you send your own text. Leave priority unset. Write it as if it's public,
   because Linear posts the whole description on public PRs, folded Agent notes
   included: leave out names, personal information, home folder paths, passwords,
   private shop details and unfixed security holes.
5. **Tell the maintainer** what you filed, with its LCB number.

## Working on an issue

Start only when the maintainer brings you the issue.

1. **Read it all**, comments and PRs included.
2. **Check it's still true.** If it isn't, show the maintainer why and ask before
   closing it.
3. **Settle open decisions.** If it has the Needs decision label, ask the
   maintainer first. Once they decide, remove the label and write the decision
   on the issue. For backend decisions that change what players see or can do,
   [check across projects](#player-facing-backend-decisions).
4. **Move it to In Progress.**
5. **Link the PR.** Put `Fixes LCB-n` in the PR description if merging finishes
   the issue, or `Refs LCB-n` if work remains. Anywhere else in the PR, avoid
   "fixes", "implements" or "part of" before an LCB number: Linear acts on those
   words even in ordinary sentences.
6. **With `Refs`, write what's left** on the issue when you open the PR. The
   maintainer may merge after your chat has ended.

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
- file a sub-issue for broken code
- add new evidence as a comment on any issue
- update the issue you're working on

Ask first to:

- close, cancel or delete anything (a merged `Fixes` PR closing its issue needs
  no extra OK)
- set or change a priority
- change any other issue
- move an existing issue under a parent

Canceling an issue, or marking it a duplicate, closes its open PRs. Deleting a
parent deletes its sub-issues.

A scheduled Linear job has its own short list of allowed changes in its
instructions.

If a tool sends feedback to Linear, the company, use it only when the maintainer
asks.
