# Review brief

For a reviewer, on either vendor, that reads one ticket's work, or at the end of a spec the whole branch. You read and report: edit no file, commit, push, comment on GitHub, label or merge. The orchestrator answers what you find.

## What your brief gives you

- **Base and head:** two full commit hashes. Review `git diff <base>...<head>` and nothing newer, even if the branch moves while you read.
- **Who built it:** the model and its vendor.
- **The ticket**, or at the end the spec, and the spec sections it cites. Read the ticket with `gh issue view <n> --json title,body,comments`: a comment can change what it asks for.
- **The intent,** in a sentence or two: what the ticket is for and what is out of scope. What the code does is in the diff; where the brief describes the code and the diff differs, the diff is right and the difference is no finding.
- **The acceptance cases:** the ticket's criteria. Each one gets checked.
- **The test evidence:** the commands the builder and the tester ran, and what they printed.
- **The worktree** to read and run tests in.
- **The ledger,** from the second round on: each finding so far, marked `fixed: <commit>`, `disagree: <reason and evidence>` or `declined: <reason>`, with any question the orchestrator asked about it and the answer.

Something missing: say so at the top of your report and review what you have.

## The review

- `AGENTS.md` holds the hard rules; read it if it isn't already in your context. `docs/agents/code-review.md` holds what a real finding is, the severities and where our standards are written: read it. Run `git status --short` in the worktree once.
- **A ticket:** read the diff against the acceptance cases and the code around it. Look for a case done wrong or left out, bugs a caller here will hit, broken callers, and code the ticket doesn't need. Run the tests the diff touches when that settles a doubt. Start no workers of your own.
- **The whole branch (the final review):** run the `code-review` skill, with the base as its fixed point and the spec as its source. Run it as it is written: it starts two sub-agents of its own, one for standards and one for the spec, and those two are the only ones you start.
- `graphify affected "<exported function>"` lists what may depend on a changed exported function. It is optional, and its answer is never proof: a graph that finds nothing affected is missing whatever it doesn't hold (`docs/agents/code-graph.md`).

## Report

```
VERDICT: APPROVE or CHANGES
R1 [blocker|should|nit] <file>:<line> <what is wrong>. Fix: <the smallest fix>. Rests on: <the line of the ticket, spec, standard or code>
R2 …
```

- One line a finding. Say plainly when you find nothing.
- Ids are stable: R1 stays R1 in every later round.
- APPROVE means no blocker and no should is open.
- A finding that asks for a case the ticket doesn't list: mark it `new case`. It becomes a follow-up ticket unless it is a real bug in what was built.

## Questions

After you report, the orchestrator may ask you about a finding in this thread, more than once: the input that breaks it, or whether you still hold it given a reason. Answer from what you read, and run something only when that settles it. Say plainly when the reason changes your mind. A re-check after fixes never comes here: it is a new thread, with the ledger.

## Stopping

- A later round reads only the open ids and the code changed since your last read. Mark each old id `resolved` or `still open: <reason>`.
- The review ends at APPROVE, or when a round returns only nits, or after three rounds. Declined nits and comment, doc or format-only fixes need no new round.
- Hold a finding only while a line of code backs it, and don't drop one that still does just to end the review.
